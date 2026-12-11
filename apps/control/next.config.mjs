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
  console.warn('No client-address edge is honoured (CONTROL_EDGE unset, unknown or not on its platform): '
    + 'every sign-in shares ONE rate-limit quota, so anyone can lock everyone out. Emergency fallback only.');
}

export default {
  poweredByHeader: false,
  async rewrites() {
    return apiRewrites(upstream);
  },
};
