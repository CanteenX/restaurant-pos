const upstream = process.env.CONTROL_API_ORIGIN;
if (upstream) {
  if (!URL.canParse(upstream)) throw new Error('Invalid Control API origin');
  const url = new URL(upstream);
  // Plain http only to loopback or to the compose service name `control-api`
  // (a private, unpublished compose network). Anything else must be https.
  const plainHttpHosts = ['127.0.0.1', 'localhost', '[::1]', 'control-api'];
  const plainHttpOk = plainHttpHosts.includes(url.hostname);
  if (url.origin !== upstream || !(url.protocol === 'https:' || (url.protocol === 'http:' && plainHttpOk))) {
    throw new Error('Invalid Control API origin');
  }
}

export default {
  poweredByHeader: false,
  async rewrites() {
    return upstream ? [{ source: '/api/control/v1/:path*', destination: upstream + '/api/control/v1/:path*' }] : [];
  },
};