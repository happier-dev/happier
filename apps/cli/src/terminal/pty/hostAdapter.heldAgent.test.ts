import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it, vi } from 'vitest';
import type { TerminalHostHandle } from '@happier-dev/agents';

import { bindHostedSessionId, runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import {
  currentSessionHolderScope,
  handOverSessionHolderClients,
  pauseSessionHolderDelivery,
  probeAdoptableSessionHolder,
  readSessionAgentTreeScopes,
  resolveAgentSessionHolderExecutablePath,
  SESSION_HOLDER_ADOPT_ENV_KEY,
  type SessionHeldAgentV1,
} from '@/subprocess/supervision/sessionHolder';
import type { TerminalHostAdapter } from '@/integrations/terminal/host/_types';
import { createPtyTerminalHostAdapter } from './hostAdapter';
import { getAgentTerminalSessionManager } from './agentTerminals';
import { readDaemonTerminalPtyConfig } from './config';
import { createTerminalPtySessionManager, type TerminalPtySessionManager } from './sessions';

const daemon = vi.hoisted(() => ({
  notifySessionHolder: vi.fn<typeof import('@/daemon/controlClient').notifyDaemonSessionHolder>().mockResolvedValue(true),
}));
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  notifyDaemonSessionHolder: daemon.notifySessionHolder,
}));

function reportedPrimary(): SessionHeldAgentV1 | undefined {
  const report = daemon.notifySessionHolder.mock.lastCall?.[0];
  return report?.sessionId === 'held-pty-session' ? report.heldAgentsV1[0] : undefined;
}

/**
 * A terminal-mode Agent on the PTY host is the Session holder's held primary Agent: a runner that
 * stops mid-output leaves it running, the daemon's spare check finds it adoptable, and the next
 * runner adopts it through the same host adapter launch, restoring the full screen by a resize nudge.
 * The Agent is a TUI fixture that repaints its whole frame on a size change.
 */
const TUI_SOURCE = String.raw`
const out = s => process.stdout.write(s);
let count = 0;
const frame = () => '\x1b[2J\x1b[HTUI ' + process.stdout.columns + 'x' + process.stdout.rows
  + '\x1b[2;1Hcount=' + count + '\x1b[3;1H[u:' + count + ']\x1b[' + process.stdout.rows + ';1H> ';
process.stdout.on('resize', () => out(frame()));
out(frame());
const timer = setInterval(() => {
  count += 1;
  out('\x1b[2;1H\x1b[2Kcount=' + count + '\x1b[3;1H\x1b[2K[u:' + count + ']\x1b[' + process.stdout.rows + ';3H');
  if (count === 200) clearInterval(timer);
}, 15);
// Raw input, as a TUI reads its console: Windows reports console size changes only to raw readers.
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on('data', () => {});
`;

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function screenText(adapter: TerminalHostAdapter, handle: TerminalHostHandle): Promise<string> {
  return (await adapter.captureInputState!(handle)).currentInput;
}

/** The screen rows with trailing blanks dropped, as the TUI drew them. */
const rows = (text: string) => text.split('\n').map(row => row.trimEnd());

const holderAvailable = (() => { try { return Boolean(resolveAgentSessionHolderExecutablePath()); } catch { return false; } })();

describe.skipIf(!holderAvailable)('PTY terminal host: held terminal Agent', () => {
  it.skipIf(process.platform === 'win32')('lets a renewing Claude process save before the owner disposes its terminal', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-held-pty-renewal-'));
    const ready = join(directory, 'ready');
    const saved = join(directory, 'saved');
    const script = [
      'const fs = require("node:fs");',
      'const [ready, saved] = process.argv.slice(1);',
      'process.on("SIGTERM", () => setTimeout(() => { fs.writeFileSync(saved, "invented-sign-in"); process.exit(0); }, 1000));',
      'fs.writeFileSync(ready, "ready");',
      'setInterval(() => {}, 1000);',
    ].join('\n');
    try {
      await runAddedHostedSession({ environment: { ...process.env }, workingDirectory: directory, end: () => {} }, async () => {
        bindHostedSessionId('held-pty-renewal');
        const adapter = createPtyTerminalHostAdapter({ sessionTarget: null,
          terminals: createTerminalPtySessionManager({ config: readDaemonTerminalPtyConfig(process.env).sessionManager }) });
        const launch = { sessionName: 'held-pty-renewal', workingDirectory: directory,
          spawnArgv: [process.execPath, '-e', script, ready, saved], spawnEnv: {}, isolatedEnv: false, gracefulRootExitGraceMs: 3_000 };
        const handle = await adapter.createOrAttachHost(launch);
        try {
          await expect.poll(() => readFile(ready, 'utf8')).toBe('ready');
        } finally {
          await adapter.dispose(handle);
        }
        await expect(readFile(saved, 'utf8')).resolves.toBe('invented-sign-in');
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 10_000);

  let directory = '';
  let agentPid: number | undefined;
  afterAll(async () => {
    if (agentPid !== undefined && alive(agentPid)) process.kill(agentPid, 'SIGKILL');
    // Windows locks a directory that is an exiting holder's working directory for a moment.
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  it('survives its runner and is adopted with the full screen restored', async () => {
    directory = await mkdtemp(join(tmpdir(), 'happier-held-pty-'));
    const tui = join(directory, 'tui.cjs');
    await writeFile(tui, TUI_SOURCE);
    const launch = { sessionName: 'held-pty', workingDirectory: directory, spawnArgv: [process.execPath, tui], spawnEnv: {}, isolatedEnv: false };
    // Each runner process has its own Agent terminal owner; runner 1 uses this process's.
    const runner = (environment: NodeJS.ProcessEnv, terminals?: TerminalPtySessionManager) => runAddedHostedSession({ environment, workingDirectory: directory, end: () => {} },
      async () => {
        bindHostedSessionId('held-pty-session');
        const adapter = createPtyTerminalHostAdapter({ inputStabilityDelayMs: 0, sessionTarget: null, ...(terminals ? { terminals } : {}) });
        return { adapter, handle: await adapter.createOrAttachHost(launch), scope: currentSessionHolderScope() };
      });

    // Runner 1 starts the Agent in a holder terminal.
    const first = await runner({ ...process.env });
    await expect.poll(() => screenText(first.adapter, first.handle)).toMatch(/count=(1\d|[2-9]\d)/);
    await expect.poll(reportedPrimary).toBeDefined();
    const held = reportedPrimary()!;
    agentPid = held.agentPid;
    expect(readSessionAgentTreeScopes([], held.agentPid)).toEqual(new Set([first.scope]));
    expect(readSessionAgentTreeScopes([{ pid: held.holderPid }], undefined)).toEqual(new Set([first.scope]));

    // The process's one PTY owner holds the Agent terminal: viewers read its bytes and resize it,
    // and the host's screen follows the new size.
    const terminals = getAgentTerminalSessionManager();
    const terminal = terminals.list().find(entry => entry.terminalKey === 'held-pty' && !entry.ended);
    expect(terminal).toBeDefined();
    const bytes = terminals.readBytes({ terminalId: terminal!.terminalId, byteOffset: 0, maxBytes: 1 << 20, maxChunks: 10_000 });
    expect(bytes.ok && bytes.mode === 'bytes' && Buffer.concat(bytes.chunks.map(chunk => chunk.bytes)).toString()).toContain('TUI 120x40');
    expect(terminals.resize({ terminalId: terminal!.terminalId, cols: 100, rows: 30 })).toEqual({ ok: true });
    await expect.poll(async () => rows(await screenText(first.adapter, first.handle))[0]).toBe('TUI 100x30');
    expect(terminals.resize({ terminalId: terminal!.terminalId, cols: 120, rows: 40 })).toEqual({ ok: true });
    await expect.poll(async () => rows(await screenText(first.adapter, first.handle))[0]).toBe('TUI 120x40');

    // An idle Agent (like a TUI waiting at its prompt) only redraws on the adopter's nudge.
    await expect.poll(async () => rows(await screenText(first.adapter, first.handle))[1], { timeout: 10_000 }).toBe('count=200');

    // Runner 1 stops without acknowledging what is in flight (its connection just ends).
    pauseSessionHolderDelivery();
    await handOverSessionHolderClients();
    expect(alive(held.agentPid)).toBe(true);
    expect(readSessionAgentTreeScopes([{ pid: held.holderPid }], held.agentPid).size).toBe(0);
    // The daemon's spare check: the recorded holder still holds an adoptable primary Agent.
    await expect(probeAdoptableSessionHolder(held)).resolves.toBe(true);

    // Runner 2 receives the daemon's hand-off and launches the same terminal: it adopts the Agent.
    daemon.notifySessionHolder.mockClear();
    const second = await runner({ ...process.env, [SESSION_HOLDER_ADOPT_ENV_KEY]: JSON.stringify(
      { socketPath: held.socketPath, holderPid: held.holderPid, agentPid: held.agentPid }) },
    createTerminalPtySessionManager({ config: readDaemonTerminalPtyConfig(process.env).sessionManager }));
    await expect.poll(reportedPrimary).toEqual(held);
    expect(readSessionAgentTreeScopes([{ pid: held.holderPid }], held.agentPid)).toEqual(new Set([second.scope]));
    // The nudge made the TUI repaint, and its size is back: the screen is whole again.
    await expect.poll(async () => rows(await screenText(second.adapter, second.handle)), { timeout: 10_000 })
      .toEqual(['TUI 120x40', 'count=200', '[u:200]', ...Array<string>(36).fill(''), '>']);

    await second.adapter.dispose(second.handle);
    await expect.poll(() => alive(held.agentPid)).toBe(false);
    await expect.poll(() => readSessionAgentTreeScopes([{ pid: held.holderPid }], held.agentPid).size).toBe(0);
  }, 60_000);
});
