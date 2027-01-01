import { describe, expect, it, onTestFinished } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
    ExecService,
    PluginExecSpawnRequest,
} from '@happier-dev/plugin-sdk/exec';

import {
    probeClaudeInstalledSupportRaw,
    probeClaudeSupportsEffortRaw,
    probeClaudeSupportsStartupInstructionsRaw,
    probeClaudeSupportsSystemPromptSnapshotOffRaw,
} from './models.js';
import { createClaudeNativeRuntime } from '../runtime/nativeRuntime.js';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';

/** One installed-support probe set: help and two hidden-flag parse probes. */
const PROBE_SPAWNS_PER_BINARY = 3;

type ExecRunFixtureOutput = Readonly<{
    exitCode?: number | null;
    requestedBy?: 'none' | 'timeout';
    stdout?: string;
    stderr?: string;
}>;

function createExecRunFixture(params: ExecRunFixtureOutput & Readonly<{
    executablePath?: string;
    /** Per-argv output of the installed binary; defaults to the shared output for every argv. */
    respond?: (args: readonly string[]) => ExecRunFixtureOutput;
}> = {}) {
    const runs: Array<Readonly<{
        input: PluginExecSpawnRequest & { timeoutMs?: number };
        options: { signal?: AbortSignal } | undefined;
    }>> = [];
    const executable = { kind: 'systemTool' as const, id: 'claude-cli' };
    const executablePath = params.executablePath ?? '/managed/claude';
    const exec = {
        readEnvironment: () => ({}),
        systemTools: {
            resolve: async () => ({ executable, executablePath }),
        },
        run: async (input, options) => {
            runs.push({ input, options });
            await new Promise((resolve) => { setTimeout(resolve, 0); });
            const output = params.respond?.(input.args ?? []) ?? params;
            return {
                termination: {
                    observed: { kind: 'exit' as const, exitCode: output.exitCode ?? 0 },
                    requestedBy: { kind: output.requestedBy ?? 'none' },
                },
                stdout: new TextEncoder().encode(output.stdout ?? ''),
                stderr: new TextEncoder().encode(output.stderr ?? ''),
                stdoutTruncated: false,
                stderrTruncated: false,
            };
        },
        spawn: async () => {
            throw new Error('spawn should not be used for Claude model preflight');
        },
        clients: {
            spawn: async () => { throw new Error('protocol clients should not be used'); },
            connectJsonRpc: async () => { throw new Error('protocol connections should not be used'); },
        },
        agentCli: { checkReadiness: async () => { throw new Error('agent CLI readiness should not be used'); } },
    } satisfies ExecService;
    return { exec, runs };
}

/** The installed binary is the boundary whose stat identity keys the held help fact. */
async function writeInstalledClaude(contents = '#!/bin/sh\n'): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'happier-claude-help-'));
    onTestFinished(async () => await rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'claude');
    await writeFile(path, contents);
    return path;
}

describe('probeClaudeSupportsEffortRaw', () => {
    it('detects the hidden snapshot-off and instruction-file flags that installed Claude omits from --help', async () => {
        // Output recorded from Claude Code 2.1.318 and 2.1.325: both flags work but neither is listed in --help.
        const installedClaude = (args: readonly string[]): ExecRunFixtureOutput => {
            if (args[0] === '--system-prompt-snapshot') {
                return { exitCode: 1, stderr: "error: option '--system-prompt-snapshot <on|off>' argument 'happier-probe' is invalid. Allowed choices are on, off.\n" };
            }
            if (args[0] === '--append-system-prompt-file') {
                return { exitCode: 1, stderr: "error: option '--append-system-prompt-file <file>' argument missing\n" };
            }
            return { stdout: '  --append-system-prompt <prompt>\n  --effort <level>\n' };
        };
        // A Claude without the flags prints its version for --version and rejects the unknown option.
        const legacyClaude = (args: readonly string[]): ExecRunFixtureOutput => {
            if (args.includes('--version')) return { stdout: '2.1.200 (Claude Code)\n' };
            if (args[0] === '--append-system-prompt-file') {
                return { exitCode: 1, stderr: "error: unknown option '--append-system-prompt-file'\n" };
            }
            return { stdout: '  --append-system-prompt <prompt>\n' };
        };
        for (const [executablePath, respond, supported] of [
            ['/managed/hidden-flags/claude', installedClaude, true],
            ['/managed/hidden-flags-legacy/claude', legacyClaude, false],
        ] as const) {
            const fixture = createExecRunFixture({ executablePath, respond });
            const input = { exec: fixture.exec, cwd: '/workspace', timeoutMs: 2_500 };
            await expect(Promise.all([
                probeClaudeSupportsSystemPromptSnapshotOffRaw(input),
                probeClaudeSupportsStartupInstructionsRaw(input),
            ])).resolves.toEqual([supported, supported]);
        }
    });
    it('requires both installed file transport and snapshot-off to apply a plan on resume', async () => {
        for (const [index, stdout] of [
            '--append-system-prompt-file <path>\n--system-prompt-snapshot <on|off>',
            '--append-system-prompt-file <path>',
            '--system-prompt-snapshot <on|off>',
        ].entries()) {
            const fixture = createExecRunFixture({ stdout, executablePath: `/managed/startup-${index}/claude` });
            const runtime = createClaudeNativeRuntime({
                openSession: async () => { throw new Error('native-effect'); },
            });
            // Exec is the installed-binary boundary; no Agent is started by this fixture.
            const opening = runtime.sessions!.open({
                kind: 'resume', sessionId: 'installed-startup', providerSessionId: 'native-1', cwd: '/workspace',
                startupInstructions: { v: 1, id: 'test.plan', revision: 1, instructions: 'Full plan' },
            }, { services: { exec: fixture.exec } } as unknown as AgentSessionRuntimeContext);
            if (index === 0) await expect(opening).rejects.toThrow('native-effect');
            else await expect(opening).rejects.toMatchObject({ code: 'agent_session_startup_instructions_unsupported' });
        }
    });
    it('shares the installed help probe for effort and snapshot-off support and fails closed', async () => {
        const supported = createExecRunFixture({
            stdout: '  --effort <level>\n  --system-prompt-snapshot <on|off>',
            executablePath: '/managed/snapshot-supported/claude',
        });
        const unsupported = createExecRunFixture({
            stdout: 'Claude Code help',
            executablePath: '/managed/snapshot-unsupported/claude',
        });
        const failed = createExecRunFixture({
            exitCode: 2,
            stdout: '--system-prompt-snapshot <on|off>',
            executablePath: '/managed/snapshot-failed/claude',
        });
        const input = { exec: supported.exec, cwd: '/workspace', timeoutMs: 2_500 };
        await expect(Promise.all([
            probeClaudeSupportsEffortRaw(input),
            probeClaudeSupportsSystemPromptSnapshotOffRaw(input),
        ])).resolves.toEqual([true, true]);
        expect(supported.runs).toHaveLength(PROBE_SPAWNS_PER_BINARY);
        for (const fixture of [unsupported, failed]) {
            await expect(probeClaudeSupportsSystemPromptSnapshotOffRaw({
                exec: fixture.exec, cwd: '/workspace', timeoutMs: 2_500,
            })).resolves.toBe(false);
        }
    });

    it('distinguishes a CLI without effort from a probe with no answer', async () => {
        const supported = createExecRunFixture({
            stdout: '  --effort <level>',
            executablePath: '/managed/effort/claude',
        });
        const unsupported = createExecRunFixture({
            stdout: 'Claude Code help',
            executablePath: '/managed/legacy/claude',
        });
        const failed = createExecRunFixture({
            exitCode: 2,
            stderr: 'bad install',
            executablePath: '/managed/broken/claude',
        });
        const timedOut = createExecRunFixture({
            executablePath: '/managed/timed-out/claude',
            respond: (args) => args[0] === '--help'
                ? { requestedBy: 'timeout', stdout: '--effort <level> --system-prompt-snapshot <on|off> --append-system-prompt-file <path>' }
                : {},
        });

        await expect(probeClaudeSupportsEffortRaw({
            exec: supported.exec,
            cwd: '/workspace',
            timeoutMs: 2_500,
            env: {
                CI: '0',
                ANTHROPIC_API_KEY: 'sk-test',
                ANTHROPIC_AUTH_TOKEN: undefined,
            },
        })).resolves.toBe(true);
        await expect(probeClaudeSupportsEffortRaw({
            exec: unsupported.exec,
            cwd: '/workspace',
            timeoutMs: 2_500,
        })).resolves.toBe(false);
        for (const fixture of [failed, timedOut]) {
            await expect(probeClaudeInstalledSupportRaw({
                exec: fixture.exec,
                cwd: '/workspace',
                timeoutMs: 2_500,
            })).resolves.toEqual({
                supportsEffort: null,
                supportsSystemPromptSnapshotOff: false,
                supportsStartupInstructions: false,
            });
        }

        expect(supported.runs).toEqual([
            ['--help'],
            ['--system-prompt-snapshot', 'happier-probe', '--version'],
            ['--append-system-prompt-file'],
        ].map((args) => ({
            input: {
                executable: { kind: 'systemTool', id: 'claude-cli' },
                args,
                cwd: { root: 'workspace', relativePath: '' },
                env: {
                    CI: '1',
                    ANTHROPIC_API_KEY: 'sk-test',
                },
                maxStderrBytes: 262_144,
                maxStdoutBytes: 262_144,
                timeoutMs: 2_500,
            },
            options: undefined,
        })));
    });

    it('collapses concurrent and repeated probes of one Claude CLI into a single probe set', async () => {
        const fixture = createExecRunFixture({
            stdout: '  --effort <level>',
            executablePath: await writeInstalledClaude(),
        });
        const probe = async () => await probeClaudeSupportsEffortRaw({
            exec: fixture.exec,
            cwd: '/workspace',
            timeoutMs: 2_500,
        });

        const concurrent = await Promise.all([probe(), probe(), probe(), probe(), probe()]);
        const repeated = await probe();

        expect(concurrent).toEqual([true, true, true, true, true]);
        expect(repeated).toBe(true);
        expect(fixture.runs).toHaveLength(PROBE_SPAWNS_PER_BINARY);
    });

    it('holds the help fact per installed binary until its stat identity changes, with no expiry', async () => {
        const installed = await writeInstalledClaude();
        const other = await writeInstalledClaude();
        const upgraded = createExecRunFixture({ stdout: '  --effort <level>', executablePath: installed });
        const legacy = createExecRunFixture({ stdout: 'Claude Code help', executablePath: other });
        const probe = async (fixture: { exec: ExecService }) => await probeClaudeSupportsEffortRaw({
            exec: fixture.exec,
            cwd: '/workspace',
            timeoutMs: 2_500,
        });

        await expect(probe(upgraded)).resolves.toBe(true);
        await expect(probe(legacy)).resolves.toBe(false);
        expect(upgraded.runs).toHaveLength(PROBE_SPAWNS_PER_BINARY);
        expect(legacy.runs).toHaveLength(PROBE_SPAWNS_PER_BINARY);

        await expect(probe(upgraded)).resolves.toBe(true);
        expect(upgraded.runs).toHaveLength(PROBE_SPAWNS_PER_BINARY);

        // Replacing the binary at the same path is observed once.
        await writeFile(installed, '#!/bin/sh\n# updated\n');
        await expect(probe(upgraded)).resolves.toBe(true);
        await expect(probe(upgraded)).resolves.toBe(true);
        expect(upgraded.runs).toHaveLength(2 * PROBE_SPAWNS_PER_BINARY);
    });
});
