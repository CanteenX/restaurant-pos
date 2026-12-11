import { createHash } from 'node:crypto';
import type { CheckoutDto } from '@nventra/types';

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, child]) => [key, canonicalize(child)]),
  );
}

export function checkoutFingerprint(
  dto: CheckoutDto,
  actorId: string,
  fromGatewaySettlement: boolean,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify(canonicalize({ dto, actorId, fromGatewaySettlement })),
    )
    .digest('hex');
}
