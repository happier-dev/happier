import { chmod, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';

type FixtureAcpMode = 'current' | 'legacy' | 'malformed' | 'exit' | 'hang';
type FixtureSurfaceMode = 'supported' | 'unsupported' | 'hang';

const CURRENT_CAPABILITIES = {
    loadSession: true,
    sessionCapabilities: { list: {}, resume: {}, close: {}, delete: {}, fork: {} },
    promptCapabilities: { image: true, audio: false, embeddedContext: true },
    mcpCapabilities: { http: true, sse: true },
};

export const LEGACY_CAPABILITIES = {
    loadSession: true,
    sessionCapabilities: { list: {}, resume: {} },
    promptCapabilities: { image: true, audio: false, embeddedContext: true },
    mcpCapabilities: { http: true, sse: false },
};

function resolveSdkEntry(): string {
    const requireFromHere = createRequire(import.meta.url);
    return requireFromHere.resolve('@agentclientprotocol/sdk/unstable', { paths: [process.cwd()] });
}

/**
 * Writes a fake `kimi` executable that answers from a genuine OS process
 * boundary: a real spawn, a real NDJSON ACP initialize exchange through the
 * installed ACP SDK, and a real `migrate --help` exit code. Every invocation
 * appends its argv to the log file so tests can prove version probes never run.
 */
export async function writeKimiFixture(params: Readonly<{
    dir: string;
    name?: string;
    acpMode: FixtureAcpMode;
    surface: FixtureSurfaceMode;
    version: string;
    capabilities?: unknown;
    invocationLog: string;
    acpDelayMs?: number;
    surfaceDelayMs?: number;
    processLog?: string;
    contextLog?: string;
}>): Promise<string> {
    const filePath = join(params.dir, params.name ?? 'kimi');
    const caps = JSON.stringify(params.capabilities ?? CURRENT_CAPABILITIES);
    const source = `#!${process.execPath}
const fs = require('node:fs');
const logFile = require('node:path').resolve(__dirname, ${JSON.stringify(relative(params.dir, params.invocationLog))});
const argv = process.argv.slice(2);
const contextLog = ${JSON.stringify(params.contextLog ?? null)};
if (contextLog) fs.appendFileSync(contextLog, JSON.stringify({ command: argv[0], cwd: process.cwd(), marker: process.env.READINESS_SESSION_MARKER }) + String.fromCharCode(10));
try { fs.appendFileSync(logFile, JSON.stringify(argv) + '\\n'); } catch {}
const MODE = ${JSON.stringify(params.acpMode)};
const processLog = ${JSON.stringify(params.processLog ?? null)};
if (processLog) fs.appendFileSync(processLog, JSON.stringify({ pid: process.pid, command: argv[0] }) + String.fromCharCode(10));
const SURFACE = ${JSON.stringify(params.surface)};
async function main() {
  if (argv[0] === 'migrate') {
    if (SURFACE === 'hang') { process.stdin.resume(); await new Promise(() => {}); return; }
    await new Promise((resolve) => setTimeout(resolve, ${params.surfaceDelayMs ?? 0}));
    if (SURFACE === 'supported') { process.stdout.write('Migrate Kimi CLI state.\\n'); return; }
    process.stderr.write("Usage: kimi [OPTIONS] COMMAND [ARGS]...\\nNo such command 'migrate'.\\n");
    process.exit(2);
  }
  if (argv[0] !== 'acp') { process.stderr.write('unknown command\\n'); process.exit(2); }
  if (MODE === 'exit') process.exit(7);
  if (MODE === 'hang') { process.stdin.resume(); await new Promise(() => {}); return; }
  if (MODE === 'malformed') {
    const readline = require('node:readline');
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      let id = 1;
      try { id = JSON.parse(line).id ?? 1; } catch {}
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { malformed: true } }) + '\\n');
    });
    await new Promise((resolve) => setTimeout(resolve, 5000));
    return;
  }
  const { pathToFileURL } = require('node:url');
  const acp = await import(pathToFileURL(${JSON.stringify(resolveSdkEntry())}).href);
  const { Readable, Writable } = require('node:stream');
  const stream = acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));
  const caps = ${caps};
  const app = acp.agent({ name: 'fixture-kimi' }).onRequest('initialize', async () => ({
    protocolVersion: acp.PROTOCOL_VERSION,
    agentCapabilities: caps,
  }));
  await new Promise((resolve) => setTimeout(resolve, ${params.acpDelayMs ?? 0}));
  const connection = app.connect(stream);
  await connection.closed;
}
main().then(() => process.exit(0), () => process.exit(1));
`;
    await writeFile(filePath, source, 'utf8');
    await chmod(filePath, 0o755);
    return filePath;
}
