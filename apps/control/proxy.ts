import { NextResponse, type NextRequest } from 'next/server';
import { buildUpstreamHeaders, readProxySecret, resolveApiUpstream, stripProxyHeaders } from './api-upstream.mjs';

// Cloud mode: forward /api/control/v1 to the API with the real client address
// and the shared secret the API requires (CONTROL_PROXY_SECRET). Read at
// request time so the secret is not baked into the build. Without a secret
// (compose, self-host) the plain next.config rewrite is used, still with any
// client-sent proxy-secret / client-address headers stripped.
export function proxy(request: NextRequest) {
  const upstream = resolveApiUpstream(process.env);
  const secret = readProxySecret(process.env);
  if (!upstream || !secret) return NextResponse.next({ request: { headers: stripProxyHeaders(request.headers) } });
  const target = new URL(request.nextUrl.pathname + request.nextUrl.search, upstream);
  return NextResponse.rewrite(target, { request: { headers: buildUpstreamHeaders(request.headers, secret) } });
}

export const config = { matcher: '/api/control/v1/:path*' };
