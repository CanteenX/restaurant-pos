import assert from "node:assert/strict";
import { test } from "node:test";
import {
  RESOLUTION_PERMISSION,
  recordBody,
  refundedBody,
  refundReferenceValid,
  resolutionReasonValid,
} from "./gateway-resolution.ts";

test("the actions are gated by the explicit-grant release permission", () => {
  assert.equal(RESOLUTION_PERMISSION, "payments.gateway.release");
});

test("a reason must be 5 to 300 characters after trimming", () => {
  assert.equal(resolutionReasonValid("    "), false);
  assert.equal(resolutionReasonValid(" abcd "), false);
  assert.equal(resolutionReasonValid("abcde"), true);
  assert.equal(resolutionReasonValid("x".repeat(300)), true);
  assert.equal(resolutionReasonValid("x".repeat(301)), false);
});

test("the refund reference must be 3 to 100 characters after trimming", () => {
  assert.equal(refundReferenceValid(" ab "), false);
  assert.equal(refundReferenceValid("abc"), true);
  assert.equal(refundReferenceValid("r".repeat(100)), true);
  assert.equal(refundReferenceValid("r".repeat(101)), false);
});

test("record sends only the trimmed reason (the amount comes from the provider)", () => {
  assert.deepEqual(recordBody("  Captured, put on bill  "), { reason: "Captured, put on bill" });
  assert.equal(recordBody("abc"), null);
});

test("refunded needs the provider confirmation, a valid reason and the refund reference", () => {
  assert.equal(refundedBody({ reason: "Refunded in dashboard", checked: false, reference: "rfnd_1" }), null);
  assert.equal(refundedBody({ reason: "abc", checked: true, reference: "rfnd_1" }), null);
  // The provider's refund reference is required: 3 to 100 characters after trimming.
  assert.equal(refundedBody({ reason: "Refunded in dashboard", checked: true, reference: "  " }), null);
  assert.equal(refundedBody({ reason: "Refunded in dashboard", checked: true, reference: " ab " }), null);
  assert.deepEqual(refundedBody({ reason: "Refunded in dashboard", checked: true, reference: " rfnd_1 " }), {
    reason: "Refunded in dashboard",
    providerRefundChecked: true,
    refundReference: "rfnd_1",
  });
  assert.equal(refundedBody({ reason: "Refunded in dashboard", checked: true, reference: "r".repeat(101) }), null);
});
