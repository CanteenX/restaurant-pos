import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma, type GatewayPayment } from '@prisma/client';
import type {
  CreateGatewayPaymentDto,
  ReleaseGatewayPaymentDto,
} from '@nventra/types';
import { lockOrders } from '../../modules/orders/order-lock';
import { OrdersService } from '../../modules/orders/orders.service';
import { PrismaService } from '../../prisma/prisma.service';
import type { ProviderContext } from '../providers/provider';
import { getProvider } from '../providers/registry';
import { decryptSecret } from '../secret-box';
import { assertAssignedToBranch } from './branch-assignment';
import { recordLateCapture, releaseNote } from './late-capture';
import {
  assertReleasable,
  RELEASE_TERMINAL_STATUSES,
  sameReleaseState,
} from './gateway-release';
import {
  gatewayQrPastClose,
  isPaymentGateway,
  mapGatewayError,
  nextAttemptStatus,
  settlementRequest,
  toMinorUnits,
  unsettledGatewayReservation,
  type GatewayMethod,
  type PaymentGatewayProvider,
  type PaymentStatusResult,
} from './payment-gateway';

/** What the provider reported when asked; nulls when it could not be asked. */
export interface ProviderSnapshot {
  queryOk: boolean;
  status: PaymentStatusResult['status'] | null;
  /** Rupees the provider confirms captured; null unless SUCCEEDED with a sane amount. */
  capturedAmount: Prisma.Decimal | null;
}

/** The captured amount in a provider report, or null if nothing was captured. */
function capturedFromReport(
  report: PaymentStatusResult,
): Prisma.Decimal | null {
  if (
    report.status !== 'SUCCEEDED' ||
    !Number.isSafeInteger(report.amountMinor) ||
    report.amountMinor <= 0
  ) {
    return null;
  }
  return new Prisma.Decimal(report.amountMinor).div(100).toDecimalPlaces(2);
}

/**
 * Online payments through a gateway adapter. Owns the attempt rows and the one
 * place a confirmed gateway payment becomes an order payment (see
 * docs/PAYMENTS.md). Amounts are Decimal throughout; the adapter sees paise.
 */
@Injectable()
export class PaymentGatewayService {
  private readonly logger = new Logger(PaymentGatewayService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
  ) {}

  private gateway(key: string): PaymentGatewayProvider {
    const p = getProvider(key);
    if (!isPaymentGateway(p)) {
      throw new NotFoundException('Unknown payment gateway');
    }
    return p;
  }

  /** Decrypted credentials of an enabled connection, or null. */
  private async context(
    restaurantId: string,
    provider: string,
  ): Promise<ProviderContext | null> {
    const c = await this.prisma.integrationConnection.findUnique({
      where: { restaurantId_provider: { restaurantId, provider } },
    });
    if (!c || !c.enabled || !c.credentialsEnc) return null;
    try {
      const credentials = JSON.parse(
        decryptSecret(c.credentialsEnc, `${restaurantId}:${provider}`),
      ) as Record<string, string>;
      return {
        restaurantId,
        externalAccountId: c.externalAccountId,
        credentials,
      };
    } catch {
      return null;
    }
  }

  /**
   * Gateways the till may offer: enabled, with saved keys, and a connection
   * test that passed. Names only - nothing about the credentials.
   */
  async available(restaurantId: string) {
    const rows = await this.prisma.integrationConnection.findMany({
      where: {
        restaurantId,
        enabled: true,
        status: 'CONNECTED',
        credentialsEnc: { not: null },
      },
      select: { provider: true },
      orderBy: { provider: 'asc' },
    });
    return rows
      .map((r) => getProvider(r.provider))
      .filter(isPaymentGateway)
      .map((p) => ({ key: p.key, name: p.name }));
  }

  view(a: GatewayPayment) {
    return {
      id: a.id,
      orderId: a.orderId,
      provider: a.provider,
      method: a.method,
      amount: a.amount.toFixed(2),
      currency: a.currency,
      status: a.status,
      externalId: a.externalId,
      action: a.action,
      failureCode: a.failureCode,
      failureMessage: a.failureMessage,
      settled: a.paymentId !== null,
      settlementError: a.settlementError,
      released: a.releasedAt !== null,
      releasedAt: a.releasedAt,
      releaseReason: a.releaseReason,
      resolution: a.resolution,
      resolvedAt: a.resolvedAt,
      resolutionReason: a.resolutionReason,
      refundReference: a.refundReference,
      capturedAmount: a.capturedAmount?.toFixed(2) ?? null,
      overpaidAmount: a.overpaidAmount?.toFixed(2) ?? null,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
    };
  }

  async createAttempt(
    user: { id: string; restaurantId: string },
    branchId: string,
    orderId: string,
    dto: CreateGatewayPaymentDto,
  ) {
    const gateway = this.gateway(dto.provider);
    const ctx = await this.context(user.restaurantId, gateway.key);
    if (!ctx) {
      throw new BadRequestException(
        `${gateway.name} is not connected - set it up under Integrations`,
      );
    }
    const prior = await this.prisma.gatewayPayment.findUnique({
      where: {
        orderId_idempotencyKey: { orderId, idempotencyKey: dto.idempotencyKey },
      },
    });
    if (prior) return this.replay(prior, branchId, dto);

    // Refresh may make network calls and settle money. Finish it before
    // locking the order and re-reading the live reservations.
    await this.refreshOpen(user.restaurantId, branchId, orderId);
    const reservation = await this.prisma.$transaction(async (tx) => {
      await lockOrders(tx, branchId, orderId);
      const repeated = await tx.gatewayPayment.findUnique({
        where: {
          orderId_idempotencyKey: {
            orderId,
            idempotencyKey: dto.idempotencyKey,
          },
        },
      });
      if (repeated) return { existing: repeated };

      const live = await tx.gatewayPayment.findMany({
        where: {
          restaurantId: user.restaurantId,
          branchId,
          orderId,
          ...unsettledGatewayReservation(),
        },
        orderBy: { createdAt: 'asc' },
      });
      const amount = await this.chargeableAmount(
        branchId,
        orderId,
        dto.amount,
        tx,
      );
      if (live.length > 0) {
        const same = live.find(
          (attempt) =>
            attempt.status !== 'SUCCEEDED' &&
            !attempt.settlementError &&
            attempt.provider === gateway.key &&
            attempt.method === dto.method &&
            attempt.amount.equals(amount),
        );
        if (same) return { existing: same };
        throw new ConflictException(
          'An online payment is still open or settling on this bill',
        );
      }
      return {
        attempt: await tx.gatewayPayment.create({
          data: {
            restaurantId: user.restaurantId,
            branchId,
            orderId,
            provider: gateway.key,
            method: dto.method,
            amount,
            idempotencyKey: dto.idempotencyKey,
            createdById: user.id,
          },
        }),
      };
    });
    if (reservation.existing)
      return this.replay(reservation.existing, branchId, dto);
    return this.view(
      await this.startAtGateway(gateway, ctx, reservation.attempt),
    );
  }

  /** The bill's payable QR, checked with the gateway first (for a reloaded till). */
  async openAttempt(restaurantId: string, branchId: string, orderId: string) {
    const live = await this.refreshOpen(restaurantId, branchId, orderId);
    return { attempt: live[0] ? this.view(live[0]) : null };
  }

  /**
   * Attempts on the order that can still be paid at the gateway, after asking
   * the gateway about each (so a paid one settles, an expired one drops out).
   * If the gateway cannot be asked the attempt is kept while it may still be
   * payable, but never past its close time: a closed QR cannot collect, and
   * it must not hold the bill while the gateway is switched off. The row is
   * left as it is, so a late success report is still taken (and flagged).
   */
  private async refreshOpen(
    restaurantId: string,
    branchId: string,
    orderId: string,
  ): Promise<GatewayPayment[]> {
    const rows = await this.prisma.gatewayPayment.findMany({
      where: {
        restaurantId,
        branchId,
        orderId,
        status: { in: ['CREATED', 'PENDING'] },
        externalId: { not: null },
        settlementError: null,
      },
      orderBy: { createdAt: 'asc' },
    });
    const live: GatewayPayment[] = [];
    for (const row of rows) {
      const after = await this.tryRefresh(restaurantId, row);
      if (
        (after.status === 'CREATED' || after.status === 'PENDING') &&
        !after.settlementError &&
        !gatewayQrPastClose(after.createdAt)
      ) {
        live.push(after);
      }
    }
    return live;
  }

  private async tryRefresh(
    restaurantId: string,
    row: GatewayPayment,
  ): Promise<GatewayPayment> {
    const ctx = await this.context(restaurantId, row.provider);
    const p = getProvider(row.provider);
    if (!ctx || !isPaymentGateway(p) || !row.externalId) return row;
    try {
      const report = await p.fetchStatus(ctx, row.externalId);
      return await this.applyReport(row, report);
    } catch (e) {
      if (e instanceof HttpException) throw e;
      this.logger.warn(
        `gateway ${row.provider} status check failed: ${mapGatewayError(e).code}`,
      );
      return row;
    }
  }

  private replay(
    prior: GatewayPayment,
    branchId: string,
    dto: CreateGatewayPaymentDto,
  ) {
    if (
      prior.branchId !== branchId ||
      prior.provider !== dto.provider ||
      prior.method !== dto.method ||
      (dto.amount !== undefined && !prior.amount.equals(dto.amount))
    ) {
      throw new ConflictException(
        'This idempotency key was already used for another payment',
      );
    }
    return this.view(prior);
  }

  /** The order's balance due (or the requested part of it), as Decimal. */
  private async chargeableAmount(
    branchId: string,
    orderId: string,
    requested: number | undefined,
    db: Prisma.TransactionClient,
  ): Promise<Prisma.Decimal> {
    const order = await db.order.findFirst({
      where: { id: orderId, branchId },
      select: { status: true, acceptance: true },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.status !== 'OPEN') {
      throw new BadRequestException('Order is not open for payment');
    }
    if (order.acceptance === 'PENDING') {
      throw new ConflictException(
        'This order has not been accepted yet - accept it before taking payment',
      );
    }
    const bill = await this.orders.previewBill(branchId, orderId, {}, db);
    const balance = new Prisma.Decimal(bill.balanceDue).toDecimalPlaces(2);
    if (balance.lte(0)) throw new BadRequestException('Nothing left to pay');
    if (requested === undefined) return balance;
    const amount = new Prisma.Decimal(requested);
    if (amount.decimalPlaces() > 2) {
      throw new BadRequestException('Amount can have at most 2 decimals');
    }
    if (amount.gt(balance)) {
      throw new BadRequestException(
        `Amount exceeds the balance due (${balance.toFixed(2)})`,
      );
    }
    return amount;
  }

  private async startAtGateway(
    gateway: PaymentGatewayProvider,
    ctx: ProviderContext,
    attempt: GatewayPayment,
  ): Promise<GatewayPayment> {
    const amountMinor = toMinorUnits(attempt.amount);
    let created: Awaited<ReturnType<PaymentGatewayProvider['createPayment']>>;
    try {
      created = await gateway.createPayment(ctx, {
        attemptId: attempt.id,
        idempotencyKey: attempt.idempotencyKey,
        amountMinor,
        currency: attempt.currency,
        method: attempt.method as GatewayMethod,
        description: `Order ${attempt.orderId}`,
      });
    } catch (e) {
      const g = mapGatewayError(e);
      this.logger.warn(`gateway ${gateway.key} create failed: ${g.code}`);
      return this.recordGatewayCreation(attempt, {
        status: g.retryable ? 'CREATED' : 'FAILED',
        failureCode: g.code,
        failureMessage: g.message.slice(0, 300),
      });
    }
    if (created.amountMinor !== amountMinor) {
      // A remote payment resource exists. Keep the local amount reserved
      // and retain the provider reference for reconciliation.
      return this.recordGatewayCreation(attempt, {
        externalId: created.externalId,
        settlementError: 'Gateway amount must be reconciled before settlement',
      });
    }
    // Persist outside the provider try/catch. A local write failure does not
    // establish that the provider rejected the payment.
    return this.recordGatewayCreation(attempt, {
      externalId: created.externalId,
      status: created.status,
      action: created.action as unknown as Prisma.InputJsonValue,
    });
  }

  private recordGatewayCreation(
    attempt: GatewayPayment,
    data: Prisma.GatewayPaymentUpdateManyMutationInput,
  ): Promise<GatewayPayment> {
    return this.prisma.$transaction(async (tx) => {
      await lockOrders(tx, attempt.branchId, attempt.orderId);
      await tx.gatewayPayment.updateMany({
        where: {
          id: attempt.id,
          status: 'CREATED',
          externalId: null,
          paymentId: null,
        },
        data,
      });
      return tx.gatewayPayment.findUniqueOrThrow({ where: { id: attempt.id } });
    });
  }

  async get(restaurantId: string, id: string) {
    return this.view(await this.find(restaurantId, id));
  }

  private async find(restaurantId: string, id: string) {
    const a = await this.prisma.gatewayPayment.findFirst({
      where: { id, restaurantId },
    });
    if (!a) throw new NotFoundException('Payment attempt not found');
    return a;
  }

  /** Asks the gateway for the latest status (for tills polling a QR). */
  async refresh(restaurantId: string, id: string) {
    const attempt = await this.find(restaurantId, id);
    if (!attempt.externalId) return this.view(attempt);
    const gateway = this.gateway(attempt.provider);
    const ctx = await this.context(restaurantId, attempt.provider);
    if (!ctx) {
      throw new BadRequestException('The payment gateway is not connected');
    }
    let report: PaymentStatusResult;
    try {
      report = await gateway.fetchStatus(ctx, attempt.externalId);
    } catch (e) {
      const g = mapGatewayError(e);
      throw new BadRequestException(
        `Could not check the payment: ${g.message}`,
      );
    }
    return this.view(await this.applyReport(attempt, report));
  }

  /**
   * Staff release of a stuck reservation (permission payments.gateway.release,
   * granted to no role by default). Asks the provider first, outside any
   * transaction, and refuses anything it reports captured; then re-checks and
   * writes under the shared order lock with an audit row. Records no money.
   */
  async releaseAttempt(
    user: { id: string; restaurantId: string },
    branchId: string,
    id: string,
    dto: ReleaseGatewayPaymentDto,
  ) {
    await assertAssignedToBranch(this.prisma, user.id, branchId);
    const attempt = await this.prisma.gatewayPayment.findFirst({
      where: { id, branchId, restaurantId: user.restaurantId },
    });
    if (!attempt) throw new NotFoundException('Payment attempt not found');
    assertReleasable(attempt);
    const provider = attempt.externalId
      ? await this.providerStatusForRelease(user.restaurantId, attempt)
      : null;

    const released = await this.prisma.$transaction(async (tx) => {
      await lockOrders(tx, branchId, attempt.orderId);
      const current = await tx.gatewayPayment.findUniqueOrThrow({
        where: { id },
      });
      assertReleasable(current);
      if (!sameReleaseState(attempt, current)) {
        throw new ConflictException(
          'The online payment changed while it was being checked. Refresh and try again.',
        );
      }
      await tx.gatewayPayment.update({
        where: { id },
        data: {
          releasedAt: new Date(),
          releasedById: user.id,
          releaseReason: dto.reason,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: 'payment.gateway_released',
          entity: 'Order',
          entityId: attempt.orderId,
          metadata: {
            attemptId: id,
            provider: attempt.provider,
            externalId: attempt.externalId,
            amount: attempt.amount.toFixed(2),
            status: current.status,
            settlementError: current.settlementError,
            reason: dto.reason,
            providerVerified: provider !== null,
            providerStatus: provider?.status ?? null,
          },
        },
      });
      return tx.gatewayPayment.findUniqueOrThrow({ where: { id } });
    });
    return this.view(released);
  }

  /**
   * Asks the provider for the attempt's current status. Fails closed (409)
   * when the gateway is not connected or cannot be asked; `action` names
   * what is being refused ("released", "recorded").
   */
  private async askProvider(
    restaurantId: string,
    attempt: GatewayPayment,
    action: string,
  ): Promise<PaymentStatusResult> {
    const ctx = await this.context(restaurantId, attempt.provider);
    if (!ctx || !attempt.externalId) {
      throw new ConflictException(
        `The payment gateway is not connected, so this payment cannot be checked. Reconnect it before it can be ${action}.`,
      );
    }
    try {
      return await this.gateway(attempt.provider).fetchStatus(
        ctx,
        attempt.externalId,
      );
    } catch (e) {
      throw new ConflictException(
        `Could not check the payment at the provider, so it cannot be ${action}: ${mapGatewayError(e).message}`,
      );
    }
  }

  /**
   * Best effort: what the provider reports right now, for the audit trail of
   * an action that must not depend on the provider being reachable (marking
   * a payment refunded). Never throws; `queryOk: false` when it could not ask.
   */
  async providerSnapshot(
    restaurantId: string,
    attempt: GatewayPayment,
  ): Promise<ProviderSnapshot> {
    try {
      const report = await this.askProvider(restaurantId, attempt, 'checked');
      return {
        queryOk: true,
        status: report.status,
        capturedAmount: capturedFromReport(report),
      };
    } catch (e) {
      this.logger.warn(
        `gateway attempt ${attempt.id}: provider status unavailable for the audit: ${e instanceof Error ? e.message : String(e)}`,
      );
      return { queryOk: false, status: null, capturedAmount: null };
    }
  }

  /**
   * The amount the provider confirms captured, for recording it on the bill.
   * Fails closed unless the provider reports SUCCEEDED with a sane amount.
   */
  async providerCapturedAmount(
    restaurantId: string,
    attempt: GatewayPayment,
  ): Promise<Prisma.Decimal> {
    const report = await this.askProvider(restaurantId, attempt, 'recorded');
    const captured = capturedFromReport(report);
    if (!captured) {
      throw new ConflictException(
        'The provider does not confirm this payment as captured, so it cannot be recorded. Check the provider dashboard.',
      );
    }
    return captured;
  }

  /** The provider's current status; refuses when it is captured or unknown. */
  private async providerStatusForRelease(
    restaurantId: string,
    attempt: GatewayPayment,
  ): Promise<PaymentStatusResult> {
    const report = await this.askProvider(restaurantId, attempt, 'released');
    if (report.status === 'SUCCEEDED') {
      throw new ConflictException(
        'The provider reports this payment as captured. It cannot be released: settle or refund it at the provider.',
      );
    }
    // Fail closed (#391): only a provider-verified FAILED or EXPIRED proves
    // the QR can no longer collect. Pending, created or anything else may
    // still be paid, whatever the clock says.
    if (!RELEASE_TERMINAL_STATUSES.has(report.status)) {
      throw new ConflictException(
        'The provider still shows this payment as open, so the guest could still pay it. Wait until it expires or fails at the provider, then release it.',
      );
    }
    return report;
  }

  async reconcileCreate(
    user: { id: string; restaurantId: string },
    branchId: string,
    id: string,
    externalId: string,
  ) {
    const assertAssigned = (db: Prisma.TransactionClient) =>
      assertAssignedToBranch(db, user.id, branchId);
    await assertAssigned(this.prisma);
    const attempt = await this.prisma.gatewayPayment.findFirst({
      where: { id, branchId, restaurantId: user.restaurantId },
    });
    if (!attempt) throw new NotFoundException('Payment attempt not found');
    if (attempt.externalId === externalId)
      return this.refresh(user.restaurantId, id);
    if (
      attempt.externalId ||
      attempt.status !== 'CREATED' ||
      attempt.paymentId
    ) {
      throw new ConflictException(
        'Payment attempt is no longer awaiting reconciliation',
      );
    }
    const gateway = this.gateway(attempt.provider);
    const ctx = await this.context(user.restaurantId, attempt.provider);
    if (!ctx || !gateway.recoverPayment) {
      throw new BadRequestException(
        'Payment recovery is unavailable for this gateway',
      );
    }
    const amountMinor = toMinorUnits(attempt.amount);
    let report: PaymentStatusResult & { configuredAmountMinor: number };
    try {
      report = await gateway.recoverPayment(ctx, externalId, {
        attemptId: attempt.id,
        idempotencyKey: attempt.idempotencyKey,
      });
    } catch (error) {
      if (mapGatewayError(error).code === 'NOT_FOUND') {
        throw new NotFoundException('No matching provider payment');
      }
      throw new BadRequestException(
        'Could not verify the payment at the provider',
      );
    }
    const mismatched =
      report.configuredAmountMinor !== amountMinor ||
      report.amountMinor !== amountMinor;
    if (
      report.externalId !== externalId ||
      (!mismatched &&
        report.status !== 'SUCCEEDED' &&
        report.status !== 'EXPIRED')
    ) {
      throw new ConflictException(
        'Provider must confirm the exact payment or an unpaid closed QR',
      );
    }
    const settlementError = mismatched
      ? 'Provider amount requires manual reconciliation'
      : null;

    const linked = await this.prisma.$transaction(async (tx) => {
      await lockOrders(tx, branchId, attempt.orderId);
      await assertAssigned(tx);
      const updated = await tx.gatewayPayment.updateMany({
        where: { id, status: 'CREATED', externalId: null, paymentId: null },
        data: {
          externalId,
          status: report.status,
          failureCode: null,
          failureMessage: null,
          settlementError,
        },
      });
      const current = await tx.gatewayPayment.findUniqueOrThrow({
        where: { id },
      });
      if (current.externalId !== externalId) {
        throw new ConflictException(
          'Payment attempt changed during reconciliation',
        );
      }
      if (updated.count) {
        await tx.auditLog.create({
          data: {
            userId: user.id,
            action: 'payment.gateway_create_reconciled',
            entity: 'Order',
            entityId: attempt.orderId,
            metadata: {
              attemptId: id,
              externalId,
              providerStatus: report.status,
              amountMismatch: mismatched,
              ...releaseNote(current),
            },
          },
        });
      }
      return current;
    });
    return this.view(
      mismatched ? linked : await this.applyReport(linked, report),
    );
  }

  /** Public webhook: any failure to verify is a plain 401. */
  async receiveWebhook(
    restaurantId: string,
    providerKey: string,
    headers: Record<string, string | string[] | undefined>,
    rawBody: string,
  ) {
    const deny = () => new UnauthorizedException('Invalid webhook signature');
    const p = getProvider(providerKey);
    if (!isPaymentGateway(p)) throw deny();
    const ctx = await this.context(restaurantId, providerKey);
    if (!ctx) throw deny();
    let event: PaymentStatusResult;
    try {
      event = await p.verifyWebhook(ctx, headers, rawBody);
    } catch (e) {
      const g = mapGatewayError(e);
      if (g.code === 'INVALID_SIGNATURE') throw deny();
      throw new BadRequestException(g.message);
    }
    const attempt = await this.prisma.gatewayPayment.findFirst({
      where: {
        restaurantId,
        provider: providerKey,
        externalId: event.externalId,
      },
    });
    // Not ours (or already deleted with its order): acknowledge, do nothing,
    // but leave a trace - a create that timed out may still have charged.
    if (!attempt) {
      this.logger.warn(
        `gateway ${providerKey} webhook for unknown payment ${event.externalId} (${event.status}) ignored`,
      );
      return { ok: true, ignored: true };
    }
    const after = await this.applyReport(attempt, event);
    return {
      ok: true,
      status: after.status,
      settled: after.paymentId !== null,
    };
  }

  /**
   * Moves the attempt to the reported status, then settles it if it has
   * succeeded and is not settled yet. Safe to run any number of times.
   */
  private async applyReport(
    attempt: GatewayPayment,
    report: PaymentStatusResult,
  ): Promise<GatewayPayment> {
    let lateCapture: GatewayPayment | null = null;
    const current = await this.prisma.$transaction(async (tx) => {
      await lockOrders(tx, attempt.branchId, attempt.orderId);
      const latest = await tx.gatewayPayment.findUniqueOrThrow({
        where: { id: attempt.id },
      });
      const next = nextAttemptStatus(latest.status, report.status);
      if (!next) return latest;
      // Money reported on a flagged or released attempt is never dropped
      // silently: it is audited (once) whatever happens to it below.
      if (await recordLateCapture(tx, latest, report)) lateCapture = latest;
      if (
        next === 'SUCCEEDED' &&
        report.amountMinor !== toMinorUnits(latest.amount)
      ) {
        // Captured, but not for the bill's amount: record the capture
        // (SUCCEEDED, so it blocks further tender and can never be released)
        // and flag it for a person. Never settled automatically.
        const reason = 'The gateway confirmed a different amount';
        const flagged = await tx.gatewayPayment.update({
          where: { id: latest.id },
          data: {
            status: 'SUCCEEDED',
            settlementError: latest.settlementError ?? reason,
            failureCode: null,
            failureMessage: null,
          },
        });
        if (latest.settlementError) return flagged;
        await tx.auditLog.create({
          data: {
            userId: latest.createdById,
            action: 'payment.gateway_unsettled',
            entity: 'Order',
            entityId: latest.orderId,
            metadata: { attemptId: latest.id, reason },
          },
        });
        return flagged;
      }
      return tx.gatewayPayment.update({
        where: { id: latest.id },
        data: {
          status: next,
          failureCode:
            next === 'SUCCEEDED' ? null : (report.failureCode ?? null),
          failureMessage:
            next === 'SUCCEEDED'
              ? null
              : (report.failureMessage?.slice(0, 300) ?? null),
        },
      });
    });
    if (lateCapture) this.warnLateCapture(lateCapture);
    if (
      current.status === 'SUCCEEDED' &&
      !current.paymentId &&
      !current.settlementError
    ) {
      return this.settle(current);
    }
    return current;
  }

  /** After commit: staff must check the provider for money after a hold. */
  private warnLateCapture(attempt: GatewayPayment): void {
    const held = attempt.releasedAt ? 'released' : 'flagged';
    this.logger.warn(
      `gateway attempt ${attempt.id} (order ${attempt.orderId}) was reported captured after it was ${held}; check the provider and record or refund it`,
    );
  }

  private async settle(attempt: GatewayPayment): Promise<GatewayPayment> {
    const req = settlementRequest({
      ...attempt,
      method: attempt.method as GatewayMethod,
    });
    let error: string | null = null;
    try {
      await this.orders.checkout(
        attempt.branchId,
        attempt.orderId,
        attempt.createdById,
        req,
        false,
        true,
      );
    } catch (e) {
      if (!(e instanceof HttpException)) throw e;
      error = e.message;
    }
    // Whoever created it, the payment row keyed on this attempt is the truth:
    // a concurrent settle that lost the race still finds it here. Link or
    // flag under the shared order lock (#391), deciding from what is
    // committed now, so a staff checkout never sees a half-written attempt.
    const outcome = await this.prisma.$transaction(async (tx) => {
      await lockOrders(tx, attempt.branchId, attempt.orderId);
      const held = await tx.gatewayPayment.findUniqueOrThrow({
        where: { id: attempt.id },
        select: { releasedAt: true },
      });
      const payment = await tx.payment.findFirst({
        where: { orderId: attempt.orderId, clientRequestId: req.requestId },
        select: { id: true },
      });
      if (!payment) {
        const reason = (error ?? 'Settlement failed').slice(0, 300);
        const flagged = await tx.gatewayPayment.updateMany({
          where: { id: attempt.id, paymentId: null },
          data: { settlementError: reason },
        });
        if (flagged.count) {
          await tx.auditLog.create({
            data: {
              userId: attempt.createdById,
              action: 'payment.gateway_unsettled',
              entity: 'Order',
              entityId: attempt.orderId,
              metadata: { attemptId: attempt.id, reason, ...releaseNote(held) },
            },
          });
        }
        const row = await tx.gatewayPayment.findUniqueOrThrow({
          where: { id: attempt.id },
        });
        return { row, unsettled: flagged.count > 0 ? reason : null };
      }
      const update = await tx.gatewayPayment.updateMany({
        where: { id: attempt.id, paymentId: null },
        data: { paymentId: payment.id, settledAt: new Date() },
      });
      if (update.count) {
        await tx.auditLog.create({
          data: {
            userId: attempt.createdById,
            action: 'payment.gateway_settled',
            entity: 'Order',
            entityId: attempt.orderId,
            metadata: {
              attemptId: attempt.id,
              provider: attempt.provider,
              externalId: attempt.externalId,
              amount: attempt.amount.toFixed(2),
              ...releaseNote(held),
            },
          },
        });
      }
      const row = await tx.gatewayPayment.findUniqueOrThrow({
        where: { id: attempt.id },
      });
      return { row, unsettled: null };
    });
    if (outcome.unsettled) {
      // The money moved at the gateway but the order could not take it: needs a person.
      this.logger.error(
        `gateway attempt ${attempt.id} unsettled: ${outcome.unsettled}`,
      );
    }
    return outcome.row;
  }
}
