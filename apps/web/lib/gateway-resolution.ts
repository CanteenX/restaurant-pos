// Resolving a captured gateway payment that could not be put on the bill
// (#391, owner decision "record or refund"). The server validates everything
// again with the shared schemas; this only decides when the till may submit.

/** Explicit-grant permission: no role holds it by default. */
export const RESOLUTION_PERMISSION = "payments.gateway.release";

const REASON_MIN = 5;
const REASON_MAX = 300;
const REFERENCE_MIN = 3;
const REFERENCE_MAX = 100;

export function resolutionReasonValid(reason: string): boolean {
  const r = reason.trim();
  return r.length >= REASON_MIN && r.length <= REASON_MAX;
}

/** The provider's refund reference is required: 3 to 100 characters after trimming. */
export function refundReferenceValid(reference: string): boolean {
  const r = reference.trim();
  return r.length >= REFERENCE_MIN && r.length <= REFERENCE_MAX;
}

/** Body for "Record on bill", or null when it cannot be sent yet. */
export function recordBody(reason: string): { reason: string } | null {
  return resolutionReasonValid(reason) ? { reason: reason.trim() } : null;
}

export interface RefundedForm {
  reason: string;
  /** "I refunded it in the provider dashboard." */
  checked: boolean;
  reference: string;
}

/** Body for "Mark refunded", or null when it cannot be sent yet. */
export function refundedBody(
  form: RefundedForm,
): { reason: string; providerRefundChecked: true; refundReference: string } | null {
  if (!form.checked || !resolutionReasonValid(form.reason) || !refundReferenceValid(form.reference)) return null;
  return {
    reason: form.reason.trim(),
    providerRefundChecked: true,
    refundReference: form.reference.trim(),
  };
}
