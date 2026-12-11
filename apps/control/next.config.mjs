import { apiRewrites, resolveApiUpstream } from './api-upstream.mjs';

// Rewrite destinations are baked in at build time: set CONTROL_API_UPSTREAM
// (cloud) or CONTROL_API_ORIGIN (compose) in the build environment.
const upstream = resolveApiUpstream(process.env);

export default {
  poweredByHeader: false,
  async rewrites() {
    return apiRewrites(upstream);
  },
};
