import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import test from 'node:test';

import { createClientAddress, parseTrustedProxies } from './client-address.js';

function request(peer: string | undefined, forwarded?: string): IncomingMessage {
  return { socket: { remoteAddress: peer }, headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded } } as unknown as IncomingMessage;
}
const proxied = createClientAddress({ CONTROL_TRUSTED_PROXIES: '172.16.0.0/12,127.0.0.1' });

void test('ignores X-Forwarded-For when no proxy is configured', () => {
  const direct = createClientAddress({});
  assert.equal(direct(request('172.18.0.5', '203.0.113.9')), '172.18.0.5');
});

void test('ignores X-Forwarded-For from an untrusted peer', () => {
  assert.equal(proxied(request('198.51.100.7', '203.0.113.9')), '198.51.100.7');
});

void test('uses the forwarded client when the peer is a trusted proxy', () => {
  assert.equal(proxied(request('172.18.0.5', '203.0.113.9')), '203.0.113.9');
  assert.equal(proxied(request('::ffff:172.18.0.5', '203.0.113.9')), '203.0.113.9');
});

void test('takes the right-most untrusted hop so spoofed left entries lose', () => {
  assert.equal(proxied(request('172.18.0.5', '1.2.3.4, 203.0.113.9, 172.18.0.4')), '203.0.113.9');
});

void test('falls back to the peer when the header is absent or has no usable hop', () => {
  assert.equal(proxied(request('172.18.0.5')), '172.18.0.5');
  assert.equal(proxied(request('172.18.0.5', 'garbage, , ')), '172.18.0.5');
  assert.equal(proxied(request(undefined)), 'unknown');
});

void test('rejects malformed trusted proxy entries', () => {
  for (const bad of ['nope', '10.0.0.0/33', '10.0.0.0/x', '10.0.0.0/8/8', '::1/129']) {
    assert.throws(() => parseTrustedProxies(bad), /CONTROL_TRUSTED_PROXIES/);
  }
});
