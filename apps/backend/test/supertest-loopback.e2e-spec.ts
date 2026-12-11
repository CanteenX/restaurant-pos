// Supertest starts an ephemeral server per request and always connects to
// 127.0.0.1. If that server listens on the IPv6 wildcard, macOS lets another
// local process hold 127.0.0.1 on the same port, and the request reaches that
// process instead (seen as random 404s from unrelated local servers).
// listenOnLoopback starts the server on 127.0.0.1 first, so no other process
// can claim our port on that address. No database needed.
import { createServer, type Server } from 'http';
import request from 'supertest';
import { listenOnLoopback } from './loopback-server';

/** Tries to bind a second, foreign listener on our port's loopback address. */
function foreignBind(port: number): Promise<string> {
  return new Promise((resolve) => {
    const foreign: Server = createServer();
    foreign.once('error', (e: NodeJS.ErrnoException) =>
      resolve(e.code ?? 'error'),
    );
    foreign.listen(port, '127.0.0.1', () =>
      foreign.close(() => resolve('bound')),
    );
  });
}

describe('supertest loopback binding (e2e infrastructure)', () => {
  it('serves each request from a server no other process can shadow on 127.0.0.1', async () => {
    const app = createServer((req, res) => {
      const { port } = app.address() as { port: number };
      void foreignBind(port).then((result) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ result }));
      });
    });
    await listenOnLoopback({ getHttpServer: () => app });
    try {
      const res = await request(app).get('/').expect(200);
      expect(res.body).toEqual({ result: 'EADDRINUSE' });
    } finally {
      await new Promise((resolve) => app.close(resolve));
    }
  });
});
