import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fakeClaudeFixturePath } from './fakeClaude';
import { repoRootDir } from './paths';

type Guest = { id: string; managedId: string; home: string; bin: string; state: 'running' | 'paused'; endAt: number };
export type SandboxCommand = Readonly<{ command: string; args: readonly string[]; exitCode: number; stderr: string }>;

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function frame(value: unknown, flags = 0) {
  const json = Buffer.from(JSON.stringify(value));
  const head = Buffer.alloc(5);
  head[0] = flags;
  head.writeUInt32BE(json.length, 1);
  return Buffer.concat([head, json]);
}

/**
 * Answers the sandbox provider's HTTP API and runs each sandbox as its own home folder here.
 * The `happier` command inside is the real CLI and daemon; only the Agent's program is a stand-in.
 * Load `sandboxProvider.preload.mjs` in the Home process with `env`.
 */
export async function startSandboxProviderStandIn(scratch: string) {
  const root = repoRootDir();
  const guests = new Map<string, Guest>();
  const created: string[] = [];
  const commands: SandboxCommand[] = [];

  async function createGuest(input: { timeout?: number; metadata: Record<string, string> }) {
    const managedId = input.metadata['happier-managed-id']!;
    const id = `guest-${managedId}`;
    const home = join(scratch, id);
    const bin = join(home, 'bin');
    await mkdir(bin, { recursive: true, mode: 0o700 });
    await writeFile(join(bin, 'happier'), `#!/bin/sh\ncd "${root}/apps/cli"\nexec "${process.execPath}" --conditions=happier-source --import "${root}/packages/cli-common/registerSourceRuntime.mjs" src/index.ts "$@"\n`, { mode: 0o755 });
    const guest: Guest = { id, managedId, home, bin, state: 'running', endAt: Date.now() + (input.timeout ?? 300) * 1_000 };
    guests.set(id, guest);
    created.push(id);
    return guest;
  }

  function run(guest: Guest, requested: string, requestedArgs: readonly string[], envs: Record<string, string> = {}) {
    const happier = join(guest.bin, 'happier');
    const command = requested === 'happier' || requested.endsWith('/bin/happier') ? happier : requested;
    const args = requestedArgs.map(arg => arg.replaceAll('/opt/happier/bin/happier', happier));
    // A sandbox starts with its own environment, never the Home's.
    const env = { HOME: guest.home, HAPPIER_HOME_DIR: join(guest.home, '.happier'), LANG: 'C.UTF-8',
      PATH: `${guest.bin}:${process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin'}`,
      TSX_TSCONFIG_PATH: join(root, 'apps/cli/tsconfig.json'),
      HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(), HAPPIER_NO_BROWSER_OPEN: '1', ...envs } as NodeJS.ProcessEnv;
    return new Promise<{ exitCode: number; stdout: Buffer; stderr: Buffer }>((resolve, reject) => {
      execFile(command, args, { cwd: guest.home, env, encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error && typeof error.code !== 'number') return reject(error);
        const exitCode = typeof error?.code === 'number' ? error.code : 0;
        commands.push({ command: requested, args, exitCode, stderr: stderr.toString('utf8') });
        resolve({ exitCode, stdout, stderr });
      });
    });
  }

  const describe = (guest: Guest) => ({ sandboxID: guest.id, envdAccessToken: 'sandbox-guest-token', state: guest.state,
    endAt: new Date(guest.endAt).toISOString(), metadata: { 'happier-managed-id': guest.managedId }, cpuCount: 1, memoryMB: 1024 });
  /** Pausing keeps a sandbox's memory: every program in it stands still and goes on later. Deleting ends them. */
  async function signal(guest: Guest, name: 'SIGSTOP' | 'SIGCONT' | 'SIGKILL') {
    for (const pid of (await readdir('/proc')).filter(entry => /^\d+$/.test(entry))) {
      const environment = await readFile(`/proc/${pid}/environ`, 'utf8').catch(() => '');
      if (!environment.split('\0').includes(`HOME=${guest.home}`)) continue;
      try { process.kill(Number(pid), name); } catch { /* It ended by itself. */ }
    }
  }

  async function answer(host: string, url: URL, method: string, body: Buffer): Promise<{ status: number; type?: string; body?: Buffer }> {
    const json = (value: unknown, status = 200) => ({ status, type: 'application/json', body: Buffer.from(JSON.stringify(value)) });
    if (host === 'api.e2b.app') {
      if (url.pathname === '/v2/sandboxes') {
        return method === 'POST' ? json(describe(await createGuest(JSON.parse(body.toString('utf8')))), 201)
          : json([...guests.values()].map(describe));
      }
      const [, id = '', change] = url.pathname.match(/^(?:\/v2)?\/sandboxes\/([^/]+)(?:\/(pause|connect|timeout))?$/) ?? [];
      const guest = guests.get(id);
      if (!guest) return json({ error: 'not_found' }, 404);
      if (method === 'DELETE') {
        await signal(guest, 'SIGKILL');
        guests.delete(id);
        return { status: 204 };
      }
      if (change === 'timeout') {
        guest.endAt = Date.now() + JSON.parse(body.toString('utf8')).timeout * 1_000;
        return { status: 204 };
      }
      if (change === 'pause') {
        await signal(guest, 'SIGSTOP');
        guest.state = 'paused';
        return { status: 204 };
      }
      if (change === 'connect') {
        await signal(guest, 'SIGCONT');
        guest.state = 'running';
      }
      return json(describe(guest));
    }
    const guest = [...guests.values()].find(candidate => host === `49983-${candidate.id}.e2b.app`);
    if (!guest) return json({ error: 'not_found' }, 404);
    if (url.pathname === '/files' && method === 'POST') {
      await writeFile(url.searchParams.get('path')!, body);
      return { status: 204 };
    }
    if (url.pathname !== '/process.Process/Start') return json({ error: 'not_found' }, 404);
    const { process: started } = JSON.parse(body.subarray(5).toString('utf8')) as {
      process: { cmd: string; args?: string[]; envs?: Record<string, string> } };
    const result = await run(guest, started.cmd, started.args ?? [], started.envs);
    return { status: 200, type: 'application/connect+json', body: Buffer.concat([
      frame({ event: { start: { pid: 1 } } }),
      frame({ event: { data: { stdout: result.stdout.toString('base64'), stderr: result.stderr.toString('base64') } } }),
      frame({ event: { end: { exited: true, exitCode: result.exitCode } } }),
      frame({}, 2),
    ]) };
  }

  const server = createServer((request, response) => void (async () => {
    const reply = await answer(String(request.headers['x-sandbox-provider-host']), new URL(request.url ?? '/', 'http://stand-in'),
      request.method ?? 'GET', await readBody(request));
    response.writeHead(reply.status, reply.type ? { 'content-type': reply.type } : {}).end(reply.body);
  })().catch(error => { response.destroy(error); }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Sandbox provider stand-in has no port');

  return {
    env: { HAPPIER_E2E_SANDBOX_PROVIDER_ORIGIN: `http://127.0.0.1:${address.port}`,
      NODE_OPTIONS: `--import=${new URL('./sandboxProvider.preload.mjs', import.meta.url).href}` },
    /** Every sandbox ever created, in order. */
    created: created as readonly string[],
    commands: commands as readonly SandboxCommand[],
    states: () => [...guests.values()].map(guest => guest.state),
    homes: () => [...guests.values()].map(guest => join(guest.home, '.happier')),
    async dispose() {
      await Promise.all([...guests.values()].map(guest => signal(guest, 'SIGKILL')));
      // The CLI keeps some of its own files read-only.
      await promisify(execFile)('chmod', ['-R', 'u+w', scratch]);
      server.closeAllConnections();
      await new Promise<void>(resolve => { server.close(() => resolve()); });
    },
  };
}
