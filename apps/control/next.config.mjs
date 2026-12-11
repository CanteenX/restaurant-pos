import { apiRewrites, readEdge, readProxySecret, resolveApiUpstream } from './api-upstream.mjs';

// Rewrite destinations are baked in at build time: set CONTROL_API_UPSTREAM
// (cloud) or CONTROL_API_ORIGIN (compose) in the build environment.
const upstream = resolveApiUpstream(process.env);
// Fail the build / `next start` on a weak CONTROL_PROXY_SECRET instead of on
// every proxied request. Only validated here; proxy.ts reads it per request,
// so it is never baked into the build or sent to the browser.
readProxySecret(process.env);
if (process.env.CONTROL_PROXY_SECRET && !readEdge(process.env)) {
  // Values are never printed.
  console.warn('CONTROL_PROXY_SECRET is set but CONTROL_EDGE is not "vercel" or "render": the secret is not sent.');
}

export default {
  poweredByHeader: false,
  async rewrites() {
    return apiRewrites(upstream);
  },
};
