import { NextResponse, type NextRequest } from 'next/server';
import {
  buildUpstreamHeaders, createRenderFallbackWarner, isSafeProxyPath, readEdge, readProxySecret, resolveApiUpstream,
  stripProxyHeaders, upstreamTarget,
} from './api-upstream.mjs';

// Server-side only, rate-limited, fixed text (same console.warn pattern as next.config.mjs).
const warnRenderFallback = createRenderFallbackWarner((line) => console.warn(line));

// Cloud mode (CONTROL_PROXY_SECRET set): forward /api/control/v1 to the API
// with the shared secret the API requires and, when an edge is honoured
// (CONTROL_EDGE on its own platform), the client address that edge vouches for. Read at
// request time so the secret is not baked into the build. Without a secret
// (compose, self-host) the plain next.config rewrite is used, still with any
// client-sent proxy-secret / client-address headers stripped.
export function proxy(request: NextRequest) {
  // Dot-segments and encoded slashes could step outside /api/control/v1 once decoded.
  if (!isSafeProxyPath(request.nextUrl.pathname)) return new NextResponse(null, { status: 400 });
  const upstream = resolveApiUpstream(process.env);
  const secret = readProxySecret(process.env);
  if (!upstream || !secret) return NextResponse.next({ request: { headers: stripProxyHeaders(request.headers) } });
  const target = upstreamTarget(request.nextUrl, upstream);
  const edge = readEdge(process.env);
  const headers = buildUpstreamHeaders(request.headers, secret, edge);
  warnRenderFallback(edge, headers);
  return NextResponse.rewrite(target, { request: { headers } });
}

export const config = { matcher: '/api/control/v1/:path*' };
