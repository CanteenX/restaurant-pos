import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type {
  CreateReservationDto,
  ReservationStatusDto,
} from '@nventra/types';
import { AuditService } from '../../audit/audit.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { PrismaService } from '../../prisma/prisma.service';
import { RealtimeGateway } from '../../realtime/realtime.gateway';
import { lockTables } from '../orders/order-lock';
import { WebhooksService } from '../webhooks/webhooks.service';

export interface CreateReservationOptions {
  // True only for the public "website" booking path (integrations.service's
  // createReservation, called with an `reservations:write` API key). Staff
  // creating a reservation from the dashboard are never capped — they can
  // always merge tables or make a judgment call the online flow can't.
  fromWebsite?: boolean;
  // Staff user making the booking, for the audit trail. Absent for
  // website/API bookings (recorded with no actor).
  actorId?: string;
}

@Injectable()
export class ReservationsService {
  private readonly logger = new Logger(ReservationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeGateway,
    private readonly notifications: NotificationsService,
    private readonly webhooks: WebhooksService,
    private readonly audit: AuditService,
  ) {}

  list(branchId: string, date?: string) {
    const where: Record<string, unknown> = { branchId };
    if (date) {
      const start = new Date(date);
      start.setHours(0, 0, 0, 0);
      const end = new Date(start);
      end.setDate(end.getDate() + 1);
      where.reservedAt = { gte: start, lt: end };
    }
    return this.prisma.reservation.findMany({
      where,
      include: { table: { select: { id: true, number: true, name: true } } },
      orderBy: { reservedAt: 'asc' },
    });
  }

  async create(
    branchId: string,
    dto: CreateReservationDto,
    options: CreateReservationOptions = {},
  ) {
    if (options.fromWebsite) {
      await this.assertWithinOnlineBookingCapacity(branchId, dto.guestCount);
    }

    // Website bookings are "online"; with auto-confirm on they skip the
    // manual Accept step and go straight to CONFIRMED.
    const autoConfirm = options.fromWebsite
      ? (
          await this.prisma.branch.findUnique({
            where: { id: branchId },
            select: { autoConfirmReservations: true },
          })
        )?.autoConfirmReservations
      : false;

    const created = await this.prisma.$transaction(async (tx) => {
      if (dto.tableId) {
        await lockTables(tx, [dto.tableId], [branchId]);
        const table = await tx.table.findFirst({
          where: { id: dto.tableId, floor: { branchId } },
          select: { id: true },
        });
        if (!table) {
          throw new BadRequestException('Table is invalid for this branch');
        }
      }
      const reservation = await tx.reservation.create({
        data: {
          ...dto,
          branchId,
          ...(options.fromWebsite ? { channel: 'ONLINE' as const } : {}),
          ...(autoConfirm ? { status: 'CONFIRMED' as const } : {}),
        },
      });
      // Holding a table for a reservation marks it RESERVED on the floor
      // view immediately, not just when the guest physically arrives.
      const liveOrder = reservation.tableId && await tx.order.findFirst({
        where: { branchId, tableId: reservation.tableId, status: { in: ['OPEN', 'BILLED'] } },
        select: { id: true },
      });
      if (reservation.tableId && !liveOrder) {
        await tx.table.update({
          where: { id: reservation.tableId },
          data: { status: 'RESERVED', statusSince: new Date() },
        });
      }
      return reservation;
    });

    this.realtime.emitToBranch(branchId, 'reservation.created', {
      id: created.id,
    });
    if (created.tableId) {
      this.realtime.emitToBranch(branchId, 'table.updated', {
        id: created.tableId,
      });
    }

    // Best-effort, same pattern as OrdersService.checkout()'s "order.new"
    // notify: the reservation has already committed by this point, so a
    // notification failure must never surface as a failed booking. Targeted
    // by permission (reservations.manage), not a hardcoded role, so any
    // custom front-of-house role holding it gets the alert.
    try {
      await this.notifications.notifyByPermission(
        branchId,
        'reservations.manage',
        {
          type: 'reservation.new',
          title: options.fromWebsite
            ? 'New online reservation'
            : 'New reservation',
          body: `${created.customerName} — party of ${created.guestCount}, ${new Date(
            created.reservedAt,
          ).toLocaleString()}`,
          entity: 'Reservation',
          entityId: created.id,
        },
      );
    } catch (err) {
      this.logger.warn(
        `Failed to send reservation.new notification for reservation ${created.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    await this.audit.record({
      userId: options.actorId ?? null,
      action: 'reservation.created',
      entity: 'Reservation',
      entityId: created.id,
      metadata: {
        branchId,
        customerName: created.customerName,
        guestCount: created.guestCount,
        reservedAt: created.reservedAt.toISOString(),
        channel: created.channel,
      },
    });

    void this.webhooks.emitForBranch(branchId, 'reservation.created', {
      reservationId: created.id,
      customerName: created.customerName,
      phone: created.phone,
      guestCount: created.guestCount,
      reservedAt: created.reservedAt,
      channel: created.channel,
    });

    return created;
  }

  // Online (website/API) bookings are capped at what roughly 2 tables can
  // seat — a large party still gets in touch with the restaurant directly
  // rather than the site silently accepting a booking no single pair of
  // tables can actually hold. Computed from the branch's own configured
  // table capacities (largest two), not a hardcoded guest count, since
  // table sizes vary per restaurant. If the branch has no tables configured
  // yet, there's nothing to compare against — fail open rather than block
  // every online booking because the floor plan isn't set up.
  private async assertWithinOnlineBookingCapacity(
    branchId: string,
    guestCount: number,
  ) {
    const tables = await this.prisma.table.findMany({
      where: { floor: { branchId } },
      select: { capacity: true },
      orderBy: { capacity: 'desc' },
      take: 2,
    });
    if (tables.length === 0) return;

    const maxOnlineGuests = tables.reduce((sum, t) => sum + t.capacity, 0);
    if (guestCount > maxOnlineGuests) {
      throw new BadRequestException(
        `Online booking is limited to ${maxOnlineGuests} guests (about 2 tables). For a larger party, please call the restaurant directly to reserve.`,
      );
    }
  }

  async updateStatus(
    branchId: string,
    id: string,
    status: ReservationStatusDto,
    userId?: string,
  ) {
    const { updated, previousStatus } = await this.prisma.$transaction(async (tx) => {
      const initial = await tx.reservation.findFirst({
        where: { id, branchId },
        select: { tableId: true },
      });
      if (!initial) throw new NotFoundException('Reservation not found');
      if (initial.tableId) await lockTables(tx, [initial.tableId], [branchId]);
      const reservation = await tx.reservation.findFirst({ where: { id, branchId } });
      if (!reservation) throw new NotFoundException('Reservation not found');
      if (reservation.tableId !== initial.tableId) {
        throw new ConflictException('Reservation table changed. Refresh before retrying.');
      }
      const result = await tx.reservation.update({
        where: { id },
        data: { status },
      });

      // Arriving a reservation with an assigned table occupies it; completing
      // or cancelling releases it back to available. Mirrors the same
      // table-status side effect checkout() already applies for dine-in
      // orders, kept consistent rather than leaving reservations silently
      // out of sync with the floor view.
      if (result.tableId) {
        if (status === 'ARRIVED') {
          await tx.table.update({
            where: { id: result.tableId },
            data: { status: 'OCCUPIED', statusSince: new Date() },
          });
        } else if (
          status === 'COMPLETED' ||
          status === 'CANCELLED' ||
          status === 'NO_SHOW'
        ) {
          const liveOrder = await tx.order.findFirst({
            where: { branchId, tableId: result.tableId, status: { in: ['OPEN', 'BILLED'] } },
            select: { id: true },
          });
          if (!liveOrder) {
            await tx.table.update({
              where: { id: result.tableId },
              data: { status: 'AVAILABLE', statusSince: new Date() },
            });
          }
        }
      }

      return { updated: result, previousStatus: reservation.status };
    });

    await this.audit.record({
      userId,
      action: 'reservation.status_changed',
      entity: 'Reservation',
      entityId: id,
      metadata: { branchId, from: previousStatus, to: status },
    });

    this.realtime.emitToBranch(branchId, 'reservation.updated', {
      id: updated.id,
      status,
    });
    if (updated.tableId) {
      this.realtime.emitToBranch(branchId, 'table.updated', {
        id: updated.tableId,
      });
    }
    return updated;
  }
}
