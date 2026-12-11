import assert from 'node:assert/strict';
import test from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { BadRequestException, HttpException, UnauthorizedException } from '@nestjs/common';
import { AUTH_LIMIT_MESSAGE, authLimitExceeded } from './auth-limit.js';
import { StaffExceptionFilter } from './staff/staff.controller.js';

function respond(err: unknown) {
  const sent = { status: 0, headers: new Map<string, string>(), body: '' };
  const res = {
    set statusCode(value: number) { sent.status = value; },
    setHeader(name: string, value: string) { sent.headers.set(name.toLowerCase(), value); },
    end(chunk?: string) { sent.body = chunk ?? ''; },
  };
  const host = { switchToHttp: () => ({ getResponse: () => res }) } as unknown as ArgumentsHost;
  new StaffExceptionFilter().catch(err, host);
  return sent;
}

void test('the sign-in limiter answers 429 with its own plain-text message, so go-live checks can tell it from a proxy 429', () => {
  assert.equal(AUTH_LIMIT_MESSAGE, 'Too many attempts');
  const sent = respond(authLimitExceeded());
  assert.equal(sent.status, 429);
  assert.equal(sent.body, AUTH_LIMIT_MESSAGE);
  assert.equal(sent.headers.get('content-type'), 'text/plain; charset=utf-8');
});

void test('every other error keeps an empty body', () => {
  for (const [err, status] of [[new UnauthorizedException(), 401], [new BadRequestException('detail'), 400],
    [new HttpException('Too many portal tickets', 429), 429], [new Error('boom'), 500]] as const) {
    const sent = respond(err);
    assert.equal(sent.status, status);
    assert.equal(sent.body, '');
    assert.equal(sent.headers.size, 0);
  }
});
