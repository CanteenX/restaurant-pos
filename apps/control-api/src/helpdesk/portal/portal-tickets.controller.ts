import type { IncomingMessage } from 'node:http';
import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpException, Inject, Logger, NotFoundException,
  Param, Post, Query, Req, ServiceUnavailableException, UseFilters } from '@nestjs/common';
import { controlCursorPage, controlResourceId, ticketMessagePage } from '@nventra/types';
import { portalTicketOpen, portalTicketStaffReply } from '@nventra/types/dist/control-portal-ticket';
import type { z } from 'zod';
import { PortalAuth, type PortalPrincipal } from '../../portal/portal-auth.js';
import { portalTokenFromRequest } from '../../portal/portal-auth.controller.js';
import { portalBusiness } from '../../portal/portal-read.js';
import { StaffAuth } from '../../staff/staff-auth.js';
import { sessionCookie, StaffExceptionFilter } from '../../staff/staff.controller.js';
import { listPortalTickets, openPortalTicket, ownsPortalTicket, publishPortalReply, readPortalTicket } from './portal-ticket-store.js';

function input<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new BadRequestException();
  return parsed.data;
}

const REJECTION_OUTCOMES: Readonly<Record<number, string>> = { 403: 'denied', 409: 'conflict', 429: 'rate_limited' };

function rejectionOutcome(error: unknown): string | undefined {
  return error instanceof HttpException ? REJECTION_OUTCOMES[error.getStatus()] : undefined;
}

function describeFailure(cause: unknown): string {
  if (!(cause instanceof Error)) return 'unknown';
  const meta = (cause as { meta?: { code?: unknown; message?: unknown } }).meta;
  const dbCode = typeof meta?.code === 'string' ? ' ' + meta.code : '';
  const dbMessage = typeof meta?.message === 'string' ? ': ' + meta.message.slice(0, 120) : '';
  return cause.name + dbCode + dbMessage;
}

@Controller('portal/tickets')
@UseFilters(StaffExceptionFilter)
export class PortalTicketsController {
  private readonly logger = new Logger(PortalTicketsController.name);
  constructor(@Inject(PortalAuth) private readonly auth: PortalAuth) {}

  @Get()
  list(@Req() req: IncomingMessage, @Query() query: unknown) {
    const page = input(controlCursorPage, query);
    return this.auth.withSession(portalTokenFromRequest(req), async (tx, { businessId }) => {
      await portalBusiness(tx, businessId, true);
      return listPortalTickets(tx, page);
    });
  }

  @Get(':id')
  detail(@Req() req: IncomingMessage, @Param('id') rawId: string, @Query() query: unknown) {
    const id = input(controlResourceId, rawId);
    const page = input(ticketMessagePage, query);
    return this.auth.withSession(portalTokenFromRequest(req), async (tx, { businessId }) => {
      const business = await portalBusiness(tx, businessId);
      if (business.hostedStatus !== 'active') {
        if (!await ownsPortalTicket(tx, id)) throw new NotFoundException();
        throw new ForbiddenException();
      }
      return readPortalTicket(tx, id, page);
    });
  }

  @Post()
  async open(@Req() req: IncomingMessage, @Body() body: unknown) {
    const draft = input(portalTicketOpen, body);
    const token = portalTokenFromRequest(req);
    let principal: PortalPrincipal | undefined;
    try {
      return await this.auth.withSession(token, async (tx, session) => {
        principal = session;
        await portalBusiness(tx, session.businessId, true);
        return await openPortalTicket(tx, draft);
      });
    } catch (error) {
      const outcome = principal && rejectionOutcome(error);
      if (!principal || !outcome) throw error;
      // The request transaction rolled back; keep the audit trail in a separate one and fail closed.
      await this.auth.recordTicketRejection(principal, draft.requestKey, outcome)
        .catch((cause: unknown) => {
          // Cause only (error class and database code): never the request body, key or account.
          this.logger.error('Portal ticket rejection could not be recorded (' + describeFailure(cause) + ')');
          throw new ServiceUnavailableException();
        });
      throw error;
    }
  }
}

@Controller('tickets')
@UseFilters(StaffExceptionFilter)
export class PortalTicketReplyController {
  constructor(@Inject(StaffAuth) private readonly auth: StaffAuth) {}

  @Post(':id/portal-replies')
  reply(@Req() req: IncomingMessage, @Param('id') rawId: string, @Body() body: unknown) {
    const id = input(controlResourceId, rawId);
    const draft = input(portalTicketStaffReply, body);
    return this.auth.access.withPermission(sessionCookie(req), 'cc.ticket.reply',
      (tx, actor) => publishPortalReply(tx, id, actor.id, draft));
  }
}
