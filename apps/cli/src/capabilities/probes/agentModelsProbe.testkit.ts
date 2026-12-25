import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { writeExecutableShim } from '@/testkit/fs/executableShim';

export async function createProbeTempDir(prefix: string): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = resolve(join(tmpdir(), `${prefix}-${randomUUID()}`));
  await mkdir(dir, { recursive: true });
  return {
    dir,
    cleanup: async () => {
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export function resolveAcpSdkEntryFromCwd(cwd: string): string {
  const requireFromHere = createRequire(import.meta.url);
  return requireFromHere.resolve('@agentclientprotocol/sdk/unstable', { paths: [cwd] });
}

export async function writeExecutableScript(filePath: string, source: string): Promise<void> {
  await writeFile(filePath, source, 'utf8');
  await chmod(filePath, 0o755);
}

export async function writeFakeAcpAgentScript(params: {
  dir: string;
  sdkEntry: string;
  sessionPayloadSource: string;
}): Promise<string> {
  const agentPath = resolve(join(params.dir, 'fake-agent.mjs'));
  const source = `import { Readable, Writable } from "node:stream";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

const sdkPath = ${JSON.stringify(params.sdkEntry)};
const acp = await import(pathToFileURL(sdkPath).href);

const app = acp.agent({ name: "happier-test-agent" })
  .onRequest("initialize", async () => ({
    protocolVersion: acp.PROTOCOL_VERSION,
    agentCapabilities: { loadSession: false },
  }))
  .onRequest("session/new", async () => (${params.sessionPayloadSource}))
  .onRequest("authenticate", async () => ({}))
  .onRequest("session/prompt", async () => ({ stopReason: "end_turn" }))
  .onNotification("session/cancel", async () => {});

const stream = acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));
const connection = app.connect(stream);
await connection.closed;
`;

  await writeExecutableScript(agentPath, source);
  return agentPath;
}

export async function writeProbeCommand(dir: string, name: string, source: string): Promise<void> {
  const scriptPath = join(dir, `${name}.cjs`);
  await writeFile(scriptPath, source);
  await writeExecutableShim({
    dir,
    fileName: process.platform === 'win32' ? `${name}.cmd` : name,
    contents: process.platform === 'win32'
      ? `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\nexit /b %errorlevel%\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`,
  });
}

export function probeCommandEnvironment(dir: string): NodeJS.ProcessEnv {
  return { PATH: dir, ...(process.platform === 'win32' ? {
    SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: '.CMD',
  } : {}) };
}

/** The native tool boundary speaks the V2 managed-server protocol. */
export async function writeFakeOpenCodeModelServer(params: {
  dir: string;
  name?: 'opencode' | 'opencode2';
  expectedVersionEnvironment?: NodeJS.ProcessEnv;
  absentVersionEnvironment?: readonly string[];
}) {
  const name = params.name ?? 'opencode';
  const counterPath = join(params.dir, 'model-requests.txt');
  await writeProbeCommand(params.dir, name, String.raw`
const { createServer } = require('node:http');
const { appendFileSync } = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') {
  const required = ${JSON.stringify(params.expectedVersionEnvironment ?? {})};
  const removed = ${JSON.stringify(params.absentVersionEnvironment ?? [])};
  if (Object.entries(required).some(([key, value]) => process.env[key] !== value) ||
      removed.some(key => process.env[key] !== undefined)) process.exit(41);
  process.stdout.write('2.0.20\n');
} else if (args[0] === 'serve') {
  const value = key => args[args.indexOf(key) + 1];
  createServer((request, response) => {
    const path = new URL(request.url, 'http://fixture.invalid').pathname;
    let body;
    if (path === ${JSON.stringify(name === 'opencode' ? '/api/info' : '/api/health')}) {
      body = ${JSON.stringify(name)} === 'opencode'
        ? { version: '2.0.20', pid: process.pid, urls: [], paths: { tmp: require('node:os').tmpdir() } }
        : { healthy: true };
    } else if (path === '/api/provider') {
      body = { data: [{ id: 'openai' }] };
    } else if (path === '/api/model') {
      appendFileSync(${JSON.stringify(counterPath)}, 'model\n');
      body = { data: [
        { providerID: 'openai', id: 'gpt-4.1', name: 'GPT-4.1', capabilities: { reasoning: true }, variants: { medium: { reasoningEffort: 'medium' } } },
        { providerID: 'openai', id: 'gpt-4.1-mini', name: 'GPT-4.1 Mini' },
      ] };
    } else {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  }).listen(Number(value('--port')), value('--hostname'));
} else {
  process.exitCode = 42;
}
`);
  return { counterPath };
}
