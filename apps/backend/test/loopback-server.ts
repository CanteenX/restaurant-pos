// Start an e2e app's HTTP server on 127.0.0.1 before any supertest request.
//
// Supertest otherwise starts a server per request with `listen(0)` (IPv6
// wildcard) and connects to http://127.0.0.1:<port>. On macOS another local
// process may already listen on 127.0.0.1 with that port; the more specific
// socket wins and the request reaches that process, which answers an
// unrelated 404 (seen as intermittent failures). A server already listening
// on 127.0.0.1 gets a port free on that address, keeps it for the whole
// suite, and supertest reuses it. Linux refuses the overlapping bind, so CI
// was not affected. See test/supertest-loopback.e2e-spec.ts.
import type { Server } from 'http';

// Nest types getHttpServer() by the app's generic (often supertest's App);
// at runtime it is always the Node http.Server Nest created.
interface ListensOnHttp {
  getHttpServer(): unknown;
}

export async function listenOnLoopback(app: ListensOnHttp): Promise<void> {
  const server = app.getHttpServer() as Server;
  if (server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
}
