// Browser-side twin of otpauthUrl() in packages/types/src/node/totp.ts (that
// module imports node:crypto). Same RFC 6238 parameters the API verifies:
// HMAC-SHA1, 6 digits, 30-second step. Used only to draw the enrolment QR code.
const ISSUER = 'Nventra Control Center';

export function otpauthUri(secret: string, account: string) {
  const label = encodeURIComponent(`${ISSUER}:${account || 'Staff'}`);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}`
    + `&issuer=${encodeURIComponent(ISSUER)}&algorithm=SHA1&digits=6&period=30`;
}
