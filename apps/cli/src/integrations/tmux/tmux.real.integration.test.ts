/**
 * Opt-in tmux integration tests.
 *
 * These tests start isolated tmux servers (via `-S` or `TMUX_TMPDIR`) and must
 * never interact with a user's existing tmux sessions.
 *
 * Enable with: `HAPPIER_CLI_TMUX_INTEGRATION=1`
 */

import { describe, it, expect, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { SESSION_MCP_CONTEXT_FILE_ENV } from '@/mcp/runtime/sessionMcpLocalContext';
import { TmuxUtilities } from './TmuxUtilities.js';
import { createTerminalAttachPlan } from '@/terminal/attachment/terminalAttachPlan';
import { createTmuxSingleWindowAttachPlan } from '@/terminal/attachment/tmuxSingleWindowAttachPlan';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createEndOwnerRemainder } from '@/daemon/processes/endOwnerRemainder';
import { createLeftBehindPass } from '@/daemon/processes/leftBehind/leftBehindPass';
import { createProcessOwnershipRuntime } from '@/daemon/processes/ownership/processOwnershipRuntime';
import type { HappierProcessRoot } from '@/daemon/processes/ownership/types';
import { readProcessCensus } from '@/processes/census/processCensus';
import { formatProcessOwnerTag, PROCESS_OWNER_ENV_KEY, resolveProcessOwnerScopeKey } from '@/processes/ownerTag';

vi.mock('node:fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return {
        ...actual,
        // The installed daemon runs outside the worker's managed jobs slice, where it would start no Session.
        readFile: (...args: Parameters<typeof actual.readFile>) => args[0] === '/proc/self/cgroup'
            ? Promise.resolve('0::/\n')
            : actual.readFile(...args),
    };
});

function isTmuxInstalled(): boolean {
    const result = spawnSync('tmux', ['-V'], { encoding: 'utf8' });
    return result.status === 0;
}

function shouldRunTmuxIntegration(): boolean {
    return process.env.HAPPIER_CLI_TMUX_INTEGRATION === '1' && isTmuxInstalled();
}

type WaitForOptions = {
    timeoutMs: number;
    intervalMs?: number;
    label: string;
    debug?: () => string;
};

async function waitForCondition(condition: () => boolean, opts: WaitForOptions): Promise<void> {
    const pollIntervalMs = opts.intervalMs ?? 50;
    const start = Date.now();
    while (Date.now() - start <= opts.timeoutMs) {
        if (condition()) return;
        await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
    const debug = opts.debug ? `\n${opts.debug()}` : '';
    throw new Error(`Timed out waiting for ${opts.label} after ${opts.timeoutMs}ms${debug}`);
}

async function waitForFile(path: string, timeoutMs: number): Promise<void> {
    const parentDir = dirname(path);
    await waitForCondition(
        () => existsSync(path),
        {
            timeoutMs,
            intervalMs: 50,
            label: `file ${path}`,
            debug: () => {
                if (!existsSync(parentDir)) return `parent directory does not exist: ${parentDir}`;
                const list = runTmux(['list-sessions']);
                return `tmux list-sessions status=${list.status} stderr=${list.stderr.trim()}`;
            },
        },
    );
}

function writeDumpScript(dir: string): string {
    const scriptPath = join(dir, 'happier-cli-tmux-dump.cjs');
    writeFileSync(
        scriptPath,
        [
            "const fs = require('fs');",
            "const outFile = process.argv[2];",
            "const keepAliveMs = Number(process.argv[3] || '0');",
            'const payload = {',
            '  argv: process.argv.slice(4),',
            '  env: {',
            '    FOO: process.env.FOO,',
            '    BAR: process.env.BAR,',
            '    TMUX: process.env.TMUX,',
            '    TMUX_PANE: process.env.TMUX_PANE,',
            '    TMUX_TMPDIR: process.env.TMUX_TMPDIR,',
            '    HAPPIER_TMUX_UNSET_CANARY: process.env.HAPPIER_TMUX_UNSET_CANARY,',
            '  },',
            '};',
            'fs.writeFileSync(outFile, JSON.stringify(payload));',
            'if (keepAliveMs > 0) setTimeout(() => {}, keepAliveMs);',
            '',
        ].join('\n'),
        'utf8',
    );
    return scriptPath;
}

type DumpScriptPayload = {
    argv: string[];
    env: {
        FOO?: string;
        BAR?: string;
        TMUX?: string;
        TMUX_PANE?: string;
        TMUX_TMPDIR?: string;
        HAPPIER_TMUX_UNSET_CANARY?: string;
    };
};

function readDumpPayload(outFile: string): DumpScriptPayload {
    return JSON.parse(readFileSync(outFile, 'utf8')) as DumpScriptPayload;
}

/**
 * A `tmux` for the search path. Inside a window it runs `inWindow` before the real tool. Outside, the client that
 * waits for a new window is ended as soon as `clientEndsWhen` holds, so no case depends on how fast the computer is.
 */
function writeTmuxWithEndingClient(helperDir: string, input: Readonly<{ inWindow: string; clientEndsWhen: string }>): void {
    mkdirSync(helperDir, { recursive: true });
    writeFileSync(join(helperDir, 'tmux'), [
        '#!/bin/sh',
        `real=${shellSingleQuote(resolveRealTmuxPath())}`,
        `if [ -n "$TMUX" ]; then ${input.inWindow}; exec "$real" "$@"; fi`,
        'case " $* " in *" wait-for "*) ;; *) exec "$real" "$@" ;; esac',
        '"$real" "$@" &',
        'client=$!',
        `until ${input.clientEndsWhen}; do sleep 0.05; done`,
        'kill "$client"',
        'wait "$client"',
        // A client that is told to end answers 0, as if the window had reported itself.
        'exit 1',
        '',
    ].join('\n'), { encoding: 'utf8', mode: 0o700 });
}

async function withCleanTmuxClientEnv<T>(fn: () => Promise<T>): Promise<T> {
    const originalTmux = process.env.TMUX;
    const originalTmuxPane = process.env.TMUX_PANE;
    const originalTmuxTmpDir = process.env.TMUX_TMPDIR;

    delete process.env.TMUX;
    delete process.env.TMUX_PANE;
    delete process.env.TMUX_TMPDIR;

    try {
        return await fn();
    } finally {
        if (originalTmux === undefined) delete process.env.TMUX;
        else process.env.TMUX = originalTmux;

        if (originalTmuxPane === undefined) delete process.env.TMUX_PANE;
        else process.env.TMUX_PANE = originalTmuxPane;

        if (originalTmuxTmpDir === undefined) delete process.env.TMUX_TMPDIR;
        else process.env.TMUX_TMPDIR = originalTmuxTmpDir;
    }
}

type TmuxRunResult = {
    status: number | null;
    stdout: string;
    stderr: string;
    error: Error | undefined;
};

function isolatedTmuxEnvironment(overrides?: Record<string, string | undefined>): NodeJS.ProcessEnv {
    // Never inherit the user's existing tmux context (TMUX/TMUX_PANE) or TMUX_TMPDIR.
    // These tests must only ever talk to isolated servers created by the test itself.
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.TMUX;
    delete env.TMUX_PANE;
    delete env.TMUX_TMPDIR;

    return { ...env, ...overrides };
}

function runTmux(args: string[], options?: { env?: Record<string, string | undefined> }): TmuxRunResult {
    const result = spawnSync('tmux', args, { encoding: 'utf8', env: isolatedTmuxEnvironment(options?.env) });
    return {
        status: result.status,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        error: result.error,
    };
}

function killIsolatedTmuxServer(socketPath: string): void {
    const result = runTmux(['-S', socketPath, 'kill-server']);
    if (result.status !== 0 && process.env.DEBUG) {
        // Cleanup should never fail the test run, but debug logging can help diagnose flakes.
        console.error('[tmux-it] Failed to kill isolated tmux server', {
            socketPath,
            status: result.status,
            stderr: result.stderr,
            error: result.error?.message,
        });
    }
}

async function removeTmuxTempDir(dir: string): Promise<void> {
    // tmux can release or recreate its socket entry briefly after kill-server exits.
    // Retry the cleanup boundary at a fixed short interval. Node's built-in
    // rmSync retry uses linear backoff, which exhausted its budget while late
    // panes were still writing their final fixture output on faster runners.
    const deadline = Date.now() + 5_000;
    while (true) {
        try {
            rmSync(dir, { recursive: true, force: true });
            return;
        } catch (error) {
            const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
            if (!['EBUSY', 'ENOTEMPTY', 'EPERM'].includes(String(code)) || Date.now() >= deadline) {
                throw error;
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    }
}

function resolveRealTmuxPath(): string {
    const result = spawnSync('/bin/sh', ['-c', 'command -v tmux'], { encoding: 'utf8' });
    if (result.status !== 0 || !result.stdout.trim()) {
        throw new Error(`Failed to resolve real tmux path: ${result.stderr}`);
    }
    return result.stdout.trim();
}

function shellSingleQuote(value: string): string {
    return `'${value.replaceAll("'", "'\\''")}'`;
}

describe.skipIf(!shouldRunTmuxIntegration())('tmux (real) integration tests (opt-in)', { timeout: 20_000 }, () => {
    it('reserves all terminal rows for the linked pane without changing the source status bar', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'tmux-attach-'));
        const socketPath = join(dir, 'sock');
        const tmux = (...args: string[]) => {
            const result = runTmux(['-S', socketPath, '-f', '/dev/null', ...args]);
            expect(result.status, result.stderr).toBe(0);
            return result.stdout.trim();
        };
        try {
            tmux('new-session', '-d', '-s', 'source', '-n', 'agent');
            tmux('set-option', '-t', 'source', 'status', 'on');
            const plan = createTmuxSingleWindowAttachPlan({ sessionId: 'viewer', target: '=source:agent' });
            tmux(...plan.createSessionArgs);
            tmux(...plan.linkWindowArgs);
            tmux(...plan.killPlaceholderWindowArgs);

            const status = (name: string) => tmux('show-options', '-Av', '-t', name, 'status');
            expect(status(plan.tempSessionName)).toBe('off');
            expect(status('source')).toBe('on');
        } finally {
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it('delivers once when provider staging and consumption outlast the terminal write budget', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'hp-tmux-'));
        const socketPath = join(dir, 'tmux.sock');
        const utils = new TmuxUtilities('happy', undefined, socketPath);
        const { createTmuxTerminalHostAdapter } = await import('./adapter');
        const { createClaudePromptSubmitVerificationPolicy } = await import('../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/promptSubmitVerification.js');
        const adapter = createTmuxTerminalHostAdapter({ tmux: utils, promptSubmitVerification: createClaudePromptSubmitVerificationPolicy() });
        const fixture = join(dir, 'slow-provider.cjs');
        const receipt = join(dir, 'receipt.json');
        const ready = join(dir, 'ready');
        // The external TUI boundary consumes real bracketed paste and Enter over an isolated
        // tmux PTY. Its delayed redraw reproduces the observed 20s staging / 10s consumption.
        writeFileSync(fixture, [
            "const fs = require('node:fs');",
            'process.stdin.setRawMode(true); process.stdin.resume();',
            'process.stdout.write("\\x1b[?2004h");',
            'let input = "", prompt = "", enters = 0;',
            'const draw = text => process.stdout.write("\\x1b[2J\\x1b[HClaude Code\\r\\n──────────\\r\\n❯ " + text + "\\r\\n──────────\\r\\n  ⏵⏵ bypass permissions on");',
            'draw(""); fs.writeFileSync(process.argv[3], "ready");',
            'process.stdin.on("data", bytes => {',
            '  input += bytes.toString();',
            '  const end = input.indexOf("\\x1b[201~");',
            '  if (end >= 0) {',
            '    prompt = input.slice(input.indexOf("\\x1b[200~") + 6, end); input = input.slice(end + 6);',
            '    setTimeout(() => draw(prompt), 20_000);',
            '  }',
            '  if (input.includes("\\r")) {',
            '    enters += input.split("\\r").length - 1; input = "";',
            '    setTimeout(() => { fs.writeFileSync(process.argv[2], JSON.stringify({prompt, enters})); draw(""); }, 10_000);',
            '  }',
            '});',
        ].join('\n'));
        const lifetime = new AbortController();
        try {
            const handle = await adapter.createOrAttachHost({
                sessionName: 'slow-provider', workingDirectory: dir,
                spawnArgv: [process.execPath, fixture, receipt, ready], spawnEnv: {}, isolatedEnv: true,
            });
            await waitForFile(ready, 5_000);
            const input = { text: 'loaded prompt', multiline: false,
                origin: { kind: 'ui_pending' as const, nonce: 'slow-delivery' },
                scheduling: { timeoutMs: 15_000 }, signal: lifetime.signal };
            const result = await adapter.injectUserPrompt(handle, input);
            expect(result).toMatchObject({ status: 'injected' });
            expect(JSON.parse(readFileSync(receipt, 'utf8'))).toEqual({ prompt: input.text, enters: 1 });
        } finally {
            lifetime.abort();
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    }, 60_000);

    it.each([
        [true, 'latest', false], [false, 'latest', false],
        [true, 'smallest', false], [false, 'smallest', true],
    ] as const)('uses configured detached geometry without borrowing another session client (exclusive=%s, policy=%s, local=%s)', async (requireNewSession, policy, localLatest) => {
        const dir = mkdtempSync(join(tmpdir(), 'hp-tmux-size-'));
        const socketPath = join(dir, 'tmux.sock');
        const utils = new TmuxUtilities('happy', undefined, socketPath);
        const prefix = ['-S', socketPath];
        const smallSession = 'small-client';
        let client: ReturnType<typeof spawn> | undefined;
        try {
            expect(runTmux([...prefix, 'new-session', '-d', '-s', smallSession]).status).toBe(0);
            expect(runTmux([...prefix, 'set-option', '-g', 'default-size', '110x32']).status).toBe(0);
            expect(runTmux([...prefix, 'set-option', '-gw', 'window-size', policy]).status).toBe(0);
            if (localLatest) {
                expect(runTmux([...prefix, 'set-hook', '-g', 'after-new-window', 'set-option -w window-size latest']).status).toBe(0);
            }
            expect(runTmux([...prefix, 'set-option', '-w', '-t', smallSession, 'window-size', 'latest']).status).toBe(0);
            client = spawn('tmux', [...prefix, '-C', 'attach-session', '-t', smallSession], {
                env: isolatedTmuxEnvironment(), stdio: ['pipe', 'pipe', 'pipe'],
            });
            let clientOutput = '';
            client.stdout?.on('data', chunk => { clientOutput += String(chunk); });
            client.stderr?.on('data', chunk => { clientOutput += String(chunk); });
            await waitForCondition(() => clientOutput.includes('%session-changed'), {
                timeoutMs: 5_000, label: 'isolated control client attachment', debug: () => clientOutput,
            });
            client.stdin?.write('refresh-client -C 52,10\n');
            const size = (target: string) => runTmux([...prefix, 'display-message', '-p', '-t', target, '#{window_width}x#{window_height}']).stdout.trim();
            await waitForCondition(() => size(smallSession) === '52x10', {
                timeoutMs: 5_000, label: 'small isolated client geometry', debug: () => clientOutput,
            });

            const result = await utils.spawnInTmux([process.execPath, '-e', 'setInterval(()=>{},1000)'], {
                sessionName: 'detached-agent', requireNewSession,
            });
            expect(result.success).toBe(true);
            if (!result.success) throw new Error(result.error ?? 'expected detached tmux launch');
            expect(size(result.windowId ?? 'detached-agent')).toBe('110x32');
            expect(runTmux([...prefix, 'show-options', '-wAv', '-t', result.windowId ?? 'detached-agent', 'window-size']).stdout.trim()).toBe(localLatest ? 'latest' : policy);
            expect(size(smallSession)).toBe('52x10');
            expect(runTmux([...prefix, 'show-options', '-w', '-t', result.windowId ?? 'detached-agent', 'window-size']).stdout.trim()).toBe(localLatest ? 'window-size latest' : '');
            // Shared creation also creates the session's initial placeholder through ensureSessionExists.
            if (!requireNewSession) {
                expect(runTmux([...prefix, 'list-windows', '-t', 'detached-agent', '-F', '#{window_width}x#{window_height}']).stdout.trim().split('\n')).toEqual(['110x32', '110x32']);
            }
            client.stdin?.write(`switch-client -t detached-agent\nselect-window -t ${result.windowId}\nrefresh-client -C 52,10\n`);
            await waitForCondition(() => size(result.windowId ?? 'detached-agent') === '52x10', {
                timeoutMs: 5_000, label: 'attached client resizing after detached creation', debug: () => clientOutput,
            });
            expect(runTmux([...prefix, 'show-options', '-w', '-t', result.windowId ?? 'detached-agent', 'window-size']).stdout.trim()).toBe(localLatest ? 'window-size latest' : '');
        } finally {
            client?.stdin?.end();
            client?.kill();
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it('rejects recycled window ownership after the tmux server restarts', async () => {
        const dir = mkdtempSync(join('/tmp', 'hp-tmux-recycle-'));
        const socketPath = join(dir, 'tmux.sock');
        const utils = new TmuxUtilities('happy', undefined, socketPath);
        const { createTmuxTerminalHostAdapter } = await import('./adapter');
        const adapter = createTmuxTerminalHostAdapter({ tmux: utils });
        const options = {
            workingDirectory: dir,
            spawnArgv: [process.execPath, '-e', 'setInterval(()=>{},1000)'],
            spawnEnv: {},
            isolatedEnv: true,
        };
        try {
            const stale = await adapter.createOrAttachHost({ ...options, sessionName: 'retired-owner' });
            expect((await adapter.evaluateLiveness(stale)).paneAlive).toBe(true);
            killIsolatedTmuxServer(socketPath);
            await waitForCondition(() => runTmux(['-S', socketPath, 'has-session']).status !== 0, {
                timeoutMs: 2_000, label: 'isolated tmux server exit',
            });
            const foreign = await adapter.createOrAttachHost({ ...options, sessionName: 'other-owner' });
            expect(foreign.paneId).toBe(stale.paneId);

            expect(await adapter.evaluateLiveness(stale)).toMatchObject({ paneAlive: false, paneDead: true });
            const { createClaudeUnifiedPromptInput } = await import('../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/turnInput.js');
            expect(await adapter.injectUserPrompt(stale, createClaudeUnifiedPromptInput({
                text: 'must-not-reach-other-owner', sessionId: 'retired-owner', nonce: 1, isSteer: false,
            }))).toMatchObject({ status: 'failed', reason: 'pane_dead' });
            await expect(adapter.interruptTurn(stale)).rejects.toThrow();
            const control = adapter.createControlPort!(stale);
            expect(control).not.toBeNull();
            expect(await control!.sendLiteralText('must-not-reach-other-owner')).toMatchObject({ status: 'host_dead' });
            expect(await control!.captureScreen()).toMatchObject({ status: 'host_dead' });
            for (const topology of ['exclusive', 'shared'] as const) {
                await expect(adapter.dispose({
                    ...stale, attachMetadata: { ...stale.attachMetadata, topology },
                })).rejects.toThrow();
                expect((await adapter.evaluateLiveness(foreign)).paneAlive).toBe(true);
            }
        } finally {
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it('does not adopt an absent window using another live window in the same session', async () => {
        const dir = mkdtempSync(join('/tmp', 'hp-tmux-missing-'));
        const socketPath = join(dir, 'tmux.sock');
        const utils = new TmuxUtilities('happy', undefined, socketPath);
        const { createTmuxTerminalHostAdapter } = await import('./adapter');
        const adapter = createTmuxTerminalHostAdapter({ tmux: utils });
        try {
            const handle = await adapter.createOrAttachHost({
                sessionName: 'live-owner', workingDirectory: dir,
                spawnArgv: [process.execPath, '-e', 'setInterval(()=>{},1000)'],
                spawnEnv: {}, isolatedEnv: true,
            });
            const absent = { ...handle, paneId: 'missing.0' };
            expect(await adapter.evaluateLiveness(absent)).toMatchObject({ paneAlive: false, paneDead: true });
            expect((await adapter.evaluateLiveness(handle)).paneAlive).toBe(true);
        } finally {
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it('switches the invoking tmux client to the managed window in another session on its server', async () => {
        const { runTmuxAttach } = await import('@/cli/commands/attach');
        const prefix = ['-L', `happier-attach-${randomUUID()}`];
        const tmux = (...args: string[]) => runTmux([...prefix, ...args]);
        try {
            expect(tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'work').status).toBe(0);
            const first = tmux('new-session', '-dP', '-F', '#{window_id}', '-s', 'happy').stdout.trim();
            expect(first).toMatch(/^@\d+$/);
            const target = tmux('new-window', '-dP', '-F', '#{window_id}', '-t', '=happy:').stdout.trim();
            expect(target).toMatch(/^@\d+$/);

            const client = spawn('tmux', [...prefix, '-C', 'attach-session', '-t', '=work'], {
                env: isolatedTmuxEnvironment(),
            });
            const clientExit = once(client, 'close');
            try {
                const lines = createInterface({ input: client.stdout });
                for await (const line of lines) {
                    if (line.startsWith('%session-changed ')) break;
                }
                expect(tmux('list-clients', '-F', '#{session_name}').stdout.trim()).toBe('work');
                for (const windowId of [target, first]) {
                    const exit = await runTmuxAttach({
                        sessionId: 'managed',
                        terminal: { mode: 'tmux', tmux: { target: `happy:${windowId}` } },
                    }, {
                        insideTmux: true,
                        isTmuxAvailableFn: async () => true,
                        spawnTmuxFn: async ({ args }) => {
                            const result = tmux(...args);
                            if (result.status !== 0) throw new Error(result.stderr);
                            return result.status;
                        },
                    });
                    expect(exit).toBe(0);
                    expect(tmux('list-clients', '-F', '#{session_name}:#{window_id}').stdout.trim())
                        .toBe(`happy:${windowId}`);
                }
            } finally {
                client.stdin.end();
                tmux('kill-server');
                await clientExit;
            }
        } finally {
            tmux('kill-server');
        }
    });

    it('refuses stale foreground attach instead of linking another owners window', async () => {
        const dir = mkdtempSync(join('/tmp', 'hp-tmux-attach-'));
        const socketPath = join(dir, 'tmux.sock');
        const { runTmuxAttach } = await import('@/cli/commands/attach');
        try {
            expect(runTmux(['-S', socketPath, 'new-session', '-d', '-s', 'retired-owner-new', 'sleep 120']).status).toBe(0);
            const result = await runTmuxAttach({
                sessionId: 'stale-attachment',
                terminal: { mode: 'tmux', tmux: { target: 'retired-owner:@0' } },
            }, {
                isTmuxAvailableFn: async () => true,
                insideTmux: false,
                spawnTmuxFn: async ({ args, stdio }) => stdio === 'inherit' ? 0
                    : runTmux(['-S', socketPath, ...args]).status ?? 1,
            });
            expect(result).not.toBe(0);
            expect(runTmux(['-S', socketPath, 'has-session', '-t', '=retired-owner-new']).status).toBe(0);
        } finally {
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it('disposes a renamed owned window without touching another host', async () => {
        const dir = mkdtempSync(join('/tmp', 'hp-tmux-rename-'));
        const socketPath = join(dir, 'tmux.sock');
        const utils = new TmuxUtilities('happy', undefined, socketPath);
        const { createTmuxTerminalHostAdapter } = await import('./adapter');
        const adapter = createTmuxTerminalHostAdapter({ tmux: utils });
        const options = {
            workingDirectory: dir, spawnArgv: [process.execPath, '-e', 'setInterval(()=>{},1000)'],
            spawnEnv: {}, isolatedEnv: true,
        };
        try {
            const owned = await adapter.createOrAttachHost({ ...options, sessionName: 'owned-before-rename' });
            const foreign = await adapter.createOrAttachHost({ ...options, sessionName: 'unrelated-owner' });
            expect(runTmux(['-S', socketPath, 'rename-window', '-t', `=owned-before-rename:${owned.paneId}`, 'renamed']).status).toBe(0);
            await adapter.dispose({ ...owned, attachMetadata: { ...owned.attachMetadata, topology: 'shared' } });
            expect((await adapter.evaluateLiveness(owned)).paneDead).toBe(true);
            expect((await adapter.evaluateLiveness(foreign)).paneAlive).toBe(true);
        } finally {
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it('spawnInTmux can start many windows concurrently without index-conflict failures', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-cli-tmux-it-'));
        const socketPath = join(dir, 'tmux.sock');
        const utils = new TmuxUtilities('happy', undefined, socketPath);

        try {
            const scriptPath = writeDumpScript(dir);
            const sessionName = `happy-it-${process.pid}-${Date.now()}`;

            const results = await Promise.all(
                Array.from({ length: 12 }).map(async (_, i) => {
                    const windowName = `w${i + 1}`;
                    const outFile = join(dir, `out-${windowName}.json`);
                    return utils.spawnInTmux(
                        [process.execPath, scriptPath, outFile, '2000', 'concurrency-check', windowName],
                        { sessionName, windowName, cwd: dir },
                        {},
                    );
                }),
            );

            expect(results.every((r) => r.success)).toBe(true);
        } finally {
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it('spawnInTmux returns a real pane PID via -P/-F (regression: PR107 option ordering)', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-cli-tmux-it-'));
        const socketPath = join(dir, 'tmux.sock');
        const utils = new TmuxUtilities('happy', undefined, socketPath);

        try {
            const scriptPath = writeDumpScript(dir);
            const outFile = join(dir, 'out.json');

            const sessionName = `happy-it-${process.pid}-${Date.now()}`;
            const windowName = 'pid';

            const result = await utils.spawnInTmux(
                [process.execPath, scriptPath, outFile, '5000', 'pid-check'],
                { sessionName, windowName, cwd: dir },
                {},
            );

            expect(result.success).toBe(true);
            if (!result.success) throw new Error(result.error ?? 'expected tmux launch to succeed');
            expect(typeof result.pid).toBe('number');
            expect(result.pid).toBeGreaterThan(0);
            expect(result.windowId).toMatch(/^@\d+$/);

            // Ground truth: query tmux directly for the pane pid.
            const panes = runTmux(['-S', socketPath, 'list-panes', '-t', `${sessionName}:${windowName}`, '-F', '#{pane_pid}']);
            expect(panes.status).toBe(0);
            const listedPid = Number.parseInt(panes.stdout.trim(), 10);
            expect(listedPid).toBe(result.pid);
            const listedWindowId = runTmux(['-S', socketPath, 'display-message', '-p', '-t', `${sessionName}:${windowName}`, '#{window_id}']);
            expect(listedWindowId.status).toBe(0);
            expect(listedWindowId.stdout.trim()).toBe(result.windowId);

            await waitForFile(outFile, 2_000);
            const payload = readDumpPayload(outFile);
            expect(payload.argv).toEqual(['pid-check']);

            // Validate the TMUX env format: socket_path,server_pid,pane (not session/window).
            expect(typeof payload.env?.TMUX).toBe('string');
            const parts = String(payload.env.TMUX).split(',');
            expect(parts.length).toBeGreaterThanOrEqual(3);
            expect(parts[0]!.length).toBeGreaterThan(0);
            expect(/^\d+$/.test(parts[1]!)).toBe(true);

            expect(runTmux(['-S', socketPath, 'rename-window', '-t', result.windowId, 'renamed-after-bind']).status).toBe(0);
            await expect(utils.killWindow(result.windowId)).resolves.toBe(true);
            const remainingIds = runTmux(['-S', socketPath, 'list-windows', '-a', '-F', '#{window_id}']);
            expect(remainingIds.status).toBe(0);
            expect(remainingIds.stdout.split('\n')).not.toContain(result.windowId);
        } finally {
            // Kill only the isolated server (never touch the user's default tmux server).
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it('opens and stops a shared window in the requested session when a prefix match exists', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-cli-tmux-exact-'));
        const socketPath = join(dir, 'tmux.sock');
        const prefix = ['-S', socketPath];
        const utils = new TmuxUtilities('happy', undefined, socketPath);

        try {
            expect(runTmux([...prefix, '-f', '/dev/null', 'new-session', '-d', '-s', 'happy-other', '-n', 'other']).status).toBe(0);
            const result = await utils.spawnInTmux(
                [process.execPath, '-e', 'process.stdin.resume()'],
                { windowName: 'agent', cwd: dir },
            );
            expect(result.success).toBe(true);
            if (!result.success) throw new Error(result.error);

            const attach = createTerminalAttachPlan({
                terminal: { mode: 'tmux', tmux: { target: result.sessionId } },
                insideTmux: true,
            });
            expect(attach.type).toBe('tmux');
            if (attach.type !== 'tmux') throw new Error('expected tmux attach plan');
            expect(runTmux([...prefix, 'list-windows', '-t', attach.attachSessionArgs[2]!, '-F', '#{window_id}'])
                .stdout.trim().split('\n')).toContain(result.windowId);
            expect(runTmux([...prefix, ...attach.selectWindowArgs]).status).toBe(0);
            await expect(utils.killWindow(result.sessionId)).resolves.toBe(true);
            expect(runTmux([...prefix, 'list-windows', '-t', '=happy-other', '-F', '#{window_name}'])
                .stdout.trim()).toBe('other');
        } finally {
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it.each([
        { session: '製作 café', label: 'helper' },
        { session: 'happy', label: 'example.agent' },
    ])('selects and stops the emitted standalone target ($session, $label)', async ({ session, label }) => {
        const dir = mkdtempSync(join(tmpdir(), 'hp-tmux-target-'));
        const env = { TMUX_TMPDIR: dir, LC_ALL: 'C.UTF-8' };
        const utils = new TmuxUtilities(session, env);
        const { startHappyHeadlessInTmux } = await import('./startHeadlessSession');
        const fixture = join(dir, 'child.cjs');
        const childArgs = join(dir, 'args.json');
        writeFileSync(fixture, [
            `require('node:fs').writeFileSync(${JSON.stringify(childArgs)}, JSON.stringify(process.argv.slice(2)));`,
            'process.stdin.resume();',
        ].join('\n'));

        try {
            expect(runTmux(['-f', '/dev/null', 'new-session', '-d', '-s', session, '-n', 'initial'], { env }).status).toBe(0);
            expect(runTmux(['-C', 'attach-session', '-t', `=${session}`], { env }).status).toBe(0);
            await runInHostedSessionScope({
                environment: {
                    ...env,
                    PATH: process.env.PATH,
                    TMUX: '1',
                    HAPPIER_CLI_SUBPROCESS_RUNTIME: 'node',
                    HAPPIER_CLI_SUBPROCESS_ENTRYPOINT: fixture,
                },
            }, () => startHappyHeadlessInTmux([], { output: 'silent', pluginCommandPath: [label] }));

            await waitForFile(childArgs, 2_000);
            const args: string[] = JSON.parse(readFileSync(childArgs, 'utf8'));
            const target = args[args.indexOf('--happy-tmux-target') + 1];
            const attach = createTerminalAttachPlan({ terminal: { mode: 'tmux', tmux: { target } }, insideTmux: true });
            expect(attach.type).toBe('tmux');
            if (attach.type !== 'tmux') throw new Error('expected tmux attach plan');
            expect(attach.sessionName).toBe(session);
            expect(runTmux(attach.selectWindowArgs, { env }).status).toBe(0);
            expect(runTmux(['display-message', '-p', '#{session_name}:#{window_name}'], { env }).stdout.trim()).toBe(target);
            await expect(utils.killWindow(target)).resolves.toBe(true);
            expect(runTmux(['list-windows', '-t', `=${attach.sessionName}`, '-F', '#{window_name}'], { env }).stdout.trim())
                .toBe('initial');
        } finally {
            runTmux(['kill-server'], { env });
            await removeTmuxTempDir(dir);
        }
    });

    it('spawnInTmux parses -P/-F output when the client environment has no UTF-8 locale (regression: daemon launched over SSH)', async () => {
        // tmux flags a command client as non-UTF-8 unless TMUX is set or LC_ALL/LC_CTYPE/LANG
        // mention UTF-8, and then passes printed output through utf8_sanitize(), which turns
        // the TAB separator in `#{window_id}\t#{pane_pid}` into `_`. A daemon started over SSH
        // (no locale forwarded) reproduced this as `Failed to extract PID from tmux output`.
        const dir = mkdtempSync(join(tmpdir(), 'happier-cli-tmux-nolocale-it-'));
        const socketPath = join(dir, 'tmux.sock');
        const utils = new TmuxUtilities('happy', { LANG: '', LC_ALL: '', LC_CTYPE: '' }, socketPath);

        try {
            const scriptPath = writeDumpScript(dir);
            const outFile = join(dir, 'out.json');
            const sessionName = `happy-it-nolocale-${process.pid}-${Date.now()}`;
            const windowName = 'pid';

            const result = await utils.spawnInTmux(
                [process.execPath, scriptPath, outFile, '5000', 'no-locale'],
                { sessionName, windowName, cwd: dir },
                {},
            );

            if (!result.success) {
                throw new Error(`spawnInTmux failed: ${result.error ?? 'unknown error'}`);
            }
            expect(result.pid).toBeGreaterThan(0);
            expect(result.windowId).toMatch(/^@\d+$/);

            const panes = runTmux(['-S', socketPath, 'list-panes', '-t', `${sessionName}:${windowName}`, '-F', '#{pane_pid}']);
            expect(panes.status).toBe(0);
            expect(Number.parseInt(panes.stdout.trim(), 10)).toBe(result.pid);
        } finally {
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it('captureCursorPosition returns the live pane cursor for a window-id target (regression: display-message operand order)', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-cli-tmux-cursor-it-'));
        const socketPath = join(dir, 'tmux.sock');
        const utils = new TmuxUtilities('happy', undefined, socketPath);

        try {
            const scriptPath = writeDumpScript(dir);
            const outFile = join(dir, 'out.json');
            const sessionName = `happy-it-cursor-${process.pid}-${Date.now()}`;
            const result = await utils.spawnInTmux(
                [process.execPath, scriptPath, outFile, '5000', 'cursor'],
                { sessionName, windowName: 'cursor', cwd: dir },
                {},
            );
            if (!result.success) {
                throw new Error(`spawnInTmux failed: ${result.error ?? 'unknown error'}`);
            }

            const cursor = await utils.captureCursorPosition(result.windowId);
            expect(cursor).toEqual({ x: expect.any(Number), y: expect.any(Number) });
        } finally {
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it('creates and disposes an owned terminal host as one exact tmux session', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-cli-tmux-owned-it-'));
        const socketPath = join(dir, 'tmux.sock');
        const utils = new TmuxUtilities('happy', undefined, socketPath);
        const { createTmuxTerminalHostAdapter } = await import('./adapter.js');
        const adapter = createTmuxTerminalHostAdapter({ tmux: utils });

        try {
            const scriptPath = writeDumpScript(dir);
            const outFile = join(dir, 'owned.json');
            const sessionName = `happy-owned-it-${process.pid}-${Date.now()}`;
            const handle = await adapter.createOrAttachHost({
                sessionName,
                workingDirectory: dir,
                spawnArgv: [process.execPath, scriptPath, outFile, '5000', 'owned-host'],
                spawnEnv: { FOO: 'owned-value' },
                isolatedEnv: true,
            });

            await waitForFile(outFile, 2_000);
            const payload = readDumpPayload(outFile);
            expect(payload.argv).toEqual(['owned-host']);
            expect(payload.env?.FOO).toBe('owned-value');

            const windows = runTmux(['-S', socketPath, 'list-windows', '-t', sessionName, '-F', '#{window_name}']);
            expect(windows.status).toBe(0);
            expect(windows.stdout.trim().split('\n')).toEqual([sessionName]);
            expect(handle.attachMetadata.topology).toBe('exclusive');

            await expect(adapter.createOrAttachHost({
                sessionName,
                workingDirectory: dir,
                spawnArgv: [process.execPath, scriptPath, join(dir, 'duplicate.json'), '5000', 'duplicate-host'],
                spawnEnv: {},
                isolatedEnv: true,
            })).rejects.toThrow(/Failed to create tmux session/);
            const afterDuplicateRefusal = runTmux([
                '-S',
                socketPath,
                'list-windows',
                '-t',
                sessionName,
                '-F',
                '#{window_name}',
            ]);
            expect(afterDuplicateRefusal.status).toBe(0);
            expect(afterDuplicateRefusal.stdout.trim().split('\n')).toEqual([sessionName]);

            await adapter.dispose(handle);

            const afterDispose = runTmux(['-S', socketPath, 'has-session', '-t', sessionName]);
            expect(afterDispose.status).not.toBe(0);
        } finally {
            if (runTmux(['-S', socketPath, 'list-sessions']).status === 0) {
                killIsolatedTmuxServer(socketPath);
            }
            await removeTmuxTempDir(dir);
        }
    });

    it('spawnInTmux delivers exact window environment values through the private launcher', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-cli-tmux-it-'));
        const socketPath = join(dir, 'tmux.sock');
        const utils = new TmuxUtilities('happy', undefined, socketPath);

        try {
            const scriptPath = writeDumpScript(dir);
            const outFile = join(dir, 'out.json');

            const sessionName = `happy-it-${process.pid}-${Date.now()}`;
            const windowName = 'env';

            const env = {
                FOO: 'a$b',
                BAR: 'quote"back\\tick`',
            };

            const result = await utils.spawnInTmux(
                [process.execPath, scriptPath, outFile, '5000', 'env-check'],
                { sessionName, windowName, cwd: dir },
                env,
            );

            expect(result.success).toBe(true);

            await waitForFile(outFile, 2_000);
            const payload = readDumpPayload(outFile);

            expect(payload.env?.FOO).toBe(env.FOO);
            expect(payload.env?.BAR).toBe(env.BAR);
        } finally {
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it('spawnInTmux removes explicitly unset variables inherited by the tmux server', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-cli-tmux-it-'));
        const socketPath = join(dir, 'tmux.sock');
        const inheritedKey = 'HAPPIER_TMUX_UNSET_CANARY';
        const utils = new TmuxUtilities('happy', { [inheritedKey]: 'server-value' }, socketPath);

        try {
            const scriptPath = writeDumpScript(dir);
            const outFile = join(dir, 'out.json');
            const result = await utils.spawnInTmux(
                [process.execPath, scriptPath, outFile, '5000', 'unset-check'],
                {
                    sessionName: `happy-it-${process.pid}-${Date.now()}`,
                    windowName: 'unset-env',
                    cwd: dir,
                    unsetEnvKeys: [inheritedKey],
                },
                {},
            );

            expect(result.success).toBe(true);
            if (!result.success) throw new Error(result.error ?? 'expected tmux launch to succeed');
            await waitForFile(outFile, 2_000);
            const payload = readDumpPayload(outFile);
            expect(payload.env?.[inheritedKey]).toBeUndefined();
        } finally {
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it.each(['this command starts the server', "the Agent's shell had started the server"])("keeps the name of an Agent's Session out of a window: %s", async (how) => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-cli-tmux-it-'));
        const socketPath = join(dir, 'tmux.sock');
        const agentShell = { [SESSION_MCP_CONTEXT_FILE_ENV]: join(dir, 'session-mcp.json') };
        const startsHere = how.startsWith('this');
        const print = (file: string) => ['/bin/sh', '-c', `printf '%s' "[$${SESSION_MCP_CONTEXT_FILE_ENV}]" > "$1.part"; mv "$1.part" "$1"; sleep 5`, 'sh', join(dir, file)];
        try {
            if (!startsHere) expect(runTmux(['-S', socketPath, 'new-session', '-d', '-s', 'agent', 'sleep 120'], { env: agentShell }).status).toBe(0);
            const result = await new TmuxUtilities('happy', agentShell, socketPath)
                .spawnInTmux(print('window'), { sessionName: 'happy', windowName: 'agent', cwd: dir }, {});
            expect(result.success).toBe(true);
            await waitForFile(join(dir, 'window'), 2_000);
            expect(readFileSync(join(dir, 'window'), 'utf8')).toBe('[]');
            if (!startsHere) return;
            // The person's next window on the same server.
            expect(runTmux(['-S', socketPath, 'new-window', '-d', '-t', 'happy', ...print('later')]).status).toBe(0);
            await waitForFile(join(dir, 'later'), 2_000);
            expect(readFileSync(join(dir, 'later'), 'utf8')).toBe('[]');
        } finally {
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it('gives an Agent whose launch brings its whole environment nothing the tmux server holds', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-cli-tmux-it-'));
        const socketPath = join(dir, 'tmux.sock');
        const { createTmuxTerminalHostAdapter } = await import('./adapter');
        const adapter = createTmuxTerminalHostAdapter({ tmux: new TmuxUtilities('happy', undefined, socketPath) });
        try {
            // Somebody started this server from a shell with an export of their own.
            expect(runTmux(['-S', socketPath, 'new-session', '-d', '-s', 'theirs', 'sleep 120'], {
                env: { HAPPIER_TMUX_UNSET_CANARY: 'server-value' },
            }).status).toBe(0);
            const outFile = join(dir, 'out.json');
            await adapter.createOrAttachHost({
                sessionName: 'agent-screen', workingDirectory: dir,
                spawnArgv: [process.execPath, writeDumpScript(dir), outFile, '5000'],
                spawnEnv: { FOO: 'own-value' }, unsetEnvKeys: [], isolatedEnv: true,
            });
            await waitForFile(outFile, 5_000);
            const { env } = readDumpPayload(outFile);
            expect(env.HAPPIER_TMUX_UNSET_CANARY).toBeUndefined();
            expect(env.FOO).toBe('own-value');
            expect(env.TMUX).toContain(socketPath);
            expect(env.TMUX_PANE).toMatch(/^%/);
        } finally {
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it('gives the owner\'s Claude screen what they exported for the daemon', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-cli-tmux-it-'));
        const socketPath = join(dir, 'tmux.sock');
        const { createTmuxTerminalHostAdapter } = await import('./adapter');
        const { createPluginTerminalHostService, installAgentChildLaunchEnvironmentTransformerForTerminalHost } = await import('@/plugins/runtime/context/terminalHost');
        const { createStablePluginExecService } = await import('@/plugins/runtime/invocation/services/exec');
        const { resolveNativeAgentLaunchEnvironment } = await import('@/agent/runtime/launchEnvironment');
        const { resolveClaudeNativeBaseLaunchEnvironment } = await import('../../../../../packages/plugins/claude/src/agent/runtime/launchSettings.js');
        const outFile = join(dir, 'out.json');
        const controller = new AbortController();
        const exec = createStablePluginExecService({ signal: controller.signal, isOccurrenceCurrent: () => true,
            resolveExecutable: async () => { throw new Error('Resolved CLI only'); },
            resolvePath: async () => dir, prepareAgentNativeLaunch: async () => undefined });
        const service = createPluginTerminalHostService({ hasCapability: () => true,
            resolveTerminalHost: () => ({ status: 'resolved', reason: 'tmux_forced',
                adapter: createTmuxTerminalHostAdapter({ tmux: new TmuxUtilities('happy', undefined, socketPath) }) }),
            resolveAgentCliLaunch: () => ({ command: process.execPath, args: [writeDumpScript(dir), outFile, '5000'] }),
            disposeHost: async () => {} });
        const binding = installAgentChildLaunchEnvironmentTransformerForTerminalHost(service, env => env, { exec, signal: controller.signal });
        try {
            expect(runTmux(['-S', socketPath, 'new-session', '-d', '-s', 'theirs', 'sleep 120'], {
                env: { FOO: undefined, HAPPIER_TMUX_UNSET_CANARY: 'server-value' },
            }).status).toBe(0);
            // The Session's process inherits the daemon's environment; the tmux server was started without this export.
            const launchEnvironment = resolveNativeAgentLaunchEnvironment({ processEnv: { ...process.env, FOO: 'exported-for-daemon' } });
            await service.createOrAttachHost({ preference: 'tmux', sessionName: 'owner-screen', workingDirectory: dir, isolatedEnv: true,
                launch: { kind: 'agent-cli', agentId: 'claude', args: [], env: resolveClaudeNativeBaseLaunchEnvironment({ launchEnvironment }) } });
            await waitForFile(outFile, 5_000);
            const { env } = readDumpPayload(outFile);
            expect(env.FOO).toBe('exported-for-daemon');
            expect(env.HAPPIER_TMUX_UNSET_CANARY).toBeUndefined();
        } finally {
            binding.dispose();
            controller.abort();
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it.each([
        { whose: 'somebody else', withholdsHostEnvironment: true, received: undefined },
        { whose: 'the owner of the computer', withholdsHostEnvironment: false, received: 'server-value' },
    ])('starts the Session of $whose in a window with the exports that are theirs', async ({ withholdsHostEnvironment, received }) => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-cli-tmux-it-'));
        const socketPath = join(dir, 'tmux.sock');
        const { buildTmuxSpawnConfig } = await import('@/daemon/platform/tmux/spawnConfig');
        try {
            expect(runTmux(['-S', socketPath, 'new-session', '-d', '-s', 'theirs', 'sleep 120'], {
                env: { HAPPIER_TMUX_UNSET_CANARY: 'server-value' },
            }).status).toBe(0);
            const outFile = join(dir, 'out.json');
            // The daemon's own environment lacks the export, so its list of names can't hold it.
            const { tmuxEnv, unsetEnvKeys, isolatedEnv } = await buildTmuxSpawnConfig({
                agent: 'claude', directory: dir, extraEnv: { FOO: 'own-value' }, unsetEnvKeys: [], withholdsHostEnvironment,
                launchOptions: { runtimeDecision: { runtime: 'node', argvPrefix: ['/test/admitted-runner.mjs'] } },
            });
            const result = await new TmuxUtilities('happy', undefined, socketPath).spawnInTmux(
                [process.execPath, writeDumpScript(dir), outFile, '5000'],
                { sessionName: 'theirs', windowName: 'runner', cwd: dir, unsetEnvKeys, isolatedEnv }, tmuxEnv);
            expect(result.success).toBe(true);
            await waitForFile(outFile, 5_000);
            const { env } = readDumpPayload(outFile);
            expect(env.HAPPIER_TMUX_UNSET_CANARY).toBe(received);
            expect(env.FOO).toBe('own-value');
        } finally {
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it('spawnInTmux quotes command tokens safely (regression: PR107 args.join(\" \") injection/splitting)', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-cli-tmux-it-'));
        const socketPath = join(dir, 'tmux.sock');
        const utils = new TmuxUtilities('happy', undefined, socketPath);

        try {
            const scriptPath = writeDumpScript(dir);
            const outFile = join(dir, 'out.json');
            const sentinelFile = join(dir, 'injection-sentinel');

            const sessionName = `happy-it-${process.pid}-${Date.now()}`;
            const windowName = 'quote';

            const argWithSpaces = 'a b';
            const argWithSingleQuote = "c'd";
            const injectionArg = `$(touch ${sentinelFile})`;

            const result = await utils.spawnInTmux(
                [process.execPath, scriptPath, outFile, '5000', argWithSpaces, argWithSingleQuote, injectionArg],
                { sessionName, windowName, cwd: dir },
                {},
            );

            expect(result.success).toBe(true);

            await waitForFile(outFile, 2_000);
            const payload = readDumpPayload(outFile);
            expect(payload.argv).toEqual([argWithSpaces, argWithSingleQuote, injectionArg]);

            // If quoting were broken, the shell would execute `touch <sentinel>` and create the file.
            expect(existsSync(sentinelFile)).toBe(false);
        } finally {
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it('does not execute the target when the real window readiness helper fails', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-cli-tmux-it-'));
        const socketPath = join(dir, 'tmux.sock');
        const helperDir = join(dir, 'helper-bin');
        const helperFailed = join(dir, 'helper-failed');
        const targetMarker = join(dir, 'target-executed');
        const sessionName = `happy-it-${process.pid}-${Date.now()}`;

        try {
            writeTmuxWithEndingClient(helperDir, {
                inWindow: `: > ${shellSingleQuote(helperFailed)}; exit 23`,
                clientEndsWhen: `[ -e ${shellSingleQuote(helperFailed)} ] && ! "$real" -S ${shellSingleQuote(socketPath)} list-windows -a -F '#{window_name}' | grep -qx failed-ready`,
            });
            const utils = new TmuxUtilities('happy', {
                PATH: `${helperDir}:${process.env.PATH ?? ''}`,
            }, socketPath);

            const result = await utils.spawnInTmux(
                ['/bin/sh', '-c', `printf executed > ${shellSingleQuote(targetMarker)}`],
                { sessionName, windowName: 'failed-ready', cwd: dir },
                {},
            );

            expect(result).toMatchObject({
                success: false,
                creationDisposition: 'created_and_absent',
            });
            expect(existsSync(targetMarker)).toBe(false);
        } finally {
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it('recovers the exact live pane when delayed readiness outlives the tmux client', async ({ signal }) => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-cli-tmux-it-'));
        const socketPath = join(dir, 'tmux.sock');
        const helperDir = join(dir, 'helper-bin');
        const helperWaiting = join(dir, 'helper-waiting');
        const helperReleased = join(dir, 'helper-released');
        const targetMarker = join(dir, 'target-executed');
        const sessionName = `happy-it-${process.pid}-${Date.now()}`;
        const windowName = `delayed-ready-${process.pid}-${Date.now()}`;

        try {
            writeTmuxWithEndingClient(helperDir, {
                inWindow: `: > ${shellSingleQuote(helperWaiting)}; until [ -e ${shellSingleQuote(helperReleased)} ]; do sleep 0.05; done`,
                clientEndsWhen: `[ -e ${shellSingleQuote(helperWaiting)} ]`,
            });
            const utils = new TmuxUtilities('happy', {
                PATH: `${helperDir}:${process.env.PATH ?? ''}`,
            }, socketPath);

            // The target stays until the server ends in `finally`.
            const result = await utils.spawnInTmux(
                ['/bin/sh', '-c', `printf executed > ${shellSingleQuote(targetMarker)}; exec cat`],
                { sessionName, windowName, windowNameIsUnique: true, cwd: dir },
                {},
            );

            expect(result).toMatchObject({
                success: true,
                sessionName,
                windowName,
            });
            if (!result.success) throw new Error(result.error ?? 'expected recovered tmux launch');
            expect(result.sessionId).toBe(`${sessionName}:${result.windowId}`);
            expect(existsSync(targetMarker)).toBe(false);
            writeFileSync(helperReleased, '');
            // Ends with the file; a target that never runs ends with the case's own limit.
            while (!existsSync(targetMarker)) {
                signal.throwIfAborted();
                await new Promise((resolve) => setTimeout(resolve, 50));
            }
            const panes = runTmux(['-S', socketPath, 'list-panes', '-t', `${sessionName}:${windowName}`, '-F', '#{window_id}\t#{pane_pid}']);
            expect(panes.status).toBe(0);
            expect(panes.stdout.trim()).toBe(`${result.windowId}	${result.pid}`);
        } finally {
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it('unsets owned inherited keys before the real window readiness helper runs', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-cli-tmux-it-'));
        const socketPath = join(dir, 'tmux.sock');
        const helperDir = join(dir, 'helper-bin');
        const helperPath = join(helperDir, 'tmux');
        const readinessObservation = join(dir, 'readiness-observation');
        const targetObservation = join(dir, 'target-observation');
        const inheritedKey = 'HAPPIER_TMUX_READY_UNSET_CANARY';
        const sessionName = `happy-it-${process.pid}-${Date.now()}`;

        try {
            mkdirSync(helperDir, { recursive: true });
            writeFileSync(helperPath, [
                '#!/bin/sh',
                'if [ -n "$TMUX" ]; then',
                `  if [ "\${${inheritedKey}+x}" = x ]; then`,
                '    printf inherited > "$HAPPIER_TMUX_READY_OBSERVATION"',
                '  else',
                '    printf unset > "$HAPPIER_TMUX_READY_OBSERVATION"',
                '  fi',
                'fi',
                `exec ${shellSingleQuote(resolveRealTmuxPath())} "$@"`,
                '',
            ].join('\n'), { encoding: 'utf8', mode: 0o700 });
            const utils = new TmuxUtilities('happy', {
                PATH: `${helperDir}:${process.env.PATH ?? ''}`,
                [inheritedKey]: 'ambient-native-secret',
                HAPPIER_TMUX_READY_OBSERVATION: readinessObservation,
            }, socketPath);

            const result = await utils.spawnInTmux(
                [
                    '/bin/sh',
                    '-c',
                    `printf "%s" "\${${inheritedKey}-unset}" > "$TARGET_OBSERVATION"`,
                ],
                {
                    sessionName,
                    windowName: 'pre-ready-unset',
                    cwd: dir,
                    unsetEnvKeys: [inheritedKey],
                },
                { TARGET_OBSERVATION: targetObservation },
            );

            expect(result.success).toBe(true);
            await waitForFile(readinessObservation, 2_000);
            await waitForFile(targetObservation, 2_000);
            expect(readFileSync(readinessObservation, 'utf8')).toBe('unset');
            expect(readFileSync(targetObservation, 'utf8')).toBe('unset');
        } finally {
            killIsolatedTmuxServer(socketPath);
            await removeTmuxTempDir(dir);
        }
    });

    it.skipIf(process.platform !== 'linux')('retains the native pane when its former hosted Session owner is reaped', async () => {
        const dir = mkdtempSync(join(existsSync('/tmp') ? '/tmp' : tmpdir(), 'hp-owner-'));
        const socketEnv = { TMUX_TMPDIR: dir };
        const owner = { kind: 'session', sessionId: `hosted-${randomUUID()}` } as const;
        const daemonScopeKey = resolveProcessOwnerScopeKey(dir);
        const ownerTag = formatProcessOwnerTag({ happierHomeDir: dir, owner });
        const parent = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'] });
        const parentExit = once(parent, 'exit');
        const roots: HappierProcessRoot[] = [];
        const ownershipRuntime = createProcessOwnershipRuntime({ daemonScopeKey, listRoots: () => roots });
        const leftBehind = createLeftBehindPass({ processOwnershipRuntime: ownershipRuntime });
        try {
            await once(parent, 'spawn');
            if (!parent.pid) throw new Error('Missing fixture host PID');
            const before = await readProcessCensus({ freshness: 'fresh', pids: [parent.pid] });
            const parentStart = before.status === 'ok' ? before.rows.find(row => row.pid === parent.pid)?.start : undefined;
            if (!parentStart) throw new Error('Missing fixture host birth identity');
            const root = { owner, pid: parent.pid, start: parentStart, ownerCreatedStartTimeMs: parentStart.startTimeMs,
                ownerCreatedAtMs: Date.now(), live: true, hostedSession: true } satisfies HappierProcessRoot;
            roots.push(root);
            const { createTmuxTerminalHostAdapter } = await import('./adapter');
            const environment = isolatedTmuxEnvironment({ ...socketEnv, [PROCESS_OWNER_ENV_KEY]: ownerTag });
            await runInHostedSessionScope({ environment }, async () => {
                const adapter = createTmuxTerminalHostAdapter();
                const outFile = join(dir, 'native.json');
                const handle = await adapter.createOrAttachHost({
                    sessionName: 'native', label: 'native', workingDirectory: dir,
                    spawnArgv: [process.execPath, writeDumpScript(dir), outFile, '60000'],
                    spawnEnv: { ...socketEnv, [PROCESS_OWNER_ENV_KEY]: ownerTag }, isolatedEnv: true,
                });
                await waitForFile(outFile, 2_000);
                const { paneAlive, panePid } = await adapter.evaluateLiveness(handle);
                expect(paneAlive).toBe(true);
                if (!panePid) throw new Error('Missing native pane PID');
                const server = runTmux(['display-message', '-p', '#{pid}'], { env: socketEnv });
                expect(server.status).toBe(0);
                const serverPid = Number(server.stdout.trim());
                expect(serverPid).toBeGreaterThan(0);
                const initial = await readProcessCensus({ freshness: 'fresh', pids: [serverPid, panePid] });
                const pane = initial.status === 'ok' ? initial.rows.find(row => row.pid === panePid) : undefined;
                expect(pane?.ownerTag).toBe(ownerTag);
                const remainder = createEndOwnerRemainder({ processOwnershipRuntime: ownershipRuntime, daemonScopeKey,
                    firstPass: leftBehind.firstPass, retainEndedRoots: ended => { roots.splice(0, roots.length, ...ended); } });
                const capture = await remainder.capture(owner);
                parent.stdin.end();
                await parentExit;
                const reaped = await remainder.end(owner, capture, { spare: [panePid] });
                expect(reaped.status).toBe('complete');
                expect(await adapter.evaluateLiveness(handle)).toMatchObject({ paneAlive: true, panePid });
                expect(reaped.outcomes).not.toContainEqual(expect.objectContaining({ pid: serverPid }));
            });
        } finally {
            leftBehind.dispose();
            if (parent.exitCode === null && parent.signalCode === null) parent.kill('SIGKILL');
            await parentExit;
            runTmux(['kill-server'], { env: socketEnv });
            await removeTmuxTempDir(dir);
        }
    });

    it('creates native hosts in the requested socket root rather than the ambient server', async () => {
        const ambientRoot = mkdtempSync(join(existsSync('/tmp') ? '/tmp' : tmpdir(), 'hp-ambient-'));
        const dir = mkdtempSync(join(existsSync('/tmp') ? '/tmp' : tmpdir(), 'hp-selected-'));
        const selectedRoot = join(dir, 'socket-root');
        const sessionName = 'isolated-probe';
        const { createTmuxTerminalHostAdapter } = await import('./adapter');
        const adapter = createTmuxTerminalHostAdapter();
        try {
            await withCleanTmuxClientEnv(async () => {
                process.env.TMUX_TMPDIR = ambientRoot;
                expect(runTmux(['new-session', '-d', '-s', 'ambient-sentinel'], {
                    env: { TMUX_TMPDIR: ambientRoot },
                }).status).toBe(0);
                const ambientIdentity = runTmux(['display-message', '-p', '#{socket_path},#{pid},0'], {
                    env: { TMUX_TMPDIR: ambientRoot },
                });
                expect(ambientIdentity.status).toBe(0);
                process.env.TMUX = ambientIdentity.stdout.trim();
                process.env.TMUX_PANE = '%0';
                const outFile = join(dir, 'native.json');
                const handle = await adapter.createOrAttachHost({
                    sessionName, label: 'native-client', workingDirectory: dir,
                    spawnArgv: [process.execPath, writeDumpScript(dir), outFile, '60000', 'native-client'],
                    spawnEnv: { TMUX_TMPDIR: selectedRoot }, isolatedEnv: true,
                });
                expect(handle.socketDir).toBe(selectedRoot);
                await waitForFile(outFile, 2_000);
                expect(readDumpPayload(outFile).argv).toEqual(['native-client']);
                expect(runTmux(['has-session', '-t', `=${sessionName}`], {
                    env: { TMUX_TMPDIR: selectedRoot },
                }).status).toBe(0);
                expect(runTmux(['has-session', '-t', `=${sessionName}`], {
                    env: { TMUX_TMPDIR: ambientRoot },
                }).status).not.toBe(0);
                expect(await adapter.evaluateLiveness(handle)).toMatchObject({ paneAlive: true });
                await adapter.dispose(handle);
                const remainingWindows = runTmux(['list-windows', '-t', `=${sessionName}`, '-F', '#{window_id}'], {
                    env: { TMUX_TMPDIR: selectedRoot },
                });
                expect(remainingWindows.status).toBe(1);
                expect(remainingWindows.stderr).toMatch(/no server running on|can't find session:|error connecting to .+ \(no such file or directory\)/i);
                expect(handle.paneId).toMatch(/^@\d+$/);
                expect(remainingWindows.stdout.trim().split(/\r?\n/)).not.toContain(handle.paneId);
                expect(runTmux(['has-session', '-t', '=ambient-sentinel'], {
                    env: { TMUX_TMPDIR: ambientRoot },
                }).status).toBe(0);
            });
        } finally {
            for (const root of [selectedRoot, ambientRoot]) {
                runTmux(['kill-server'], { env: { TMUX_TMPDIR: root } });
            }
            await removeTmuxTempDir(ambientRoot);
            await removeTmuxTempDir(dir);
        }
    });

    it('TMUX_TMPDIR affects which tmux server commands talk to (regression: PR107 wrong-server assumptions)', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'happier-cli-tmux-it-'));
        // IMPORTANT: keep the socket path short to avoid unix domain socket length limits (common on macOS).
        // tmux will create tmux-<uid>/default within this directory.
        const tmuxTmpDir = mkdtempSync(join(tmpdir(), 'happier-cli-tmux-tmpdir-it-'));

        const utils = new TmuxUtilities('happy', { TMUX_TMPDIR: tmuxTmpDir });

        try {
            const scriptPath = writeDumpScript(dir);
            const outFile = join(dir, 'out.json');

            const sessionName = `happy-it-${process.pid}-${Date.now()}`;
            const windowName = 'tmpdir';

            const result = await withCleanTmuxClientEnv(() =>
                utils.spawnInTmux(
                    [process.execPath, scriptPath, outFile, '5000', 'tmpdir-check'],
                    { sessionName, windowName, cwd: dir },
                    {},
                ),
            );

            if (!result.success) {
                throw new Error(`spawnInTmux failed: ${result.error ?? 'unknown error'}`);
            }

            // Without TMUX_TMPDIR, a fresh tmux client should not see the isolated session.
            const defaultList = runTmux(['list-sessions']);
            expect(defaultList.stdout.includes(sessionName)).toBe(false);

            // With TMUX_TMPDIR, tmux should see our isolated session.
            const isolatedList = runTmux(['list-sessions'], { env: { TMUX_TMPDIR: tmuxTmpDir } });
            expect(isolatedList.status).toBe(0);
            expect(isolatedList.stdout.includes(sessionName)).toBe(true);

            await waitForFile(outFile, 2_000);
            const payload = readDumpPayload(outFile);
            expect(payload.argv).toEqual(['tmpdir-check']);
        } finally {
            // Kill only the isolated server identified by TMUX_TMPDIR.
            const result = runTmux(['kill-server'], { env: { TMUX_TMPDIR: tmuxTmpDir } });
            if (result.status !== 0 && process.env.DEBUG) {
                console.error('[tmux-it] Failed to kill isolated tmux server via TMUX_TMPDIR', {
                    tmuxTmpDir,
                    status: result.status,
                    stderr: result.stderr,
                    error: result.error?.message,
                });
            }
            await removeTmuxTempDir(tmuxTmpDir);
            await removeTmuxTempDir(dir);
        }
    });
});
