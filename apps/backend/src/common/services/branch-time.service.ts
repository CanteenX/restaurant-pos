import type { Prisma } from '@prisma/client';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/** Looks up the restaurant timezone a branch's reports should be cut in. */
@Injectable()
export class BranchTimeService {
  constructor(private readonly prisma: PrismaService) {}

  async tzForBranch(
    branchId: string,
    db: Pick<Prisma.TransactionClient, 'branch'> = this.prisma,
  ): Promise<string> {
    const branch = await db.branch.findUnique({
      where: { id: branchId },
      select: { restaurant: { select: { timezone: true } } },
    });
    return branch?.restaurant.timezone ?? 'Asia/Kolkata';
  }

  async tzForRestaurant(restaurantId: string): Promise<string> {
    const r = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { timezone: true },
    });
    return r?.timezone ?? 'Asia/Kolkata';
  }
}
