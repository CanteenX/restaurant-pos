import { createControlApi } from './bootstrap.js';

async function main() {
  const { app, port, host } = await createControlApi(process.env);
  app.enableShutdownHooks();
  await app.listen(port, host);
}

void main().catch(() => {
  process.stderr.write(
    'Control API failed to start. Check CONTROL_API_PORT, CONTROL_API_HOST, CONTROL_PROXY_SECRET, staff configuration and listener availability.\n',
  );
  process.exitCode = 1;
});
