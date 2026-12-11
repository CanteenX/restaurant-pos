// Process supervisor for the combined Render image (deploy/control/render.Dockerfile):
// control-api on 127.0.0.1:4002 (never reachable from outside the container)
// and the Next.js web on Render's $PORT. Plain Node, no dependencies.
//
// - Starts the children in order; each waits for the previous one's ready check.
// - Forwards SIGTERM/SIGINT to every child and exits 0 once they are gone.
// - Any child exiting on its own (whatever its code) stops the rest and exits 1,
//   so Render restarts the service.
// - Logs only child names, exit codes and signals: never environment values.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const API_HOST = '127.0.0.1';
const API_PORT = '4002';
const API_UPSTREAM = `http://${API_HOST}:${API_PORT}`;
const API_HEALTH = `${API_UPSTREAM}/api/control/v1/health`;
const READY_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 10_000;
const READY_POLL_MS = 250;
const HEALTH_PROBE_TIMEOUT_MS = 2_000;
// The web never sees database URLs or auth keys: only what Node, Next.js and
// apps/control (api-upstream.mjs, proxy.ts, next.config.mjs) read.
const WEB_ENV_ALLOWLIST = ['PATH', 'HOME', 'HOSTNAME', 'TZ', 'NODE_ENV', 'PORT', 'NEXT_TELEMETRY_DISABLED',
  'RENDER', 'CONTROL_EDGE', 'CONTROL_PROXY_SECRET'];

/**
 * @typedef {{ name: string, command: string, args: string[], cwd: string,
 *   env: Record<string, string | undefined>, ready?: () => Promise<boolean> }} Child
 * @param {{ children: Child[], log?: (line: string) => void, exit?: (code: number) => void,
 *   readyTimeoutMs?: number, stopTimeoutMs?: number, readyPollMs?: number }} options
 */
export function supervise({
  children, log = (line) => process.stderr.write(line + '\n'), exit = (code) => process.exit(code),
  readyTimeoutMs = READY_TIMEOUT_MS, stopTimeoutMs = STOP_TIMEOUT_MS, readyPollMs = READY_POLL_MS,
}) {
  const running = new Map();
  let stopping = false;
  let exitCode = 0;
  let killTimer;

  const finishIfDone = () => {
    if (stopping && running.size === 0) {
      clearTimeout(killTimer);
      exit(exitCode);
    }
  };

  const stopAll = (code, signal = 'SIGTERM') => {
    if (stopping) return;
    stopping = true;
    exitCode = code;
    for (const proc of running.values()) proc.kill(signal);
    killTimer = setTimeout(() => {
      for (const proc of running.values()) proc.kill('SIGKILL');
    }, stopTimeoutMs);
    killTimer.unref?.();
    finishIfDone();
  };

  const start = (child) => {
    const proc = spawn(child.command, child.args, { cwd: child.cwd, env: child.env, stdio: 'inherit' });
    running.set(child.name, proc);
    proc.on('error', () => {
      // A spawn failure may never emit 'exit', so it is handled here too.
      if (running.get(child.name) !== proc) return;
      running.delete(child.name);
      log(`supervisor: ${child.name} failed to start; stopping`);
      if (!stopping) stopAll(1);
      else finishIfDone();
    });
    proc.on('exit', (code, signal) => {
      if (running.get(child.name) !== proc) return;
      running.delete(child.name);
      if (!stopping) {
        log(`supervisor: ${child.name} exited (code ${code ?? 'none'}, signal ${signal ?? 'none'}); stopping`);
        stopAll(1);
        return;
      }
      finishIfDone();
    });
  };

  const waitReady = async (child) => {
    if (!child.ready) return true;
    const deadline = Date.now() + readyTimeoutMs;
    while (!stopping && Date.now() < deadline) {
      if (await child.ready().catch(() => false)) return true;
      await new Promise((resolve) => setTimeout(resolve, readyPollMs));
    }
    return false;
  };

  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
      log(`supervisor: ${signal} received; stopping`);
      stopAll(0, signal);
    });
  }

  void (async () => {
    for (const child of children) {
      if (stopping) return;
      start(child);
      if (!(await waitReady(child))) {
        if (!stopping) {
          log(`supervisor: ${child.name} not ready in time; stopping`);
          stopAll(1);
        }
        return;
      }
    }
  })();
}

async function apiHealthy() {
  try {
    const res = await fetch(API_HEALTH, { signal: AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * The two children of the combined Render service. The API gets Render's env
 * plus the fixed loopback wiring (which overrides anything set); the web gets
 * only WEB_ENV_ALLOWLIST plus the upstream, never database URLs or auth keys.
 *
 * @param {Record<string, string | undefined>} env
 * @param {string} root monorepo root inside the image
 * @returns {Child[]}
 */
export function renderPlan(env, root) {
  const port = env.PORT;
  if (!port || !/^[0-9]{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error('Invalid PORT');
  }
  const webEnv = Object.fromEntries(WEB_ENV_ALLOWLIST.filter((key) => env[key] !== undefined).map((key) => [key, env[key]]));
  return [
    {
      name: 'api',
      command: process.execPath,
      args: ['dist/main.js'],
      cwd: join(root, 'apps/control-api'),
      env: { ...env, CONTROL_API_UPSTREAM: API_UPSTREAM, CONTROL_API_HOST: API_HOST, CONTROL_API_PORT: API_PORT },
      ready: apiHealthy,
    },
    {
      name: 'web',
      command: process.execPath,
      args: ['node_modules/next/dist/bin/next', 'start', '-H', '0.0.0.0', '-p', port],
      cwd: join(root, 'apps/control'),
      env: { ...webEnv, CONTROL_API_UPSTREAM: API_UPSTREAM },
    },
  ];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    supervise({ children: renderPlan(process.env, process.env.CONTROL_REPO_ROOT || '/repo') });
  } catch (error) {
    process.stderr.write(`supervisor: ${error instanceof Error ? error.message : 'invalid configuration'}\n`);
    process.exit(1);
  }
}
