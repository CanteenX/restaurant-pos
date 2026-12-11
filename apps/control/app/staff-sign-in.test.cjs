/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS test that loads .tsx through a require hook */
const assert = require('node:assert/strict');
const test = require('node:test');
const { h, render } = require('../test-render.cjs');

test('otpauthUri matches the API TOTP parameters and labels the issuer and account', () => {
  const { otpauthUri } = require('../lib/otpauth.ts');
  assert.equal(otpauthUri('JBSWY3DPEHPK3PXP', 'owner@example.test'),
    'otpauth://totp/Nventra%20Control%20Center%3Aowner%40example.test?secret=JBSWY3DPEHPK3PXP'
    + '&issuer=Nventra%20Control%20Center&algorithm=SHA1&digits=6&period=30');
  assert.match(otpauthUri('ABC', ''), /^otpauth:\/\/totp\/Nventra%20Control%20Center%3AStaff\?/);
});

test('first-time setup keeps the enrollment proof field mounted but hidden behind a disclosure button', () => {
  const { FirstTimeSetup } = require('./staff-sign-in.tsx');
  const html = render(h(FirstTimeSetup));
  assert.match(html, /<button[^>]*type="button"[^>]*aria-expanded="false"[^>]*aria-controls="([^"]+)"[^>]*>.*First-time setup\?/);
  const panel = html.match(/aria-controls="([^"]+)"/)[1];
  assert.match(html, new RegExp(`<div[^>]*id="${panel}"[^>]*hidden`));
  assert.match(html, />Enrollment proof<\/label>/);
  assert.match(html, /<input[^>]*name="proof"/);
  assert.match(html, /<input[^>]*type="password"/);
  assert.match(html, /autoComplete="off"|autocomplete="off"/);
});

test('credential fields keep their names, labels and autocomplete for sign-in and invitations', () => {
  const { CredentialFields } = require('./staff-sign-in.tsx');
  const signIn = render(h(CredentialFields, { invitation: false }));
  assert.match(signIn, />Email<\/label>/);
  assert.match(signIn, /<input(?=[^>]*name="email")(?=[^>]*required)[^>]*>/);
  assert.match(signIn, />Password<\/label>/);
  assert.match(signIn, /autoComplete="current-password"|autocomplete="current-password"/);
  assert.match(signIn, /name="proof"/);
  const invited = render(h(CredentialFields, { invitation: true }));
  assert.match(invited, />Your name<\/label>/);
  assert.match(invited, /<input[^>]*name="name"[^>]*maxLength="120"|maxlength="120"/i);
  assert.match(invited, /minLength="12"|minlength="12"/i);
  assert.doesNotMatch(invited, /name="proof"|name="email"/);
});

test('authenticator enrolment shows a titled QR code and the exact key for manual entry', () => {
  const { EnrolmentKey } = require('./staff-sign-in.tsx');
  const html = render(h(EnrolmentKey, { secret: 'JBSWY3DPEHPK3PXP', account: 'owner@example.test' }));
  assert.match(html, /<code[^>]*data-testid="authenticator-key"[^>]*>JBSWY3DPEHPK3PXP<\/code>/);
  assert.match(html, /<svg[^>]*>.*<title>[^<]+<\/title>/);
  assert.doesNotMatch(html, /style=/);
});

test('verification field keeps its name, label and one-time-code autocomplete', () => {
  const { FactorFields } = require('./staff-sign-in.tsx');
  const html = render(h(FactorFields, { enrolling: false }));
  assert.match(html, />Verification code<\/label>/);
  assert.match(html, /<input[^>]*name="code"/);
  assert.match(html, /one-time-code/);
  assert.match(html, /maxLength="14"|maxlength="14"/i);
});

test('recovery codes are listed and dismissed with Done', () => {
  const { RecoveryCodeList } = require('./staff-sign-in.tsx');
  const html = render(h(RecoveryCodeList, { codes: ['AAAA-1111', 'BBBB-2222'], onDone() {} }));
  assert.match(html, /<code[^>]*>AAAA-1111<\/code>/);
  assert.match(html, /<code[^>]*>BBBB-2222<\/code>/);
  assert.match(html, /<button[^>]*>.*Done<\/button>/);
});

test('first-time setup is controlled by its parent and opens with the panel visible', () => {
  const { FirstTimeSetup } = require('./staff-sign-in.tsx');
  const html = render(h(FirstTimeSetup, { open: true, onOpenChange() {} }));
  assert.match(html, /aria-expanded="true"/);
  const panel = html.match(/aria-controls="([^"]+)"/)[1];
  assert.doesNotMatch(html, new RegExp(`<div[^>]*id="${panel}"[^>]*hidden`));
});

test('the proof field is watched for browser autofill', () => {
  const { FirstTimeSetup } = require('./staff-sign-in.tsx');
  const html = render(h(FirstTimeSetup, { open: false, onOpenChange() {} }));
  assert.match(html, /<input[^>]*name="proof"[^>]*data-autofill-watch|<input[^>]*data-autofill-watch[^>]*name="proof"/);
});
