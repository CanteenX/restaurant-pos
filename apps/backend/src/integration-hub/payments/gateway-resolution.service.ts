import {
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type GatewayPayment } from '@prisma/client';
import type {
  RecordGatewayPaymentDto,
  RefundedGatewayPaymentDto,
} from '@nventra/types';
import { lockOrders } from '../../modules/orders/order-lock';
import { OrdersService } from '../../modules/orders/orders.service';
import { PrismaService } from '../../prisma/prisma.service';
import { RealtimeGateway } from '../../realtime/realtime.gateway';
import { assertAssignedToBranch } from './branch-assignment';
import { assertResolvable, splitCapture } from './gateway-resolution';
import { settlementRequest, type GatewayMethod } from './payment-gateway';
import { PaymentGatewayService } from './payment-gateway.service';

type Actor = { id: string; restaurantId: string };

/**
 * Resolution of a captured gateway payment that could not be put on the bill
 * automatically (#391, owner decision "record or refund"). Both actions need
 * the explicit-grant permission payments.gateway.release and a branch
 * assignment, run under the order lock and are audited in the same
 * transaction. A repeat call is a no-op.
 */
@Injectable()
export class GatewayResolutionService {
  private readonly logger = new Logger(GatewayResolutionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly gateway: PaymentGatewayService,
    private readonly realtime: RealtimeGateway,
  ) {}

  /** Captured attempts on the bill that wait for a person to resolve them. */
  async unresolved(user: Actor, branchId: string, orderId: string) {
    const rows = await this.prisma.gatewayPayment.findMany({
      where: {
        restaurantId: user.restaurantId,
        branchId,
        orderId,
        status: 'SUCCEEDED',
        paymentId: null,
        resolvedAt: null,
        settlementError: { not: null },
      },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => this.gateway.view(r));
  }

  /**
   * Records the provider-confirmed captured amount on the bill through the
   * normal settlement path (idempotent request `gw_<id>`), up to the
   * balance. Any excess is stored on the attempt and audited as owed back
   * to the guest. A late automatic settlement uses the same request id, so
   * the bill gets the money once.
   */
  async record(
    user: Actor,
    branchId: string,
    id: string,
    dto: RecordGatewayPaymentDto,
  ) {
    await assertAssignedToBranch(this.prisma, user.id, branchId);
    const attempt = await this.find(user, branchId, id);
    if (attempt.paymentId) return this.gateway.view(attempt);
    assertResolvable(attempt);
    const captured = await this.gateway.providerCapturedAmount(
      user.restaurantId,
      attempt,
    );
    const { applied } = splitCapture(
      captured,
      await this.openBalance(branchId, attempt.orderId),
    );
    const checkoutError = await this.putOnBill(user, attempt, applied);
    const outcome = await this.prisma.$transaction(async (tx) => {
      await lockOrders(tx, branchId, attempt.orderId);
      const current = await tx.gatewayPayment.findUniqueOrThrow({
        where: { id },
      });
      if (current.paymentId) return { row: current, overpaid: null };
      assertResolvable(current);
      const payment = await tx.payment.findFirst({
        where: { orderId: attempt.orderId, clientRequestId: `gw_${id}` },
        select: { id: true, amount: true },
      });
      if (!payment) {
        throw (
          checkoutError ??
          new ConflictException(
            'The payment could not be put on the bill. Refresh and try again.',
          )
        );
      }
      const { overpaid } = splitCapture(captured, payment.amount);
      const row = await tx.gatewayPayment.update({
        where: { id },
        data: {
          paymentId: payment.id,
          settledAt: new Date(),
          resolution: 'RECORDED',
          resolvedAt: new Date(),
          resolvedById: user.id,
          resolutionReason: dto.reason,
          capturedAmount: captured,
          overpaidAmount: overpaid,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: 'payment.gateway_recorded',
          entity: 'Order',
          entityId: attempt.orderId,
          metadata: {
            attemptId: id,
            provider: attempt.provider,
            externalId: attempt.externalId,
            expectedAmount: attempt.amount.toFixed(2),
            capturedAmount: captured.toFixed(2),
            appliedAmount: payment.amount.toFixed(2),
            overpaidAmount: overpaid?.toFixed(2) ?? null,
            settlementError: current.settlementError,
            reason: dto.reason,
          },
        },
      });
      return { row, overpaid };
    });
    if (outcome.overpaid) {
      this.logger.warn(
        `gateway attempt ${id} (order ${attempt.orderId}) captured ${outcome.overpaid.toFixed(2)} more than the bill; refund it to the guest at the provider`,
      );
    }
    this.realtime.emitToBranch(branchId, 'order.updated', {
      id: attempt.orderId,
    });
    return this.gateway.view(outcome.row);
  }

  /**
   * Closes the attempt after staff refunded it in the provider dashboard.
   * Records nothing on the bill. The providers' API here cannot report
   * refunds, so this relies on the confirmation, the provider's refund
   * reference and the audit row. What the provider reports as captured is
   * asked first (best effort) and kept with the audit, so a captured payment
   * cannot be closed without a trace of how much it was.
   */
  async refunded(
    user: Actor,
    branchId: string,
    id: string,
    dto: RefundedGatewayPaymentDto,
  ) {
    await assertAssignedToBranch(this.prisma, user.id, branchId);
    const attempt = await this.find(user, branchId, id);
    if (attempt.resolution === 'REFUNDED') return this.gateway.view(attempt);
    assertResolvable(attempt);
    const provider = await this.gateway.providerSnapshot(
      user.restaurantId,
      attempt,
    );
    const row = await this.prisma.$transaction(async (tx) => {
      await lockOrders(tx, branchId, attempt.orderId);
      const current = await tx.gatewayPayment.findUniqueOrThrow({
        where: { id },
      });
      if (current.resolution === 'REFUNDED') return current;
      assertResolvable(current);
      const onBill = await tx.payment.findFirst({
        where: { orderId: attempt.orderId, clientRequestId: `gw_${id}` },
        select: { id: true },
      });
      if (onBill) {
        throw new ConflictException(
          'This online payment is already on the bill. Refund it from the order if the guest is owed money.',
        );
      }
      const updated = await tx.gatewayPayment.update({
        where: { id },
        data: {
          resolution: 'REFUNDED',
          resolvedAt: new Date(),
          resolvedById: user.id,
          resolutionReason: dto.reason,
          refundReference: dto.refundReference,
          capturedAmount: provider.capturedAmount,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: 'payment.gateway_refunded',
          entity: 'Order',
          entityId: attempt.orderId,
          metadata: {
            attemptId: id,
            provider: attempt.provider,
            externalId: attempt.externalId,
            amount: attempt.amount.toFixed(2),
            settlementError: current.settlementError,
            refundReference: dto.refundReference,
            providerRefundChecked: true,
            providerVerified: false,
            providerQueryOk: provider.queryOk,
            providerStatus: provider.status,
            providerCapturedAmount: provider.capturedAmount?.toFixed(2) ?? null,
            reason: dto.reason,
          },
        },
      });
      return updated;
    });
    this.realtime.emitToBranch(branchId, 'order.updated', {
      id: attempt.orderId,
    });
    return this.gateway.view(row);
  }

  private async find(user: Actor, branchId: string, id: string) {
    const attempt = await this.prisma.gatewayPayment.findFirst({
      where: { id, branchId, restaurantId: user.restaurantId },
    });
    if (!attempt) throw new NotFoundException('Payment attempt not found');
    return attempt;
  }

  /** What the open bill still owes; refuses a closed or fully paid bill. */
  private async openBalance(
    branchId: string,
    orderId: string,
  ): Promise<Prisma.Decimal> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, branchId },
      select: { status: true },
    });
    const bill =
      order?.status === 'OPEN'
        ? await this.orders.previewBill(branchId, orderId, {})
        : null;
    const balance = new Prisma.Decimal(bill?.balanceDue ?? 0);
    if (!balance.gt(0)) {
      throw new ConflictException(
        'This bill is already closed or paid, so the money cannot be put on it. Refund the guest at the provider, then mark the payment refunded.',
      );
    }
    return balance.toDecimalPlaces(2);
  }

  /**
   * Puts `applied` on the bill through checkout with the attempt's
   * idempotent request id. Returns the refusal (if any) instead of throwing:
   * a concurrent settlement may already have put the same payment there.
   */
  private async putOnBill(
    user: Actor,
    attempt: GatewayPayment,
    applied: Prisma.Decimal,
  ): Promise<HttpException | null> {
    const req = settlementRequest({
      ...attempt,
      method: attempt.method as GatewayMethod,
      amount: applied,
    });
    try {
      await this.orders.checkout(
        attempt.branchId,
        attempt.orderId,
        user.id,
        req,
        false,
        true,
      );
      return null;
    } catch (e) {
      if (e instanceof HttpException) return e;
      throw e;
    }
  }
}
