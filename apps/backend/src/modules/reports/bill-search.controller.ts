import {
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import type { SessionUser } from '@nventra/types';
import type { Response } from 'express';
import type { z } from 'zod';
import { Auth } from '../../common/decorators/auth.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import {
  BillSearchService,
  billBranchQuery,
  billSearchQuery,
} from './bill-search.service';

@Auth('reports.access', 'dashboard.sales.view', 'reports.bills.read')
@Controller('v1/report-bills')
export class BillSearchController {
  constructor(private readonly bills: BillSearchService) {}

  @Get('presets')
  @Header('Cache-Control', 'no-store')
  presets(
    @CurrentUser() user: SessionUser,
    @Query(new ZodValidationPipe(billBranchQuery, 'query'))
    query: z.output<typeof billBranchQuery>,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.read(response, (signal) =>
      this.bills.presets(user, query.branchId, signal),
    );
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  search(
    @CurrentUser() user: SessionUser,
    @Query(new ZodValidationPipe(billSearchQuery, 'query'))
    query: z.output<typeof billSearchQuery>,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.read(response, (signal) =>
      this.bills.search(user, query, signal),
    );
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  detail(
    @CurrentUser() user: SessionUser,
    @Query(new ZodValidationPipe(billBranchQuery, 'query'))
    query: z.output<typeof billBranchQuery>,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id))
      throw new NotFoundException('Bill or branch not found');
    return this.read(response, (signal) =>
      this.bills.detail(user, query.branchId, id, signal),
    );
  }

  private async read<T>(
    response: Response,
    callback: (signal: AbortSignal) => Promise<T>,
  ) {
    const abort = new AbortController();
    const close = () => abort.abort();
    response.once('close', close);
    try {
      if (response.destroyed) close();
      return await callback(abort.signal);
    } finally {
      response.off('close', close);
    }
  }
}
