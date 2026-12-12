import { describe, it, expect, vi, beforeEach } from 'vitest';
import { basename, dirname, join } from 'node:path';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';
import { ChildProcess } from 'node:child_process';
import { logger } from '@/ui/logger';
import { claudeLocal } from './claudeLocal';
import { partitionClaudeSessionArgs } from './cli/partitionClaudeSessionArgs';
import { createEnvKeyScope } from '@/testkit/env/envScope';

async function withPlatform<T>(platform: NodeJS.Platform, run: () => Promise<T>): Promise<T> {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    if (!descriptor) return await run();

    Object.defineProperty(process, 'platform', { ...descriptor, value: platform });
    try {
        return await run();
    } finally {
        Object.defineProperty(process, 'platform', descriptor);
    }
}

it.each([
    { title: 'JavaScript launcher without native import evidence', platform: 'linux', executable: '/tmp/claude.js', javascript: true },
] as const)('keeps a $title exit unqualified as provider stop', async ({ platform, executable, javascript }) => {
    mockResolveClaudeCliPath.mockReturnValue(executable);
    mockIsClaudeCliJavaScriptFile.mockReturnValue(javascript);
    mockSpawn.mockReturnValue({ pid: 4242, stdio: [null, null, null, null],
        on: vi.fn((event, callback) => { if (event === 'exit') process.nextTick(() => callback(0, null)); }),
        kill: vi.fn() });
    const exits: Array<Readonly<{ providerStopped: boolean }>> = [];
    await withPlatform(platform, async () => {
        await claudeLocal({ abort: new AbortController().signal, sessionId: null, path: '/tmp',
            onSessionFound: () => {}, onProcessExit: result => { exits.push(result); } });
    });
    expect(exits).toEqual([{ providerStopped: false }]);
});

// Use vi.hoisted to ensure mock functions are available when vi.mock factory runs
const { mockSpawn, mockClaudeFindLastSession, mockResolveClaudeCliPath, mockIsClaudeCliJavaScriptFile } = vi.hoisted(() => ({
    mockSpawn: vi.fn(),
    mockClaudeFindLastSession: vi.fn(),
    mockResolveClaudeCliPath: vi.fn(),
    mockIsClaudeCliJavaScriptFile: vi.fn(),
}));

vi.mock('node:child_process', async () => {
    const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    return {
        ...actual,
        spawn: mockSpawn,
    };
});

vi.mock('@/ui/logger', () => ({
    logger: {
        debug: vi.fn(),
        infoFile: vi.fn(),
    }
}));

vi.mock('./utils/claudeFindLastSession', () => ({
    claudeFindLastSession: mockClaudeFindLastSession
}));

vi.mock('./utils/path', () => ({
    getProjectPath: vi.fn((path: string) => path)
}));

vi.mock('./utils/systemPrompt', () => ({
    getClaudeSystemPrompt: () => 'test-system-prompt',
    systemPrompt: () => 'test-system-prompt',
}));

vi.mock('./utils/resolveClaudeCliPath', () => ({
    resolveClaudeCliPath: mockResolveClaudeCliPath,
    isClaudeCliJavaScriptFile: mockIsClaudeCliJavaScriptFile,
}));

vi.mock('node:fs', async () => {
    const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
    return {
        ...actual,
        mkdirSync: vi.fn(),
        existsSync: vi.fn(() => true),
    };
});

vi.mock('./utils/claudeCheckSession', () => ({
    claudeCheckSession: vi.fn(() => true) // Always return true (session exists)
}));

describe('claudeLocal --continue handling', () => {
    let onSessionFound: (sessionId: string) => void;

    beforeEach(() => {
        mockResolveClaudeCliPath.mockReturnValue('/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js');
        mockIsClaudeCliJavaScriptFile.mockImplementation((path: unknown) => String(path ?? '').endsWith('.js'));

        // Mock spawn to resolve immediately
        mockSpawn.mockReturnValue({
            stdio: [null, null, null, null],
            on: vi.fn((event, callback) => {
                // Immediately call the 'exit' callback
                if (event === 'message') process.nextTick(() => callback({ type: 'terminal-provider-in-launcher' }));
                if (event === 'exit') {
                    process.nextTick(() => callback(0));
                }
            }),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            kill: vi.fn(),
            stdout: { on: vi.fn() },
            stderr: { on: vi.fn() },
            stdin: {
                on: vi.fn(),
                end: vi.fn()
            }
        });

        onSessionFound = vi.fn<(sessionId: string) => void>();

        // Reset mocks
        vi.clearAllMocks();
    });

    it('should convert --continue to --resume with last session ID', async () => {
        // Mock claudeFindLastSession to return a session ID
        mockClaudeFindLastSession.mockReturnValue('123e4567-e89b-12d3-a456-426614174000');

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: ['--continue'] // User wants to continue last session
        });

        // Verify spawn was called
        expect(mockSpawn).toHaveBeenCalled();

        // Get the args passed to spawn (second argument is the array)
        const spawnArgs = mockSpawn.mock.calls[0][1];

        // Should NOT contain --continue (converted to --resume)
        expect(spawnArgs).not.toContain('--continue');

        // Should NOT contain --session-id (no conflict)
        expect(spawnArgs).not.toContain('--session-id');

        // Should contain --resume with the found session ID
        expect(spawnArgs).toContain('--resume');
        expect(spawnArgs).toContain('123e4567-e89b-12d3-a456-426614174000');

        // Should notify about the session
        expect(onSessionFound).toHaveBeenCalledWith('123e4567-e89b-12d3-a456-426614174000');
    });

    it('delimits the explicit first prompt from a native resume selector and keeps literal arguments', async () => {
        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            initialPrompt: 'fix the tests',
            claudeArgs: ['--resume=123e4567-e89b-12d3-a456-426614174000', '--', '--continue'],
        });

        const spawnArgs = mockSpawn.mock.calls[0][1] as string[];
        expect(spawnArgs).not.toContain('--session-id');
        expect(spawnArgs).toContain('--resume');
        expect(spawnArgs).toContain('123e4567-e89b-12d3-a456-426614174000');
        expect(spawnArgs.slice(-2)).toEqual(['--', 'fix the tests --continue']);
        const debugMessages = JSON.stringify(vi.mocked(logger.debug).mock.calls);
        expect(debugMessages).not.toContain('fix the tests');
        expect(debugMessages).not.toContain('--continue');
        expect(onSessionFound).toHaveBeenCalledWith('123e4567-e89b-12d3-a456-426614174000');
    });

    it.each([
        { option: '--disallowedTools', first: 'Read', second: 'Bash' },
        { option: '--add-dir', first: 'src', second: 'tests' },
    ])('keeps offline Claude operands for $option', async ({ option, first, second }) => {
        const { providerArgs } = partitionClaudeSessionArgs(['claude', option, first, second]);
        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: providerArgs,
        });

        const spawnArgs = mockSpawn.mock.calls[0][1] as string[];
        expect(spawnArgs.slice(-3)).toEqual([option, first, second]);
    });

    it.each(['--add-dir', '--betas', '--file'])('preserves a legacy positional prompt after %s', async option => {
        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: [option, 'first-value', 'first message'],
            happierMcpConfigJson: '{"mcpServers":{}}',
        });

        const spawnArgs = mockSpawn.mock.calls[0][1] as string[];
        expect(spawnArgs[spawnArgs.indexOf(option) + 1]).toBe('first-value');
        expect(spawnArgs.slice(-2)).toEqual(['--', 'first message']);
    });

    it('passes one initial prompt when print mode also has a positional message', async () => {
        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            initialPrompt: 'fix',
            claudeArgs: ['-p', 'the tests'],
        });

        const spawnArgs = mockSpawn.mock.calls[0][1] as string[];
        expect(spawnArgs).toContain('-p');
        expect(spawnArgs).not.toContain('the tests');
        expect(spawnArgs.slice(-2)).toEqual(['--', 'fix the tests']);
    });

    it('clears thinking after the final Claude fetch ends while the process stays open', async () => {
        vi.useFakeTimers();
        mockResolveClaudeCliPath.mockReturnValue('/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js');
        mockIsClaudeCliJavaScriptFile.mockReturnValue(true);

        const fd3 = new PassThrough();
        const exitHandlers: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = [];
        const child = {
            pid: 4242,
            killed: false,
            stdio: [null, null, null, fd3],
            on: vi.fn((event: string, callback: (value: unknown, signal?: NodeJS.Signals | null) => void) => {
                if (event === 'message') process.nextTick(() => callback({ type: 'terminal-provider-in-launcher' }));
                if (event === 'exit') {
                    exitHandlers.push(callback);
                }
            }),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            kill: vi.fn(),
            stdout: { on: vi.fn() },
            stderr: { on: vi.fn() },
            stdin: {
                on: vi.fn(),
                end: vi.fn()
            }
        };
        mockSpawn.mockReturnValue(child);

        const thinkingEvents: boolean[] = [];
        const lifecycleGapEvents: unknown[] = [];
        try {
            const runPromise = claudeLocal({
                abort: new AbortController().signal,
                sessionId: null,
                path: '/tmp',
                onSessionFound,
                onThinkingChange: (thinking) => thinkingEvents.push(thinking),
                onLifecycleGapDetected: (event) => lifecycleGapEvents.push(event),
                claudeArgs: [],
            });

            await Promise.resolve();
            fd3.write(JSON.stringify({
                type: 'fetch-start',
                id: 1,
                hostname: 'api.anthropic.com',
                path: '/v1/messages',
                timestamp: Date.now(),
            }) + '\n');
            fd3.write(JSON.stringify({
                type: 'fetch-end',
                id: 1,
                timestamp: Date.now(),
            }) + '\n');
            await vi.advanceTimersByTimeAsync(750);

            expect(thinkingEvents).toEqual([true, false]);
            expect(lifecycleGapEvents).toEqual([
                { source: 'fd3_fetch_fallback', signal: 'fetch_start', activeFetchCount: 1 },
                { source: 'fd3_fetch_fallback', signal: 'fetch_idle_clear', activeFetchCount: 0 },
            ]);

            for (const handler of exitHandlers) {
                handler(0, null);
            }
            await runPromise;
            expect(thinkingEvents).toEqual([true, false]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps thinking active until all overlapping Claude fetches end', async () => {
        vi.useFakeTimers();
        mockResolveClaudeCliPath.mockReturnValue('/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js');
        mockIsClaudeCliJavaScriptFile.mockReturnValue(true);

        const fd3 = new PassThrough();
        const exitHandlers: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = [];
        const child = {
            pid: 4242,
            killed: false,
            stdio: [null, null, null, fd3],
            on: vi.fn((event: string, callback: (value: unknown, signal?: NodeJS.Signals | null) => void) => {
                if (event === 'message') process.nextTick(() => callback({ type: 'terminal-provider-in-launcher' }));
                if (event === 'exit') {
                    exitHandlers.push(callback);
                }
            }),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            kill: vi.fn(),
            stdout: { on: vi.fn() },
            stderr: { on: vi.fn() },
            stdin: {
                on: vi.fn(),
                end: vi.fn()
            }
        };
        mockSpawn.mockReturnValue(child);

        const thinkingEvents: boolean[] = [];
        try {
            const runPromise = claudeLocal({
                abort: new AbortController().signal,
                sessionId: null,
                path: '/tmp',
                onSessionFound,
                onThinkingChange: (thinking) => thinkingEvents.push(thinking),
                claudeArgs: [],
            });

            await Promise.resolve();
            fd3.write(JSON.stringify({ type: 'fetch-start', id: 1, timestamp: Date.now() }) + '\n');
            fd3.write(JSON.stringify({ type: 'fetch-start', id: 2, timestamp: Date.now() }) + '\n');
            fd3.write(JSON.stringify({ type: 'fetch-end', id: 1, timestamp: Date.now() }) + '\n');
            await vi.advanceTimersByTimeAsync(750);

            expect(thinkingEvents).toEqual([true]);

            fd3.write(JSON.stringify({ type: 'fetch-end', id: 2, timestamp: Date.now() }) + '\n');
            await vi.advanceTimersByTimeAsync(750);

            expect(thinkingEvents).toEqual([true, false]);

            for (const handler of exitHandlers) {
                handler(0, null);
            }
            await runPromise;
            expect(thinkingEvents).toEqual([true, false]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('inserts a "--" delimiter before positional prompts when --mcp-config is present (variadic flag)', async () => {
        const happierMcp = JSON.stringify({
            mcpServers: { happier: { command: 'node', args: ['happier-mcp.mjs'] } },
        });

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: ['Hello from QA'],
            happierMcpConfigJson: happierMcp,
        } as any);

        expect(mockSpawn).toHaveBeenCalled();
        const spawnArgs = mockSpawn.mock.calls[0][1] as string[];

        const mcpIndex = spawnArgs.indexOf('--mcp-config');
        expect(mcpIndex).toBeGreaterThan(-1);

        const promptIndex = spawnArgs.indexOf('Hello from QA');
        expect(promptIndex).toBeGreaterThan(-1);

        // Claude Code treats --mcp-config as a variadic flag and will consume subsequent
        // non-flag tokens as additional MCP configs unless we delimit positional args.
        expect(spawnArgs[promptIndex - 1]).toBe('--');
    });

    it.each([
        { flag: '--allowedTools', availableOptions: [], injectMcp: true, prompt: ['Bash'], values: ['Read'] },
        { flag: '--allowed-tools', availableOptions: [], injectMcp: true, prompt: ['Bash'], values: ['Read'] },
        { flag: '--allowedTools', availableOptions: [], injectMcp: false, prompt: [], values: ['Read', 'Bash'] },
        { flag: '--allowed-tools', availableOptions: ['--verbose'], injectMcp: false, prompt: ['Bash'], values: ['Read'] },
        { flag: '--allowedTools', availableOptions: ['--', 'literal prompt'], injectMcp: true, prompt: ['Bash', 'literal prompt'], values: ['Read'] },
    ])('preserves implicit tool operands and positional arguments ($flag, $availableOptions, MCP: $injectMcp)', async ({
        flag, availableOptions, injectMcp, prompt, values,
    }) => {
        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: [flag, 'Read', 'Bash', ...availableOptions],
            happierMcpConfigJson: injectMcp ? '{"mcpServers":{}}' : undefined,
        });

        const spawnArgs: string[] = mockSpawn.mock.calls[0][1];
        const toolOption = spawnArgs.indexOf(flag);
        expect(toolOption).toBeGreaterThanOrEqual(0);
        const forwardedValues: string[] = [];
        for (const arg of spawnArgs.slice(toolOption + 1)) {
            if (arg.startsWith('-')) break;
            forwardedValues.push(arg);
        }
        expect(forwardedValues).toEqual(values);
        if (prompt.length > 0) expect(spawnArgs.slice(-prompt.length)).toEqual(prompt);
    });

    it('injects --mcp-config through a temporary file and removes it after Claude exits', async () => {
        const mcpJson = JSON.stringify({
            mcpServers: { happier: { command: 'node', args: ['happier-mcp.mjs', '--url', 'http://127.0.0.1:1234'] } },
        });

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: [],
            happierMcpConfigJson: mcpJson,
        } as any);

        expect(mockSpawn).toHaveBeenCalled();
        const spawnArgs = mockSpawn.mock.calls[0][1];
        const idx = spawnArgs.indexOf('--mcp-config');
        expect(idx).toBeGreaterThan(-1);
        const configPath = spawnArgs[idx + 1];
        expect(configPath).not.toBe(mcpJson);
        expect(JSON.stringify(spawnArgs)).not.toContain('http://127.0.0.1:1234');
        await expect(stat(configPath)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('keeps the provider outcome when private MCP retirement fails observably', async () => {
        const underlyingSpawn = mockSpawn.getMockImplementation();
        if (!underlyingSpawn) throw new Error('Missing native process fixture');
        let configPath: string | undefined;
        // Only the native process boundary introduces an actual filesystem obstacle.
        mockSpawn.mockImplementation((command: string, args: readonly string[]) => {
            configPath = args[args.indexOf('--mcp-config') + 1];
            if (!configPath) throw new Error('Missing private native MCP argument');
            writeFileSync(join(dirname(configPath), 'unexpected-entry'), 'retained');
            return underlyingSpawn(command, args);
        });
        const sessionId = '123e4567-e89b-12d3-a456-426614174000';
        try {
            await expect(claudeLocal({
                abort: new AbortController().signal, sessionId, path: '/tmp', onSessionFound,
                happierMcpConfigJson: '{"mcpServers":{}}',
            })).resolves.toBe(sessionId);
            expect(logger.infoFile).toHaveBeenCalledWith('[claude] Private MCP configuration cleanup incomplete (claude_mcp_config_cleanup_incomplete)');
            await expect(stat(configPath!)).rejects.toMatchObject({ code: 'ENOENT' });
        } finally {
            if (configPath) rmSync(dirname(configPath), { recursive: true, force: true });
        }
    });

    it('redacts MCP config payloads from Claude argument debug logs', async () => {
        const userMcp = JSON.stringify({
            mcpServers: { user: { command: 'node', env: { USER_TOKEN: 'user-secret-token' } } },
        });
        const inlineMcp = JSON.stringify({
            mcpServers: { inline: { command: 'node', env: { INLINE_TOKEN: 'inline-secret-token' } } },
        });
        const happierMcp = JSON.stringify({
            mcpServers: { happier: { command: 'node', env: { HAPPIER_TOKEN: 'happier-secret-token' } } },
        });

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: ['--mcp-config', userMcp, `--mcp-config=${inlineMcp}`],
            happierMcpConfigJson: happierMcp,
        } as any);

        const debugMessages = vi.mocked(logger.debug).mock.calls
            .map((call) => call.map((value) => String(value)).join(' '))
            .join('\n');

        expect(debugMessages).not.toContain('user-secret-token');
        expect(debugMessages).not.toContain('inline-secret-token');
        expect(debugMessages).not.toContain('happier-secret-token');
        expect(debugMessages).toContain('[redacted-mcp-config]');
    });

    it('appends Happier --mcp-config after any user --mcp-config flags (last-wins on collisions)', async () => {
        const userMcp = JSON.stringify({
            mcpServers: { fixture: { command: 'node', args: ['server.mjs'] } },
        });
        const happierMcp = JSON.stringify({
            mcpServers: { happier: { command: 'node', args: ['happier-mcp.mjs', '--url', 'http://127.0.0.1:1234'] } },
        });

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: ['--mcp-config', userMcp],
            happierMcpConfigJson: happierMcp,
        } as any);

        expect(mockSpawn).toHaveBeenCalled();
        const spawnArgs = mockSpawn.mock.calls[0][1] as string[];
        const mcpFlags = spawnArgs
            .map((value, index) => ({ value, index }))
            .filter((entry) => entry.value === '--mcp-config')
            .map((entry) => entry.index);
        expect(mcpFlags.length).toBe(2);
        const userMcpPath = spawnArgs[mcpFlags[0]! + 1]!;
        const happierMcpPath = spawnArgs[mcpFlags[1]! + 1]!;
        expect(userMcpPath).not.toBe(userMcp);
        expect(happierMcpPath).not.toBe(happierMcp);
        expect(JSON.stringify(spawnArgs)).not.toContain('happier-mcp.mjs');
        await expect(stat(userMcpPath)).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(stat(happierMcpPath)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('keeps values attached to flag arguments before injected settings and mcp config', async () => {
        const userMcp = JSON.stringify({
            mcpServers: { fixture: { command: 'node', args: ['server.mjs'] } },
        });
        const happierMcp = JSON.stringify({
            mcpServers: { happier: { command: 'node', args: ['happier-mcp.mjs', '--url', 'http://127.0.0.1:1234'] } },
        });

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: ['--mcp-config', userMcp, '--max-turns', '3', '--strict-mcp-config', '--append-system-prompt', 'E2E_APPEND_PROMPT'],
            happierMcpConfigJson: happierMcp,
        } as any);

        expect(mockSpawn).toHaveBeenCalled();
        const spawnArgs = mockSpawn.mock.calls[0][1] as string[];
        const maxTurnsIndex = spawnArgs.indexOf('--max-turns');
        expect(maxTurnsIndex).toBeGreaterThan(-1);
        expect(spawnArgs[maxTurnsIndex + 1]).toBe('3');
        expect(spawnArgs).toContain('--strict-mcp-config');
        expect(spawnArgs).toContain('--append-system-prompt');
        expect(spawnArgs).toContain('E2E_APPEND_PROMPT');
    });

    it('treats -p as a flag-with-value so the prompt is not misclassified as a positional arg', async () => {
        const happierMcp = JSON.stringify({
            mcpServers: { happier: { command: 'node', args: ['happier-mcp.mjs', '--url', 'http://127.0.0.1:1234'] } },
        });

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: ['-p', 'HELLO_FROM_TEST'],
            happierMcpConfigJson: happierMcp,
        } as any);

        expect(mockSpawn).toHaveBeenCalled();
        const spawnArgs = mockSpawn.mock.calls[0][1] as string[];
        const idx = spawnArgs.indexOf('-p');
        expect(idx).toBeGreaterThan(-1);
        expect(spawnArgs[idx + 1]).toBe('HELLO_FROM_TEST');
        expect(spawnArgs).not.toContain('--');
    });

    it('uses the centralized system prompt text when provided', async () => {
        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: [],
            systemPromptText: 'CENTRALIZED_EFFECTIVE_PROMPT',
        });

        expect(mockSpawn).toHaveBeenCalled();
        const spawnArgs = mockSpawn.mock.calls[0][1] as string[];
        const appendIndex = spawnArgs.indexOf('--append-system-prompt');
        expect(appendIndex).toBeGreaterThan(-1);
        expect(spawnArgs[appendIndex + 1]).toBe('CENTRALIZED_EFFECTIVE_PROMPT');
        expect(spawnArgs).not.toContain('test-system-prompt');
    });


    it('falls back to the shared base prompt when a centralized prompt was not provided', async () => {
        mockSpawn.mockClear();
        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: [],
        });

        expect(mockSpawn).toHaveBeenCalled();
        const spawnArgs = mockSpawn.mock.calls[0][1] as string[];
        const appendIndex = spawnArgs.indexOf('--append-system-prompt');
        expect(appendIndex).toBeGreaterThan(-1);
        const appendText = String(spawnArgs[appendIndex + 1] ?? '');
        expect(appendText).toContain('# Session title');
        expect(appendText).toContain('test-system-prompt');
    });

    it('should spawn the Node launcher using process.execPath when running under Node', async () => {
        mockClaudeFindLastSession.mockReturnValue(null);

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: [],
        });

        expect(mockSpawn).toHaveBeenCalled();
        expect(basename(String(mockSpawn.mock.calls[0]?.[0]))).toMatch(/^node(\.exe)?$/);
    });

    it('should prefer the managed node override for JS launchers when configured', async () => {
        const previousManagedNode = process.env.HAPPIER_MANAGED_NODE_BIN;
        const overrideDir = mkdtempSync(join(tmpdir(), 'happier-claude-local-managed-node-'));
        const overridePath = join(overrideDir, process.platform === 'win32' ? 'managed-node.cmd' : 'managed-node');
        writeFileSync(overridePath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n', 'utf8');
        if (process.platform !== 'win32') chmodSync(overridePath, 0o755);
        process.env.HAPPIER_MANAGED_NODE_BIN = overridePath;
        mockClaudeFindLastSession.mockReturnValue(null);

        try {
            await claudeLocal({
                abort: new AbortController().signal,
                sessionId: null,
                path: '/tmp',
                onSessionFound,
                claudeArgs: [],
            });

            expect(mockSpawn).toHaveBeenCalled();
            expect(mockSpawn.mock.calls[0]?.[0]).toBe(overridePath);
        } finally {
            rmSync(overrideDir, { recursive: true, force: true });
            if (typeof previousManagedNode === 'string') process.env.HAPPIER_MANAGED_NODE_BIN = previousManagedNode;
            else delete process.env.HAPPIER_MANAGED_NODE_BIN;
        }
    });

    it('fails closed when the JS launcher is required but no JavaScript runtime is available', async () => {
        vi.resetModules();
        mockClaudeFindLastSession.mockReturnValue(null);
        mockResolveClaudeCliPath.mockReturnValue('/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js');
        mockIsClaudeCliJavaScriptFile.mockReturnValue(true);
        vi.doMock('@/utils/runtime', () => ({
            isBun: () => true,
        }));
        vi.doMock('@/runtime/js/ensureJavaScriptRuntimeExecutable', () => ({
            ensureJavaScriptRuntimeExecutable: async () => null,
        }));

        try {
            const { claudeLocal: runtimeResolvedClaudeLocal } = await import('./claudeLocal');

            await expect(runtimeResolvedClaudeLocal({
                abort: new AbortController().signal,
                sessionId: null,
                path: '/tmp',
                onSessionFound,
                claudeArgs: [],
            })).rejects.toThrow(/No JavaScript runtime available to execute Claude Code launcher/);

            expect(mockSpawn).not.toHaveBeenCalled();
        } finally {
            vi.doUnmock('@/runtime/js/ensureJavaScriptRuntimeExecutable');
            vi.doUnmock('@/utils/runtime');
            vi.resetModules();
        }
    });

    it('bootstraps the managed JavaScript runtime under bun when the JS launcher is required', async () => {
        vi.resetModules();
        mockClaudeFindLastSession.mockReturnValue(null);
        mockResolveClaudeCliPath.mockReturnValue('/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js');
        mockIsClaudeCliJavaScriptFile.mockReturnValue(true);
        vi.doMock('@/utils/runtime', () => ({
            isBun: () => true,
        }));
        vi.doMock('@/runtime/js/ensureJavaScriptRuntimeExecutable', () => ({
            ensureJavaScriptRuntimeExecutable: async () => '/managed/js-runtime',
        }));

        try {
            const { claudeLocal: runtimeResolvedClaudeLocal } = await import('./claudeLocal');

            await runtimeResolvedClaudeLocal({
                abort: new AbortController().signal,
                sessionId: null,
                path: '/tmp',
                onSessionFound,
                claudeArgs: [],
            });

            expect(mockSpawn).toHaveBeenCalled();
            expect(mockSpawn.mock.calls[0]?.[0]).toBe('/managed/js-runtime');
        } finally {
            vi.doUnmock('@/runtime/js/ensureJavaScriptRuntimeExecutable');
            vi.doUnmock('@/utils/runtime');
            vi.resetModules();
        }
    });

    it('allows the embedded Claude launcher path in compiled bun binaries even when fs existence checks fail', async () => {
        vi.resetModules();
        mockClaudeFindLastSession.mockReturnValue(null);
        mockResolveClaudeCliPath.mockReturnValue('/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js');
        mockIsClaudeCliJavaScriptFile.mockReturnValue(true);
        vi.doMock('@/projectPath', () => ({
            projectPath: () => '/$bunfs',
        }));
        vi.doMock('@/utils/runtime', () => ({
            isBun: () => true,
        }));
        vi.doMock('@/runtime/js/ensureJavaScriptRuntimeExecutable', () => ({
            ensureJavaScriptRuntimeExecutable: async () => '/managed/js-runtime',
        }));
        vi.doMock('node:fs', async () => {
            const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
            return {
                ...actual,
                mkdirSync: vi.fn(),
                existsSync: vi.fn(() => false),
            };
        });

        try {
            const { claudeLocal: runtimeResolvedClaudeLocal, claudeCliPath: bundledLauncherPath } = await import('./claudeLocal');

            await runtimeResolvedClaudeLocal({
                abort: new AbortController().signal,
                sessionId: null,
                path: '/tmp',
                onSessionFound,
                claudeArgs: [],
            });

            expect(bundledLauncherPath).toBe('/$bunfs/scripts/claude_local_launcher.cjs');
            expect(mockSpawn).toHaveBeenCalled();
            expect(mockSpawn.mock.calls[0]?.[0]).toBe('/managed/js-runtime');
            expect(mockSpawn.mock.calls[0]?.[1]?.[0]).toBe('/$bunfs/scripts/claude_local_launcher.cjs');
        } finally {
            vi.doUnmock('node:fs');
            vi.doUnmock('@/runtime/js/ensureJavaScriptRuntimeExecutable');
            vi.doUnmock('@/utils/runtime');
            vi.doUnmock('@/projectPath');
            vi.resetModules();
        }
    });

    it('wraps .cmd Claude shims with cmd.exe on Windows', async () => {
        mockClaudeFindLastSession.mockReturnValue(null);
        mockResolveClaudeCliPath.mockReturnValue('C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd');
        mockIsClaudeCliJavaScriptFile.mockReturnValue(false);

        await withPlatform('win32', async () => {
            await claudeLocal({
                abort: new AbortController().signal,
                sessionId: null,
                path: '/tmp',
                onSessionFound,
                claudeArgs: [],
            });
        });

        expect(mockSpawn).toHaveBeenCalled();
        const spawnCommand = mockSpawn.mock.calls[0]?.[0];
        const spawnArgs = mockSpawn.mock.calls[0]?.[1] as unknown;
        const spawnOpts = mockSpawn.mock.calls[0]?.[2] as Record<string, unknown>;

        expect(String(spawnCommand)).toMatch(/(?:^|[\\/])?cmd\.exe$/i);
        expect((spawnArgs as any)?.slice?.(0, 3)).toEqual(['/d', '/s', '/c']);
        expect(String((spawnArgs as any)?.[3])).toContain('claude.cmd');
        expect(spawnOpts.shell).not.toBe(true);
    });

    it('should create new session when --continue but no sessions exist', async () => {
        // Mock claudeFindLastSession to return null (no sessions)
        mockClaudeFindLastSession.mockReturnValue(null);

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: ['--continue']
        });

        const spawnArgs = mockSpawn.mock.calls[0][1];

        // Should contain --session-id for new session
        expect(spawnArgs).toContain('--session-id');

        // Should not contain --resume or --continue
        expect(spawnArgs).not.toContain('--resume');
        expect(spawnArgs).not.toContain('--continue');
    });

    it('should add --session-id for normal new sessions without --continue', async () => {
        mockClaudeFindLastSession.mockReturnValue(null);

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: [] // No session flags - new session
        });

        const spawnArgs = mockSpawn.mock.calls[0][1];
        expect(spawnArgs).toContain('--session-id');
        expect(spawnArgs).not.toContain('--continue');
        expect(spawnArgs).not.toContain('--resume');
    });

    it('should handle --resume with specific session ID without conflict', async () => {
        mockClaudeFindLastSession.mockReturnValue(null);

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: 'existing-session-123',
            path: '/tmp',
            onSessionFound,
            claudeArgs: [] // No --continue
        });

        const spawnArgs = mockSpawn.mock.calls[0][1];
        expect(spawnArgs).toContain('--resume');
        expect(spawnArgs).toContain('existing-session-123');
        expect(spawnArgs).not.toContain('--session-id');
    });

    it('should remove --continue from claudeArgs after conversion', async () => {
        mockClaudeFindLastSession.mockReturnValue('session-456');

        const claudeArgs = ['--continue', '--other-flag'];

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs
        });

        // Verify spawn was called without --continue (it gets converted to --resume)
        const spawnArgs = mockSpawn.mock.calls[0][1];
        expect(spawnArgs).not.toContain('--continue');
        expect(spawnArgs).toContain('--other-flag');
    });

    it('should pass --resume to Claude when no session ID provided', async () => {
        const claudeArgs = ['--resume'];

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs
        });

        // --resume should still be in spawn args (NOT extracted)
        const spawnArgs = mockSpawn.mock.calls[0][1];
        expect(spawnArgs).toContain('--resume');
        // Should NOT have auto-found session ID
        expect(spawnArgs).not.toContain('--session-id');
    });

    it.each([false, true])('preserves resumed permission flags and pool launch settings (pool %s)', async (pool) => {
        const envScope = createEnvKeyScope(['HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON', 'HAPPIER_CLAUDE_AUTO_CONTINUE_AT_USAGE_LIMIT']);
        envScope.patch({
            HAPPIER_CLAUDE_AUTO_CONTINUE_AT_USAGE_LIMIT: undefined,
            HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: pool ? JSON.stringify([{
                kind: 'group', serviceId: 'claude-subscription', groupId: 'pool',
                activeProfileId: 'work', fallbackProfileId: 'work', generation: 1,
            }]) : undefined,
        });
        const root = mkdtempSync(join(tmpdir(), 'happier-claude-local-yolo-'));
        const hookSettingsPath = join(root, 'hooks.json');
        writeFileSync(hookSettingsPath, JSON.stringify({ permissions: { allow: ['mcp__happier__change_title'] } }));

        try {
            await claudeLocal({
                abort: new AbortController().signal,
                sessionId: null,
                path: '/tmp',
                onSessionFound,
                hookSettingsPath,
                claudeArgs: ['--permission-mode=bypassPermissions', '--resume'],
            });

            const spawnArgs = mockSpawn.mock.calls[0][1] as string[];
            const resumeIndex = spawnArgs.indexOf('--resume');
            const permissionIndex = spawnArgs.indexOf('--permission-mode');
            const settingsIndex = spawnArgs.indexOf('--settings');

            expect(spawnArgs).not.toContain('--permission-mode=bypassPermissions');
            expect(resumeIndex).toBeGreaterThan(-1);
            expect(permissionIndex).toBeGreaterThan(-1);
            expect(permissionIndex).toBeGreaterThan(resumeIndex);
            expect(spawnArgs[permissionIndex + 1]).toBe('bypassPermissions');
            expect(settingsIndex).toBeGreaterThan(-1);
            expect(spawnArgs[settingsIndex + 1]).toBe(hookSettingsPath.replace(/\.json$/, '.overlay.json'));
            expect(JSON.parse(readFileSync(spawnArgs[settingsIndex + 1]!, 'utf8'))).toEqual({
                permissions: { allow: ['mcp__happier__change_title'] },
                skipDangerousModePermissionPrompt: true,
                ...(pool ? { autoContinueAtUsageLimit: false } : {}),
            });
            expect(JSON.parse(readFileSync(hookSettingsPath, 'utf8'))).not.toHaveProperty('skipDangerousModePermissionPrompt');
        } finally {
            envScope.restore();
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('does not let bare --resume consume a following permission flag', async () => {
        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            hookPluginDir: '/tmp/hook-plugin',
            hookSettingsPath: '/tmp/hooks.json',
            claudeArgs: ['--resume', '--permission-mode', 'bypassPermissions'],
        });

        const spawnArgs = mockSpawn.mock.calls[0][1] as string[];
        const permissionIndexes = spawnArgs
            .map((arg, index) => arg === '--permission-mode' ? index : -1)
            .filter((index) => index >= 0);

        expect(permissionIndexes).toHaveLength(1);
        expect(spawnArgs[permissionIndexes[0]! + 1]).toBe('bypassPermissions');
        expect(spawnArgs.indexOf('--resume')).toBeLessThan(permissionIndexes[0]!);
        expect(spawnArgs.slice(spawnArgs.indexOf('--plugin-dir'), spawnArgs.indexOf('--plugin-dir') + 2)).toEqual([
            '--plugin-dir',
            '/tmp/hook-plugin',
        ]);
    });

    it('normalizes --dangerously-skip-permissions so resumed launches keep --resume before the permission flag', async () => {
        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            hookSettingsPath: '/tmp/hooks.json',
            claudeArgs: ['--dangerously-skip-permissions', '--resume'],
        });

        const spawnArgs = mockSpawn.mock.calls[0][1] as string[];
        const resumeIndex = spawnArgs.indexOf('--resume');
        const permissionIndex = spawnArgs.indexOf('--permission-mode');

        expect(spawnArgs).not.toContain('--dangerously-skip-permissions');
        expect(resumeIndex).toBeGreaterThan(-1);
        expect(permissionIndex).toBeGreaterThan(-1);
        expect(permissionIndex).toBeGreaterThan(resumeIndex);
        expect(spawnArgs[permissionIndex + 1]).toBe('bypassPermissions');
    });

    it('should extract and use --resume <id> when session ID is provided', async () => {
        mockClaudeFindLastSession.mockReturnValue(null);
        const claudeArgs = ['--resume', 'abc-123-def'];

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs
        });

        // Should use provided ID in spawn args
        const spawnArgs = mockSpawn.mock.calls[0][1];
        expect(spawnArgs).toContain('--resume');
        expect(spawnArgs).toContain('abc-123-def');
        // Should NOT add --session-id (resume takes precedence)
        expect(spawnArgs).not.toContain('--session-id');
        // Should notify about the session being resumed
        expect(onSessionFound).toHaveBeenCalledWith('abc-123-def');
    });

    it('should handle -r short flag same as --resume', async () => {
        const claudeArgs = ['-r'];

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs
        });

        const spawnArgs = mockSpawn.mock.calls[0][1];
        expect(spawnArgs).toContain('-r');
    });

    it('should preserve --continue in hook mode (do not convert using local heuristics)', async () => {
        mockClaudeFindLastSession.mockReturnValue('should-not-be-used');

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: ['--continue'],
            hookSettingsPath: '/tmp/hooks.json',
        });

        const spawnArgs = mockSpawn.mock.calls[0][1];

        // RED: current implementation strips --continue and may try to convert it.
        expect(spawnArgs).toContain('--continue');
        expect(spawnArgs).not.toContain('--resume');
        expect(spawnArgs).not.toContain('--session-id');
        expect(onSessionFound).not.toHaveBeenCalled();
    });

    it('should preserve --session-id in hook mode (Claude should control session ID)', async () => {
        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: ['--session-id', '123e4567-e89b-12d3-a456-426614174999'],
            hookSettingsPath: '/tmp/hooks.json',
        });

        const spawnArgs = mockSpawn.mock.calls[0][1];

        // RED: current implementation extracts --session-id and ignores it in hook mode.
        expect(spawnArgs).toContain('--session-id');
        expect(spawnArgs).toContain('123e4567-e89b-12d3-a456-426614174999');
        expect(onSessionFound).not.toHaveBeenCalled();
    });

    it.each([
        { code: 143, signal: null },
        { code: null, signal: 'SIGINT' as NodeJS.Signals },
    ])(
        'accepts the local child exit $code/$signal after graceful abort',
        async (termination) => {
        const controller = new AbortController();

        let exitCallback: ((code: number | null, signal: NodeJS.Signals | null) => void) | null = null;
        let markSpawnReady = () => {};
        const spawnReady = new Promise<void>(resolve => { markSpawnReady = resolve; });
        const kill = vi.fn((signal?: NodeJS.Signals) => {
            if (signal === 'SIGINT') {
                process.nextTick(() => exitCallback?.(termination.code, termination.signal));
            }
            return true;
        });

        mockSpawn.mockReturnValueOnce({
            pid: 4242,
            killed: false,
            stdio: [null, null, null, null],
            on: vi.fn((event, callback) => {
                if (event === 'message') process.nextTick(() => callback({ type: 'terminal-provider-in-launcher' }));
                if (event === 'exit') {
                    exitCallback = callback;
                    markSpawnReady();
                }
            }),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            kill,
            stdout: { on: vi.fn() },
            stderr: { on: vi.fn() },
            stdin: {
                on: vi.fn(),
                end: vi.fn(),
            },
        });

        const promise = claudeLocal({
            abort: controller.signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: [],
        });

        await spawnReady;
        controller.abort();

        await expect(promise).resolves.toBeTruthy();
        expect(kill).toHaveBeenCalledWith('SIGINT');
        },
        2000,
    );

    it('escalates Abort when the child accepts a signal without exiting', async () => {
        vi.useFakeTimers();
        mockResolveClaudeCliPath.mockReturnValue(process.execPath);
        const controller = new AbortController();
        const child = new ChildProcess();
        Object.defineProperty(child, 'pid', { value: 4242 });
        const kill = vi.spyOn(child, 'kill').mockImplementation(signal => {
            // Node records successful signal delivery even while the child is alive.
            Object.defineProperty(child, 'killed', { value: true, configurable: true });
            if (signal === 'SIGKILL') child.emit('exit', null, signal);
            return true;
        });
        let spawnReady = () => {};
        const spawned = new Promise<void>(resolve => { spawnReady = resolve; });
        mockSpawn.mockImplementationOnce(() => {
            spawnReady();
            return child;
        });
        const run = claudeLocal({ abort: controller.signal, sessionId: null, path: '/tmp', onSessionFound });

        try {
            await spawned;
            controller.abort();
            await vi.runAllTimersAsync();
            const firstSignal = process.platform === 'win32' ? 'SIGTERM' : 'SIGINT';
            expect(kill.mock.calls.map(([signal]) => signal)).toEqual([firstSignal, 'SIGTERM', 'SIGKILL']);
            await expect(run).resolves.toBeTruthy();
        } finally {
            if (!kill.mock.calls.some(([signal]) => signal === 'SIGKILL')) child.emit('exit', 0, null);
            await run.catch(() => {});
            vi.useRealTimers();
        }
    });

    it('places positional prompts after flags (so Claude can parse flags correctly)', async () => {
        mockClaudeFindLastSession.mockReturnValue(null);

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            hookSettingsPath: '/tmp/settings.json',
            claudeArgs: ['--verbose', 'fix the bug in main.ts', '--model', 'opus'],
        });

        expect(mockSpawn).toHaveBeenCalled();
        const spawnArgs = mockSpawn.mock.calls[0][1] as string[];

        const settingsIndex = spawnArgs.indexOf('--settings');
        const modelIndex = spawnArgs.indexOf('--model');
        const promptIndex = spawnArgs.indexOf('fix the bug in main.ts');
        expect(settingsIndex).toBeGreaterThan(-1);
        expect(modelIndex).toBeGreaterThan(-1);
        expect(promptIndex).toBeGreaterThan(-1);

        // Prompt must be after all flags (including --settings).
        expect(promptIndex).toBeGreaterThan(settingsIndex + 1);
        expect(promptIndex).toBeGreaterThan(modelIndex + 1);
    });

    it('preserves Claude --name value before injected hook plugin args', async () => {
        mockClaudeFindLastSession.mockReturnValue(null);

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            hookPluginDir: '/tmp/hook-plugin',
            hookSettingsPath: '/tmp/settings.json',
            claudeArgs: ['--name', 'D8 CLI startup fix', 'D8_CLI_STARTUP_FIX prompt'],
        });

        expect(mockSpawn).toHaveBeenCalled();
        const spawnArgs = mockSpawn.mock.calls[0][1] as string[];

        const nameIndex = spawnArgs.indexOf('--name');
        const pluginIndex = spawnArgs.indexOf('--plugin-dir');
        const promptIndex = spawnArgs.indexOf('D8_CLI_STARTUP_FIX prompt');
        expect(nameIndex).toBeGreaterThan(-1);
        expect(spawnArgs[nameIndex + 1]).toBe('D8 CLI startup fix');
        expect(pluginIndex).toBeGreaterThan(-1);
        expect(spawnArgs[pluginIndex + 1]).toBe('/tmp/hook-plugin');
        expect(promptIndex).toBeGreaterThan(pluginIndex + 1);
    });

    it('treats --effort as a flag with a value (so the effort value is not mis-parsed as the prompt)', async () => {
        mockClaudeFindLastSession.mockReturnValue(null);

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            hookSettingsPath: '/tmp/settings.json',
            claudeArgs: ['--effort', 'high', 'fix the bug in main.ts'],
        });

        expect(mockSpawn).toHaveBeenCalled();
        const spawnArgs = mockSpawn.mock.calls[0][1] as string[];

        const effortIndex = spawnArgs.indexOf('--effort');
        const effortValueIndex = effortIndex === -1 ? -1 : effortIndex + 1;
        expect(effortIndex).toBeGreaterThan(-1);
        expect(spawnArgs[effortValueIndex]).toBe('high');

        const promptIndex = spawnArgs.indexOf('fix the bug in main.ts');
        expect(promptIndex).toBeGreaterThan(-1);
        expect(promptIndex).toBeGreaterThan(effortValueIndex);
    });
});

describe('claudeLocal launcher selection', () => {
    let onSessionFound: (sessionId: string) => void;

    beforeEach(() => {
        // Mock spawn to resolve immediately
        mockSpawn.mockReturnValue({
            stdio: [null, null, null, null],
            on: vi.fn((event, callback) => {
                if (event === 'message') process.nextTick(() => callback({ type: 'terminal-provider-in-launcher' }));
                if (event === 'exit') {
                    process.nextTick(() => callback(0));
                }
            }),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            kill: vi.fn(),
            stdout: { on: vi.fn() },
            stderr: { on: vi.fn() },
            stdin: {
                on: vi.fn(),
                end: vi.fn(),
            },
        });

        onSessionFound = vi.fn<(sessionId: string) => void>();

        vi.clearAllMocks();
    });

    it('spawns Claude directly when resolved CLI path is a binary', async () => {
        mockResolveClaudeCliPath.mockReturnValue('/opt/homebrew/bin/claude');
        mockIsClaudeCliJavaScriptFile.mockReturnValue(false);

        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: [],
        });

        expect(mockSpawn).toHaveBeenCalled();
        expect(mockSpawn.mock.calls[0][0]).toBe('/opt/homebrew/bin/claude');
        const spawnArgs = mockSpawn.mock.calls[0][1];
        expect(spawnArgs).not.toContain('claude_local_launcher.cjs');
    });

    it('spawns the node launcher when resolved CLI path is a JS file, and passes the resolved path via env', async () => {
        mockResolveClaudeCliPath.mockReturnValue('/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js');
        mockIsClaudeCliJavaScriptFile.mockReturnValue(true);

        const originalHappierClaudePath = process.env.HAPPIER_CLAUDE_PATH;
        const originalHappyClaudePath = process.env.HAPPY_CLAUDE_PATH;
        delete process.env.HAPPIER_CLAUDE_PATH;
        delete process.env.HAPPY_CLAUDE_PATH;

        try {
            await claudeLocal({
                abort: new AbortController().signal,
                sessionId: null,
                path: '/tmp',
                onSessionFound,
                claudeArgs: [],
            });
        } finally {
            if (typeof originalHappierClaudePath === 'string') {
                process.env.HAPPIER_CLAUDE_PATH = originalHappierClaudePath;
            } else {
                delete process.env.HAPPIER_CLAUDE_PATH;
            }
            if (typeof originalHappyClaudePath === 'string') {
                process.env.HAPPY_CLAUDE_PATH = originalHappyClaudePath;
            } else {
                delete process.env.HAPPY_CLAUDE_PATH;
            }
        }

        expect(mockSpawn).toHaveBeenCalled();
        expect(basename(String(mockSpawn.mock.calls[0][0]))).toMatch(/^node(\.exe)?$/);
        const spawnArgs = mockSpawn.mock.calls[0][1];
        expect(spawnArgs[0]).toMatch(/claude_local_launcher\.cjs$/);

        const spawnOpts = mockSpawn.mock.calls[0][2];
        expect(spawnOpts?.env?.HAPPIER_CLAUDE_PATH).toBe('/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js');
        expect(spawnOpts?.env?.DISABLE_AUTOUPDATER).toBe('1');
    });

    it.each([undefined, 'happier'] as const)('strips parent session markers and honors child entrypoint %s', async (entrypoint) => {
        const prevClaudeCode = process.env.CLAUDECODE;
        const prevEntrypoint = process.env.CLAUDE_CODE_ENTRYPOINT;
        process.env.CLAUDECODE = '1';
        process.env.CLAUDE_CODE_ENTRYPOINT = 'parent';

        try {
            await claudeLocal({
                abort: new AbortController().signal,
                sessionId: null,
                path: '/tmp',
                onSessionFound,
                claudeArgs: [],
                envOverlay: entrypoint ? { CLAUDE_CODE_ENTRYPOINT: entrypoint } : undefined,
            });

            expect(mockSpawn).toHaveBeenCalled();
            const spawnOpts = mockSpawn.mock.calls[0][2];
            expect(spawnOpts?.env?.CLAUDECODE).toBeUndefined();
            expect(spawnOpts?.env?.CLAUDE_CODE_ENTRYPOINT).toBe(entrypoint);
        } finally {
            if (typeof prevClaudeCode === 'string') process.env.CLAUDECODE = prevClaudeCode;
            else delete process.env.CLAUDECODE;
            if (typeof prevEntrypoint === 'string') process.env.CLAUDE_CODE_ENTRYPOINT = prevEntrypoint;
            else delete process.env.CLAUDE_CODE_ENTRYPOINT;
        }
    });

    it('does not forward HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON into the spawned Claude process environment', async () => {
        const prev = process.env.HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON;
        process.env.HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON = JSON.stringify(['GITHUB_TOKEN']);

        try {
            await claudeLocal({
                abort: new AbortController().signal,
                sessionId: null,
                path: '/tmp',
                onSessionFound,
                claudeArgs: [],
            });

            expect(mockSpawn).toHaveBeenCalled();
            const spawnOpts = mockSpawn.mock.calls[0][2];
            expect(spawnOpts?.env?.HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON).toBeUndefined();
        } finally {
            if (typeof prev === 'string') process.env.HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON = prev;
            else delete process.env.HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON;
        }
    });

    it('does not forward Claude OAuth refresh material into the spawned Claude process environment', async () => {
        const originals = {
            refreshToken: process.env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN,
            scopes: process.env.CLAUDE_CODE_OAUTH_SCOPES,
        };
        process.env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN = 'refresh-secret';
        process.env.CLAUDE_CODE_OAUTH_SCOPES = 'user:inference';

        try {
            await claudeLocal({
                abort: new AbortController().signal,
                sessionId: null,
                path: '/tmp',
                onSessionFound,
                claudeArgs: [],
                envOverlay: {
                    CLAUDE_CODE_OAUTH_REFRESH_TOKEN: 'overlay-refresh-secret',
                    CLAUDE_CODE_OAUTH_SCOPES: 'overlay-scope',
                },
            } as any);

            expect(mockSpawn).toHaveBeenCalled();
            const spawnOpts = mockSpawn.mock.calls[0][2];
            expect(spawnOpts?.env?.CLAUDE_CODE_OAUTH_REFRESH_TOKEN).toBeUndefined();
            expect(spawnOpts?.env?.CLAUDE_CODE_OAUTH_SCOPES).toBeUndefined();
        } finally {
            if (typeof originals.refreshToken === 'string') {
                process.env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN = originals.refreshToken;
            } else {
                delete process.env.CLAUDE_CODE_OAUTH_REFRESH_TOKEN;
            }
            if (typeof originals.scopes === 'string') {
                process.env.CLAUDE_CODE_OAUTH_SCOPES = originals.scopes;
            } else {
                delete process.env.CLAUDE_CODE_OAUTH_SCOPES;
            }
        }
    });

    it('merges envOverlay into the spawned process environment', async () => {
        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: [],
            envOverlay: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' },
        } as any);

        expect(mockSpawn).toHaveBeenCalled();
        const spawnOpts = mockSpawn.mock.calls[0][2];
        expect(spawnOpts?.env?.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS).toBe('1');
    });

    it.each(['', 'offline-local-session'])('does not inherit an outer Happier session id for unusable managed id %j', async (happierSessionId: string) => {
        const previousSessionId = process.env.HAPPIER_SESSION_ID;
        process.env.HAPPIER_SESSION_ID = 'outer-session';

        try {
            await claudeLocal({
                abort: new AbortController().signal,
                sessionId: null,
                path: '/tmp',
                onSessionFound,
                claudeArgs: [],
                happierSessionId,
                envOverlay: { HAPPIER_SESSION_ID: 'overlay-session' },
            });

            expect(mockSpawn).toHaveBeenCalled();
            const spawnOpts = mockSpawn.mock.calls[0][2];
            expect(spawnOpts?.env).not.toHaveProperty('HAPPIER_SESSION_ID');
        } finally {
            if (previousSessionId === undefined) {
                delete process.env.HAPPIER_SESSION_ID;
            } else {
                process.env.HAPPIER_SESSION_ID = previousSessionId;
            }
        }
    });

    it('binds a usable managed Happier session id at the Claude child-process boundary', async () => {
        await claudeLocal({
            abort: new AbortController().signal,
            sessionId: null,
            path: '/tmp',
            onSessionFound,
            claudeArgs: [],
            happierSessionId: 'managed-session-1',
            envOverlay: { HAPPIER_SESSION_ID: 'overlay-session' },
        });

        expect(mockSpawn).toHaveBeenCalled();
        const spawnOpts = mockSpawn.mock.calls[0][2];
        expect(spawnOpts?.env?.HAPPIER_SESSION_ID).toBe('managed-session-1');
    });

    it('publishes the resolved Claude config dir override to spawned Claude processes', async () => {
        const previousClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR;
        const previousHappierClaudeConfigDir = process.env.HAPPIER_CLAUDE_CONFIG_DIR;
        const claudeConfigDir = join(mkdtempSync(join(tmpdir(), 'happier-claude-local-config-')), '.claude');

        delete process.env.CLAUDE_CONFIG_DIR;
        process.env.HAPPIER_CLAUDE_CONFIG_DIR = claudeConfigDir;

        try {
            await claudeLocal({
                abort: new AbortController().signal,
                sessionId: null,
                path: '/tmp',
                onSessionFound,
                claudeArgs: [],
            });

            expect(mockSpawn).toHaveBeenCalled();
            const spawnOpts = mockSpawn.mock.calls[0][2];
            expect(spawnOpts?.env?.CLAUDE_CONFIG_DIR).toBe(claudeConfigDir);
            expect(spawnOpts?.env?.HAPPIER_CLAUDE_CONFIG_DIR).toBe(claudeConfigDir);
        } finally {
            if (previousClaudeConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
            else process.env.CLAUDE_CONFIG_DIR = previousClaudeConfigDir;
            if (previousHappierClaudeConfigDir === undefined) delete process.env.HAPPIER_CLAUDE_CONFIG_DIR;
            else process.env.HAPPIER_CLAUDE_CONFIG_DIR = previousHappierClaudeConfigDir;
            rmSync(dirname(claudeConfigDir), { recursive: true, force: true });
        }
    });
});
