import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  createGatewayPaymentSchema,
  recordGatewayPaymentSchema,
  refundedGatewayPaymentSchema,
  releaseGatewayPaymentSchema,
  type CreateGatewayPaymentDto,
  type RecordGatewayPaymentDto,
  type RefundedGatewayPaymentDto,
  type ReleaseGatewayPaymentDto,
  type SessionUser,
} from '@nventra/types';
import type { Request } from 'express';
import { z } from 'zod';
import { Auth } from '../../common/decorators/auth.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequiredBranchIdPipe } from '../../common/pipes/required-branch-id.pipe';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { BranchAccessService } from '../../common/services/branch-access.service';
import { GatewayResolutionService } from './gateway-resolution.service';
import { PaymentGatewayService } from './payment-gateway.service';

// Taking an online payment is taking payment on a bill: the same
// `bills.print` permission as checkout. The restaurant comes from the session.
@ApiTags('payment-gateway')
@Controller('v1/payment-gateway')
export class PaymentGatewayController {
  constructor(
    private readonly svc: PaymentGatewayService,
    private readonly resolution: GatewayResolutionService,
    private readonly branchAccess: BranchAccessService,
  ) {}

  /** Connected gateways the till can offer (e.g. "Pay by UPI QR"). */
  @Auth('bills.print')
  @Get('available')
  available(@CurrentUser() user: SessionUser) {
    return this.svc.available(user.restaurantId);
  }

  @Auth('bills.print')
  @Post('orders/:orderId/attempts')
  async create(
    @CurrentUser() user: SessionUser,
    @Query('branchId') branchId: string,
    @Param('orderId') orderId: string,
    @Body(new ZodValidationPipe(createGatewayPaymentSchema))
    body: CreateGatewayPaymentDto,
  ) {
    await this.branchAccess.assertAccess(user.restaurantId, branchId);
    return this.svc.createAttempt(user, branchId, orderId, body);
  }

  /** The bill's still-payable gateway QR, so a reloaded till can resume it. */
  @Auth('bills.print')
  @Get('orders/:orderId/attempts/open')
  async open(
    @CurrentUser() user: SessionUser,
    @Query('branchId') branchId: string,
    @Param('orderId') orderId: string,
  ) {
    await this.branchAccess.assertAccess(user.restaurantId, branchId);
    return this.svc.openAttempt(user.restaurantId, branchId, orderId);
  }

  @Auth('bills.print')
  @Get('attempts/:id')
  get(@CurrentUser() user: SessionUser, @Param('id') id: string) {
    return this.svc.get(user.restaurantId, id);
  }

  @Auth('bills.print', 'settings.manage')
  @Post('attempts/:id/reconcile-create')
  async reconcileCreate(
    @CurrentUser() user: SessionUser,
    @Query('branchId', RequiredBranchIdPipe) branchId: string,
    @Param('id') id: string,
    @Body(
      new ZodValidationPipe(
        z
          .object({
            externalId: z.string().min(1).max(80),
          })
          .strict(),
      ),
    )
    body: { externalId: string },
  ) {
    await this.branchAccess.assertAccess(user.restaurantId, branchId);
    return this.svc.reconcileCreate(user, branchId, id, body.externalId);
  }

  /**
   * Releases a stuck reservation (a create that timed out, or an attempt
   * flagged for reconciliation) so the bill can be paid another way. Never
   * records money. Staff must check the provider dashboard first; captured
   * payments are refused. Explicit-grant permission only.
   */
  @Auth('payments.gateway.release')
  @Post('attempts/:id/release')
  async release(
    @CurrentUser() user: SessionUser,
    @Query('branchId', RequiredBranchIdPipe) branchId: string,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(releaseGatewayPaymentSchema))
    body: ReleaseGatewayPaymentDto,
  ) {
    await this.branchAccess.assertAccess(user.restaurantId, branchId);
    return this.svc.releaseAttempt(user, branchId, id, body);
  }

  /** Captured payments on the bill that a manager must record or refund. */
  @Auth('bills.print')
  @Get('orders/:orderId/attempts/unresolved')
  async unresolved(
    @CurrentUser() user: SessionUser,
    @Query('branchId', RequiredBranchIdPipe) branchId: string,
    @Param('orderId') orderId: string,
  ) {
    await this.branchAccess.assertAccess(user.restaurantId, branchId);
    return this.resolution.unresolved(user, branchId, orderId);
  }

  /**
   * Records a captured payment that could not be settled automatically on
   * the bill, for the amount the provider confirms (up to the balance; any
   * excess is kept as owed to the guest). Explicit-grant permission only.
   */
  @Auth('payments.gateway.release')
  @Post('attempts/:id/record')
  async record(
    @CurrentUser() user: SessionUser,
    @Query('branchId', RequiredBranchIdPipe) branchId: string,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(recordGatewayPaymentSchema))
    body: RecordGatewayPaymentDto,
  ) {
    await this.branchAccess.assertAccess(user.restaurantId, branchId);
    return this.resolution.record(user, branchId, id, body);
  }

  /**
   * Marks a captured payment refunded after staff refunded it in the provider
   * dashboard: frees the bill, records nothing. Explicit-grant permission only.
   */
  @Auth('payments.gateway.release')
  @Post('attempts/:id/refunded')
  async refunded(
    @CurrentUser() user: SessionUser,
    @Query('branchId', RequiredBranchIdPipe) branchId: string,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(refundedGatewayPaymentSchema))
    body: RefundedGatewayPaymentDto,
  ) {
    await this.branchAccess.assertAccess(user.restaurantId, branchId);
    return this.resolution.refunded(user, branchId, id, body);
  }

  @Auth('bills.print')
  @Post('attempts/:id/refresh')
  refresh(@CurrentUser() user: SessionUser, @Param('id') id: string) {
    return this.svc.refresh(user.restaurantId, id);
  }
}

// Deliberately unauthenticated: the caller is the gateway. Trust comes only
// from the adapter's signature check over the exact bytes received.
@ApiTags('payment-gateway')
@Controller('v1/payment-gateway/webhook')
export class PaymentGatewayWebhookController {
  constructor(private readonly svc: PaymentGatewayService) {}

  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @HttpCode(200)
  @Post(':restaurantId/:provider')
  receive(
    @Param('restaurantId') restaurantId: string,
    @Param('provider') provider: string,
    @Headers() headers: Record<string, string>,
    @Req() req: Request & { rawBody?: Buffer },
  ) {
    if (!req.rawBody) throw new BadRequestException('Empty body');
    return this.svc.receiveWebhook(
      restaurantId,
      provider,
      headers,
      req.rawBody.toString('utf8'),
    );
  }
}
