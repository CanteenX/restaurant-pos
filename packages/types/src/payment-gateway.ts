import { z } from "zod";

// Online payment through a gateway adapter (see docs/PAYMENTS.md). The amount
// is optional: by default the server charges the order's whole balance due,
// computed from the bill, never from a client total.
export const gatewayMethodSchema = z.enum(["UPI", "CARD", "WALLET", "BANK_TRANSFER"]);
export type GatewayMethod = z.infer<typeof gatewayMethodSchema>;

export const createGatewayPaymentSchema = z.object({
  provider: z.string().trim().min(1).max(40),
  method: gatewayMethodSchema.default("UPI"),
  // One per attempt from the till; a retry with the same key returns the same
  // attempt instead of starting a second charge.
  idempotencyKey: z.string().min(8).max(64),
  // Part payment of the balance (split bill). Must not exceed the balance due.
  amount: z.coerce.number().positive().optional(),
});
export type CreateGatewayPaymentDto = z.infer<typeof createGatewayPaymentSchema>;

// Releases a stuck online-payment reservation (a create that timed out, or an
// attempt flagged for reconciliation) so the bill can be paid another way.
// It never records money. Staff must first check the provider dashboard that
// no payment was captured; the server also refuses any attempt the provider
// reports as captured.
export const releaseGatewayPaymentSchema = z
  .object({
    reason: z.string().trim().min(5).max(300),
    providerChecked: z.literal(true, {
      error:
        "Check the provider dashboard and confirm no payment was captured before releasing",
    }),
  })
  .strict();
export type ReleaseGatewayPaymentDto = z.infer<typeof releaseGatewayPaymentSchema>;

// Resolving a captured gateway payment that could not be put on the bill
// automatically (#391, owner decision "record or refund"). Both actions need
// the explicit-grant permission payments.gateway.release and a reason.
const resolutionReason = z.string().trim().min(5).max(300);

// Record: put the provider-confirmed captured amount on the bill. The server
// reads the amount from the provider; nothing about money comes from here.
export const recordGatewayPaymentSchema = z
  .object({ reason: resolutionReason })
  .strict();
export type RecordGatewayPaymentDto = z.infer<typeof recordGatewayPaymentSchema>;

// Refunded: staff already refunded the payment in the provider dashboard.
// Closes the attempt and frees the bill; records nothing on the bill.
export const refundedGatewayPaymentSchema = z
  .object({
    reason: resolutionReason,
    providerRefundChecked: z.literal(true, {
      error:
        "Refund the payment in the provider dashboard and confirm it before marking it refunded",
    }),
    /** The provider's refund id, so the refund can be found again. */
    refundReference: z
      .string()
      .trim()
      .min(3, "Enter the provider's refund reference (3 to 100 characters)")
      .max(100, "Enter the provider's refund reference (3 to 100 characters)"),
  })
  .strict();
export type RefundedGatewayPaymentDto = z.infer<
  typeof refundedGatewayPaymentSchema
>;

export const gatewayPaymentStatusSchema = z.enum([
  "CREATED",
  "PENDING",
  "SUCCEEDED",
  "FAILED",
  "EXPIRED",
]);
export type GatewayPaymentStatus = z.infer<typeof gatewayPaymentStatusSchema>;
