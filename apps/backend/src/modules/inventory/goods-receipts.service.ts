import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, PurchaseOrderStatus } from '@prisma/client';
import type { GoodsReceiptDto } from '@nventra/types';
import { PrismaService } from '../../prisma/prisma.service';
import { round3, round6 } from '../../common/money';
import { lockIngredients } from './ingredient-lock';
import { converterFor, withConversions } from './unit-conversion.service';

type PurchaseOrderWithItems = Prisma.PurchaseOrderGetPayload<{
  include: { items: true };
}>;

function assertReceivable(status: PurchaseOrderStatus): void {
  if (status === 'CANCELLED' || status === 'RECEIVED') {
    throw new BadRequestException(
      `Cannot receive against a purchase order that is already ${status}`,
    );
  }
}

@Injectable()
export class GoodsReceiptsService {
  constructor(private readonly prisma: PrismaService) {}

  listGoodsReceipts(branchId: string) {
    return this.prisma.goodsReceipt.findMany({
      where: { branchId },
      include: {
        supplier: { select: { id: true, name: true } },
        items: true,
        receivedBy: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getGoodsReceipt(branchId: string, id: string) {
    const grn = await this.prisma.goodsReceipt.findFirst({
      where: { id, branchId },
      include: {
        supplier: true,
        purchaseOrder: { select: { id: true, poNumber: true } },
        receivedBy: { select: { id: true, name: true } },
        items: { include: { ingredient: true, stockBatch: true } },
      },
    });
    if (!grn) throw new NotFoundException('Goods receipt not found');
    return grn;
  }

  // Creates the GRN, one StockBatch + StockMovement per line, updates each
  // Ingredient's cached currentStock/costPerUnit (weighted-average, read-
  // then-set — never a DB `increment`, see the schema comment for why), and
  // — if linked to a PO — the PO item's quantityReceived and the PO's
  // overall status. All in one transaction: a GRN is either fully applied
  // to stock or not applied at all, never half-way.
  async createGoodsReceipt(
    branchId: string,
    userId: string,
    dto: GoodsReceiptDto,
  ) {
    const supplier = await this.prisma.supplier.findFirst({
      where: { id: dto.supplierId, branchId },
    });
    if (!supplier)
      throw new BadRequestException('Supplier not found in this branch');

    let purchaseOrder: PurchaseOrderWithItems | null = null;
    if (dto.purchaseOrderId) {
      purchaseOrder = await this.prisma.purchaseOrder.findFirst({
        where: { id: dto.purchaseOrderId, branchId },
        include: { items: true },
      });
      if (!purchaseOrder)
        throw new BadRequestException(
          'Purchase order not found in this branch',
        );
      assertReceivable(purchaseOrder.status);
    }

    const ingredientIds = dto.items.map((i) => i.ingredientId);
    const ingredients = await this.prisma.ingredient.findMany({
      where: { id: { in: ingredientIds }, branchId },
      include: withConversions,
    });
    if (ingredients.length !== new Set(ingredientIds).size) {
      throw new BadRequestException(
        'One or more ingredients not found in this branch',
      );
    }

    // Convert every line to the ingredient's base unit up front (before the
    // transaction), so a bad unit rejects the whole GRN and nothing below
    // ever sees a non-base quantity or cost.
    const lines = dto.items.map((item) => {
      const ingredient = ingredients.find((i) => i.id === item.ingredientId)!;
      const convert = converterFor(ingredient);
      const entered = !!item.unit && item.unit !== ingredient.unit;
      return {
        ...item,
        quantity: convert.quantity(item.quantity, item.unit),
        unitCost: convert.unitCost(item.unitCost, item.unit),
        enteredUnit: entered ? item.unit : undefined,
        enteredQuantity: entered ? item.quantity : undefined,
        enteredUnitCost: entered ? item.unitCost : undefined,
      };
    });

    // purchaseOrderItemId, if provided, must belong to this PO and this ingredient.
    if (purchaseOrder) {
      for (const item of dto.items) {
        if (!item.purchaseOrderItemId) continue;
        const poItem = purchaseOrder.items.find(
          (pi) => pi.id === item.purchaseOrderItemId,
        );
        if (!poItem || poItem.ingredientId !== item.ingredientId) {
          throw new BadRequestException(
            'purchaseOrderItemId does not match this purchase order / ingredient',
          );
        }
      }
    }

    const grnNumber = await this.nextGrnNumber(branchId);

    return this.prisma.$transaction(async (tx) => {
      // Lock first, then read (#391): the PO row, then the ingredient rows in
      // ascending id. Stock, cost and PO received quantities are re-read
      // under those locks, so a sale, waste log or second GRN that changed
      // them since the checks above is never overwritten.
      const lockedPo = purchaseOrder
        ? await this.lockPurchaseOrder(tx, purchaseOrder.id)
        : null;
      await lockIngredients(tx, ingredientIds);
      const fresh = await tx.ingredient.findMany({
        where: { id: { in: ingredientIds }, branchId },
        select: { id: true, currentStock: true, costPerUnit: true },
      });
      const balances = new Map(
        fresh.map((i) => [
          i.id,
          { stock: Number(i.currentStock), cost: Number(i.costPerUnit) },
        ]),
      );

      const grn = await tx.goodsReceipt.create({
        data: {
          branchId,
          supplierId: dto.supplierId,
          purchaseOrderId: dto.purchaseOrderId,
          grnNumber,
          notes: dto.notes,
          receivedById: userId,
        },
      });

      // Accumulate per-PO-item received quantities in JS first, in case two
      // lines in the same GRN target the same purchaseOrderItemId — then
      // apply as a single `set` per item (never `increment`, same
      // no-float-drift discipline as the Ingredient cost/stock update below).
      const receivedByPoItem = new Map<string, number>();

      for (const [index, item] of lines.entries()) {
        const batchNumber = item.batchNumber || `${grnNumber}-${index + 1}`;

        const grnItem = await tx.goodsReceiptItem.create({
          data: {
            goodsReceiptId: grn.id,
            ingredientId: item.ingredientId,
            purchaseOrderItemId: item.purchaseOrderItemId,
            quantity: item.quantity,
            unitCost: item.unitCost,
            enteredUnit: item.enteredUnit,
            enteredQuantity: item.enteredQuantity,
            enteredUnitCost: item.enteredUnitCost,
            batchNumber,
            expiryDate: item.expiryDate,
          },
        });

        const batch = await tx.stockBatch.create({
          data: {
            branchId,
            ingredientId: item.ingredientId,
            goodsReceiptItemId: grnItem.id,
            batchNumber,
            quantityReceived: item.quantity,
            quantityRemaining: item.quantity,
            unitCost: item.unitCost,
            expiryDate: item.expiryDate,
          },
        });

        await tx.stockMovement.create({
          data: {
            branchId,
            ingredientId: item.ingredientId,
            batchId: batch.id,
            type: 'RECEIPT',
            quantity: item.quantity,
            note: `GRN ${grnNumber}`,
            createdById: userId,
          },
        });

        // Weighted-average cost against the balance read under the row lock
        // above (or the previous line of this GRN for the same ingredient).
        const before = balances.get(item.ingredientId)!;
        const oldStock = Math.max(0, before.stock);
        const oldCost = before.cost;
        const newStock = round3(oldStock + item.quantity);
        const newCost =
          newStock > 0
            ? round6(
                (oldStock * oldCost + item.quantity * item.unitCost) / newStock,
              )
            : oldCost;

        await tx.ingredient.update({
          where: { id: item.ingredientId },
          data: { currentStock: newStock, costPerUnit: newCost },
        });
        balances.set(item.ingredientId, { stock: newStock, cost: newCost });

        if (item.purchaseOrderItemId) {
          receivedByPoItem.set(
            item.purchaseOrderItemId,
            (receivedByPoItem.get(item.purchaseOrderItemId) ?? 0) +
              item.quantity,
          );
        }
      }

      for (const [poItemId, addedQty] of receivedByPoItem) {
        const poItem = lockedPo!.items.find((pi) => pi.id === poItemId)!;
        await tx.purchaseOrderItem.update({
          where: { id: poItemId },
          data: {
            quantityReceived: round3(
              Number(poItem.quantityReceived) + addedQty,
            ),
          },
        });
      }

      if (lockedPo) {
        const items = await tx.purchaseOrderItem.findMany({
          where: { purchaseOrderId: lockedPo.id },
        });
        const fullyReceived = items.every(
          (i) => Number(i.quantityReceived) >= Number(i.quantityOrdered),
        );
        const anyReceived = items.some((i) => Number(i.quantityReceived) > 0);
        await tx.purchaseOrder.update({
          where: { id: lockedPo.id },
          data: {
            status: fullyReceived
              ? 'RECEIVED'
              : anyReceived
                ? 'PARTIALLY_RECEIVED'
                : lockedPo.status,
          },
        });
      }

      return tx.goodsReceipt.findUniqueOrThrow({
        where: { id: grn.id },
        include: { items: { include: { ingredient: true, stockBatch: true } } },
      });
    });
  }

  // Locks the PO row and re-reads it with its items, so two GRNs against the
  // same PO add to each other's quantityReceived instead of overwriting it,
  // and a PO cancelled or fully received meanwhile is refused.
  private async lockPurchaseOrder(
    tx: Prisma.TransactionClient,
    purchaseOrderId: string,
  ): Promise<PurchaseOrderWithItems> {
    await tx.$queryRaw`
      SELECT id FROM purchase_orders WHERE id = ${purchaseOrderId} FOR UPDATE`;
    const po = await tx.purchaseOrder.findUniqueOrThrow({
      where: { id: purchaseOrderId },
      include: { items: true },
    });
    assertReceivable(po.status);
    return po;
  }

  private async nextGrnNumber(branchId: string): Promise<string> {
    const count = await this.prisma.goodsReceipt.count({ where: { branchId } });
    return `GRN-${String(count + 1).padStart(4, '0')}`;
  }
}
