import { mkdtemp, readFile, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createBundledTerminalLauncher } from '@/testkit/process/terminalLauncher';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { ChildProcess } from 'node:child_process';

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { SessionMetadataTuplePatchV1Schema, V2SessionByIdResponseSchema } from '@happier-dev/protocol';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

const inventory = vi.hoisted(() => ({ socketPath: '', inheritedSpawns: 0, startedServers: [] as string[],
    tmuxEnabled: false, tmuxSessions: new Map<string, string>(), tmuxLaunchScripts: [] as string[],
    agentManager: null as { socketPath: string; live: boolean; command?: string; specPath?: string } | null }));
// Observe the actual one-shot file handed to the external tmux server. The
// prepared owner, native finalizer, adapter and shell-command producer stay real.
vi.mock('node:fs/promises', async original => {
    const fs = await original<typeof import('node:fs/promises')>();
    return { ...fs, writeFile: async (...args: Parameters<typeof fs.writeFile>) => {
        await fs.writeFile(...args);
        if (inventory.agentManager && /\/happier-terminal-launch-[^/]+\/launch\.json$/.test(String(args[0]))) {
            inventory.agentManager.specPath = String(args[0]);
        }
        if (/[/\\]tmux-window-[^/\\]+[/\\]launch\.sh$/.test(String(args[0])) && typeof args[1] === 'string') {
            inventory.tmuxLaunchScripts.push(args[1]);
        }
    } };
});
const sessionTransport = vi.hoisted(() => ({ io: vi.fn() }));
vi.mock('socket.io-client', async original => ({ ...await original<typeof import('socket.io-client')>(), io: sessionTransport.io }));
vi.mock('@/persistence', async original => ({ ...await original<typeof import('@/persistence')>(), readStoredCredentials: async () => null }));
// Only executable inventory and child spawning are substituted; sockets, adapters,
// current-pane verification, and attachment persistence use their real owners.
vi.mock('node:child_process', async (importOriginal) => {
    const { EventEmitter } = await import('node:events');
    const { PassThrough } = await import('node:stream');
    return {
        ...await importOriginal<typeof import('node:child_process')>(),
        spawn: vi.fn((_command: string, args: readonly string[], options: { stdio?: unknown }) => {
            if (_command === 'tmux' && inventory.tmuxEnabled) {
                const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(),
                    stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
                setImmediate(() => {
                    const commandIndex = args[0] === '-u' ? 1 : 0;
                    const command = args[commandIndex] === '-S' ? args[commandIndex + 2] : args[commandIndex];
                    let output = '';
                    let error = '';
                    if (command === 'new-session') {
                        const name = args[args.indexOf('-s') + 1]!;
                        if (inventory.tmuxSessions.has(name)) error = `duplicate session: ${name}`;
                        else {
                            const id = `@${inventory.tmuxSessions.size + 1}`;
                            inventory.tmuxSessions.set(name, id);
                            output = `${id}\t${id}\t12345\n`;
                        }
                    } else if (command === 'has-session' && inventory.agentManager
                        && args.includes(inventory.agentManager.socketPath) && !inventory.agentManager.live) {
                        error = 'can\'t find window: @5';
                    } else if (command === 'list-sessions') output = [...inventory.tmuxSessions.keys()].join('\n');
                    else if (command === 'display-message') output = '0|12345|claude';
                    else if (command === 'capture-pane') output = '> ';
                    else if (command === 'kill-session') {
                        const target = args[args.indexOf('-t') + 1];
                        // tmux's '=' selects an exact Session; it is not part
                        // of the Session name passed to new-session -s.
                        if (target) inventory.tmuxSessions.delete(parseTmuxSessionIdentifier(target).session);
                    }
                    else if (command === 'kill-window') {
                        const target = args[args.indexOf('-t') + 1];
                        const exactTarget = target?.startsWith('=') ? parseTmuxSessionIdentifier(target) : null;
                        for (const [name, id] of inventory.tmuxSessions) {
                            if (id === target || (exactTarget?.session === name && exactTarget.window === id)) {
                                inventory.tmuxSessions.delete(name);
                            }
                        }
                    }
                    if (output) child.stdout.write(output);
                    if (error) child.stderr.write(error);
                    child.emit('close', error ? 1 : 0);
                });
                return child;
            }
            if (args.includes('server')) {
                inventory.startedServers.push(args[0] === '--session' ? args[1]! : 'default');
                return Object.assign(new EventEmitter(), { unref() {} });
            }
            if (Array.isArray(options?.stdio) && options.stdio.slice(0, 3).every((stream) => stream === 'inherit')) {
                inventory.inheritedSpawns += 1;
                const child = new EventEmitter();
                // The real owned launcher ACKs native startup before --version exits.
                setImmediate(() => {
                    child.emit('message', { type: 'terminal-native-spawned' });
                    setImmediate(() => child.emit('exit', 0, null));
                });
                return child;
            }
            const child = Object.assign(new EventEmitter(), {
                stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true,
            });
            setImmediate(() => child.emit('error', Object.assign(new Error('not installed'), { code: 'ENOENT' })));
            return child;
        }),
        execFile: Object.assign(vi.fn((binary: string, args: readonly string[], _options: unknown, callback: (error: Error | null, stdout: string, stderr: string) => void) => {
            const child = Object.assign(new EventEmitter(), {
                stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null, signalCode: null,
                kill: () => true,
            });
            setImmediate(() => {
                const error = binary === 'tmux' && !inventory.tmuxEnabled ? Object.assign(new Error('not installed'), { code: 'ENOENT' }) : null;
                const stdout = /^herdr(?:\.exe)?$/u.test(basename(binary)) && args[0] === '--version'
                    ? 'herdr 0.9.2'
                    : JSON.stringify({ sessions: ['default', 'work', 'explicit', ...inventory.startedServers].map((name) => ({
                        name, socket_path: inventory.socketPath, running: true,
                    })) });
                child.exitCode = error ? 1 : 0;
                child.emit('exit', child.exitCode, null);
                callback(error, error ? '' : stdout, '');
                child.emit('close', child.exitCode, null);
            });
            return child;
        }), {
            [Symbol.for('nodejs.util.promisify.custom')]: async (binary: string, args: readonly string[], options?: { env?: NodeJS.ProcessEnv }) => {
                if (binary === 'tmux' && !inventory.tmuxEnabled) throw Object.assign(new Error('not installed'), { code: 'ENOENT' });
                const manager = inventory.agentManager;
                if (manager && binary === 'agent-manager') {
                    if (args[0] === '--version') return { stdout: 'agent-manager 0.50.0', stderr: '' };
                    if (args[0] === 'terminal' && args[1] === 'create') {
                        manager.live = true;
                        return { stdout: '{"id":"0123abcd"}', stderr: '' };
                    }
                    if (args[0] === 'terminal' && args[2] === '0123abcd') {
                        if (args[1] === 'send') manager.command = args[args.indexOf('--command') + 1];
                        // Agent Manager can remove the row even if tmux looks on the wrong server.
                        if (args[1] === 'close' && options?.env?.TMUX_TMPDIR === dirname(dirname(manager.socketPath))) {
                            manager.live = false;
                        }
                        return { stdout: '', stderr: '' };
                    }
                    throw new Error('Unexpected Agent Manager command');
                }
                if (manager && binary === 'tmux' && args.includes('agentmgr') && manager.live) {
                    return { stdout: `${manager.socketPath}\t@5`, stderr: '' };
                }
                return {
                    stdout: /^herdr(?:\.exe)?$/u.test(basename(binary)) && args[0] === '--version'
                        ? 'herdr 0.9.2'
                        : JSON.stringify({ sessions: ['default', 'work', 'explicit', ...inventory.startedServers].map((name) => ({
                            name, socket_path: inventory.socketPath, running: true,
                        })) }),
                    stderr: '',
                };
            },
        }),
    };
});

import { createHerdrTerminalHostAdapter } from '@/integrations/herdr/adapter';
import { withHerdrCoreApi } from '@/integrations/herdrCore/herdrCoreApi.testkit';
import { withHerdrApi } from '@/integrations/herdr/herdrApi.testkit';
import { resolveTerminalHost } from '@/integrations/terminal/host/resolveTerminalHost';
import { logger } from '@/ui/logger';
import { requireAgentCliLaunchSpec } from '@/packagedRuntime/managedTools/requireAgentCliLaunchSpec';
import { readTerminalHostAttachmentInfo, writeTerminalHostAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import { withTempDir } from '@/testkit/fs/tempDir';
import { resolveInheritedHerdrRuntime } from '@/terminal/runtime/inheritedHerdrRuntime';
import { buildTerminalMetadataFromRuntimeFlags } from '@/terminal/runtime/terminalMetadata';
import { buildTerminalMetadataFromHostHandle } from '@/terminal/runtime/terminalMetadata';
import { acquireSessionRunnerLock } from '@/daemon/sessionRunnerLock';
import { withSessionRunnerOwnership } from '@/daemon/sessionRunnerLock';
import { initializeBackendRunSession } from '@/agent/runtime/initializeBackendRunSession';
import { configuration } from '@/configuration';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { createTestApiSessionClient } from '@/testkit/backends/createTestApiSessionClient';
import { createApiSessionSocketStub, bindApiSessionSocketPairMock } from '@/testkit/backends/apiSessionSocketHarness';
import { createPlainSessionFixture, createAccountEncryptionCurrentnessFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { createSessionHooksService } from '@/plugins/runtime/hooks/session/service';
import { createEventsFixture, createPluginContextFixture } from '../../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit';
import { createClaudeUnifiedTerminalTurnOperations } from '../../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/turnOperations';
import { createClaudeNativeSessionRuntimeFromOperations } from '../../../../../../packages/plugins/claude/src/agent/runtime/nativeRuntime';
import { createProviderCliAttachSurface } from '@/session/attach/providerCliAttach';
import { resolveOpenCodeAttachTarget, createOpenCodeAttachArgs } from '../../../../../../packages/plugins/opencode/src/agent/surfaces/sessions/attach/descriptor';
import { executeTerminalHostDisposition } from '@/terminal/attachment/terminalHostDisposition';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createExternalContributionFixtures } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import { resolveBackendRuntimeCore } from '@/agent/runtime/registry/engineRegistry/runtimeCore';
import { resolveBackendRuntimeOwner } from '@/agent/runtime/registry/engineRegistry/runtimeOwnerResolution';
import { createEmptyBackendExecutionSurfaces } from '@/agent/runtime/registry/engineRegistryTypes';
import type { ExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/executionRunHostRuntime';
import { buildExecutionRunConfiguration } from '@/agent/runtime/bridges/executionRun/runtime/openInputs';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';

import { createDefaultPluginTerminalHostService, createDefaultPreparedTerminalHostOwner, createPluginTerminalHostService, installAgentChildLaunchEnvironmentTransformerForTerminalHost } from './terminalHost';
import { createStablePluginExecService, authorizeResolvedAgentNativeExecLaunchForHost } from '../invocation/services/exec';
import { buildPosixShellCommand } from '@happier-dev/agents/process/shellCommand';
import { parseTmuxSessionIdentifier } from '@/integrations/tmux/identifiers';

describe('plugin terminal-host creation rollback', () => {
    let herdrBinary: string;

    beforeEach(async () => {
        const directory = await mkdtemp(join(tmpdir(), 'terminal-host-fixture-'));
        herdrBinary = join(directory, process.platform === 'win32' ? 'herdr.exe' : 'herdr');
        onTestFinished(async () => {
            vi.unstubAllEnvs();
            await rm(directory, { recursive: true, force: true });
        });
        // Executable discovery uses the filesystem. The child-process fixture supplies the version.
        await writeFile(herdrBinary, '', { mode: 0o700 });
        vi.stubEnv('HERDR_BIN_PATH', herdrBinary);
    });

    it.skipIf(process.platform === 'win32').each(['native', 'javascript'] as const)(
        'resolves %s terminal executables from each admitted Session environment', async kind => {
            await withTempDir('terminal-session-env-', async happyHomeDir => await withHerdrApi(async api => {
                inventory.socketPath = api.socketPath;
                vi.stubEnv('HAPPIER_CLAUDE_PATH', join(happyHomeDir, 'missing-ambient-claude'));
                vi.stubEnv('HAPPIER_NODE_PATH', process.execPath);
                vi.stubEnv('HAPPIER_JS_RUNTIME_PATH', undefined);
                vi.stubEnv('HAPPIER_MANAGED_NODE_BIN', undefined);
                try {
                    for (const sessionId of ['session-a', 'session-b']) {
                        const nativePath = join(happyHomeDir, `${sessionId}-native`);
                        const scriptPath = join(happyHomeDir, `${sessionId}-claude.js`);
                        await writeFile(nativePath, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
                        await writeFile(scriptPath, 'process.exit(0);\n');
                        const environment = { ...process.env, HAPPIER_JS_RUNTIME_PATH: undefined,
                            HAPPIER_MANAGED_NODE_BIN: undefined,
                            ...(kind === 'native' ? { HAPPIER_CLAUDE_PATH: nativePath } : { HAPPIER_NODE_PATH: nativePath }) };
                        await runAddedHostedSession({ environment, workingDirectory: happyHomeDir, end() {} }, async () => {
                            const service = createDefaultPluginTerminalHostService({ happyHomeDir,
                                hasCapability: capability => capability === 'terminalHost', readSessionId: () => sessionId });
                            let handle: Awaited<ReturnType<typeof service.createOrAttachHost>> | undefined;
                            let specPath: string | undefined;
                            try {
                                handle = await service.createOrAttachHost({ preference: 'herdr', sessionName: 'default',
                                    workingDirectory: happyHomeDir, isolatedEnv: true,
                                    launch: { kind: 'agent-cli', agentId: 'claude', args: ['--version'],
                                        env: kind === 'javascript' ? { HAPPIER_CLAUDE_PATH: scriptPath } : {} } });
                                const layouts = api.requests.filter(request => request.method === 'layout.apply');
                                const root = layouts.at(-1)?.params.root as { command: string[] };
                                specPath = root.command[2]!;
                                const spec: unknown = JSON.parse(await readFile(specPath, 'utf8'));
                                expect(spec).toMatchObject({ command: nativePath,
                                    args: kind === 'javascript' ? [scriptPath, '--version'] : ['--version'] });
                            } finally {
                                if (handle) await service.dispose(handle, { kind: 'destroy_owned_host', reason: 'session_closed' });
                                if (specPath) {
                                    await unlink(specPath).catch(() => {});
                                    await rmdir(dirname(specPath)).catch(() => {});
                                }
                            }
                        });
                    }
                } finally { vi.unstubAllEnvs(); }
            }));
        },
    );

    it.skipIf(process.platform === 'win32')('retains the startup wrapper when a prepared tmux host finalizes native material', async () => {
        await withTempDir('prepared-tmux-wrapper-', async happyHomeDir => {
            inventory.tmuxEnabled = true;
            inventory.tmuxSessions.clear();
            inventory.tmuxLaunchScripts.length = 0;
            const owner = createDefaultPreparedTerminalHostOwner({ happyHomeDir, readSessionId: () => 'prepared-tmux' });
            // Closed-host Exec finalization is real. Requester admission is
            // independently composed by the original-Session attach tests.
            const exec = createStablePluginExecService({ signal: new AbortController().signal,
                isOccurrenceCurrent: () => true, resolvePath: async () => happyHomeDir,
                resolveExecutable: async () => { throw new Error('Already resolved native executable'); } });
            const tuple = { command: process.execPath, args: ['--version'], cwd: happyHomeDir, env: { NATIVE_SELECTED: 'active' } };
            let finalizations = 0;
            let created: Awaited<ReturnType<typeof owner.createPreparedHost>> | undefined;
            try {
                created = await owner.createPreparedHost({ preference: 'tmux', sessionName: 'prepared',
                    workingDirectory: happyHomeDir, spawnArgv: [tuple.command, ...tuple.args], spawnEnv: tuple.env,
                    finalizeNativeLaunch: async () => {
                        finalizations++;
                        return await authorizeResolvedAgentNativeExecLaunchForHost(exec, tuple, undefined, undefined, 'attach');
                    } });
                const native: unknown = JSON.parse(await readFile(created.launch.specPath, 'utf8'));
                expect(native).toMatchObject({ command: tuple.command, args: tuple.args, cwd: happyHomeDir,
                    env: { NATIVE_SELECTED: 'active' }, spawnResultPath: expect.any(String) });
                expect(finalizations).toBe(1);
                // Replacing spawnArgv with the native tuple loses the launcher
                // receipt even though material and tmux creation both succeed.
                expect(inventory.tmuxLaunchScripts).toHaveLength(1);
                expect(inventory.tmuxLaunchScripts[0]).toContain(`exec ${buildPosixShellCommand(created.launch.argv)}`);
            } finally {
                if (created) await owner.dispose(created.handle, { kind: 'destroy_owned_host', reason: 'session_closed' });
                inventory.tmuxEnabled = false;
                inventory.tmuxSessions.clear();
                inventory.tmuxLaunchScripts.length = 0;
            }
        });
    });

    it.skipIf(process.platform === 'win32')('opens explicit-model Claude child tmux hosts without colliding with their parent or sibling Run', async () => {
        await withTempDir('plugin-run-tmux-', async happyHomeDir => {
            inventory.tmuxEnabled = true;
            inventory.tmuxSessions.clear();
            const sessionId = 'tmux-parent';
            const runtimes: ReturnType<typeof createClaudeUnifiedTerminalTurnOperations>[] = [];
            const children: ExecutionRunHostRuntime[] = [];
            const session = createMutableApiSessionClientFixture({ sessionId, metadata: createTestMetadata({ path: happyHomeDir }) });
            const open = async (executionRunId?: string) => {
                if (executionRunId) {
                    const fixture = createExternalContributionFixtures('external.terminal');
                    const agent = { ...fixture.agent, richDefinition: { ...fixture.agent.richDefinition, definition: {
                        ...fixture.agent.richDefinition.definition, capabilities: {
                            ...fixture.agent.richDefinition.definition.capabilities, surfaces: ['terminal' as const],
                        },
                    } } };
                    let opened: Awaited<ReturnType<typeof runtimes[number]['startProviderSession']>> | undefined;
                    const adapter = await resolveBackendRuntimeCore({ backend: fixture.backend, agent,
                        runtimeOwner: resolveBackendRuntimeOwner({ backend: fixture.backend, agent,
                            runnerAgentSessionRuntimeSource: true, manifestOnlyPluginRuntime: false }),
                        executionSurfaces: createEmptyBackendExecutionSurfaces(), runtimeRegistry: null, happyHomeDir,
                        nativeAgentRuntimeIdentity: { pluginId: agent.pluginId, pluginVersion: '1.0.0', agentId: agent.id,
                            localAgentId: agent.id, occurrenceId: executionRunId, isCurrent: () => true,
                            runtimeAuthority: { runtimeCapabilities: ['terminalHost', 'sessionHooks'] } },
                        // Every Run start asks the exec service to prepare the Agent's project.
                        createNativeAgentInvocationServices: async ({ signal }) => ({ ...createUnavailablePluginServices(),
                            exec: createStablePluginExecService({ signal, isOccurrenceCurrent: () => true,
                                resolveExecutable: async () => { throw new Error('The terminal host launches the Agent itself'); },
                                resolvePath: async () => happyHomeDir }) }),
                        nativeAgentRuntime: { sessions: { async open(request, context) {
                            expect(request.sessionId).toBe(sessionId);
                            const initialModelId = request.providerBinding?.model.id ?? request.configuration?.model.value ?? null;
                            expect(initialModelId).toBe('claude-haiku-4-5');
                            const operations = createClaudeUnifiedTerminalTurnOperations({
                                ctx: createPluginContextFixture(context.session.services.terminalHost!, createEventsFixture().service,
                                    { sessionHooks: context.session.services.sessionHooks }),
                                directory: happyHomeDir, happierSessionId: request.sessionId, hostPreference: 'tmux',
                                initialModelId, launchEnv: { HAPPIER_CLAUDE_PATH: process.execPath }, permissionMode: 'read_only',
                            });
                            opened = await operations.startProviderSession();
                            return createClaudeNativeSessionRuntimeFromOperations(operations, request, context);
                        } } },
                    });
                    const child = adapter?.runtimeCore.createExecutionRunBackend({ cwd: happyHomeDir, runId: executionRunId,
                        controllerOccurrenceId: `controller-${executionRunId}`,
                        scope: 'session_owned', backendId: agent.id, modelId: 'claude-haiku-4-5', permissionMode: 'read_only',
                        ...buildExecutionRunConfiguration({ backendTarget: { kind: 'builtInAgent', agentId: agent.id },
                            modelId: 'claude-haiku-4-5', permissionMode: 'read_only', updatedAtMs: 1 }),
                        start: { intent: 'scm_diff_summary', runClass: 'long_lived', retentionPolicy: 'resumable', ioMode: 'streaming' },
                        sessionInteractionHost: { session, machineId: 'fixture-machine',
                            permissionHandler: new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Run terminal fixture]' }) },
                    });
                    if (!child) throw new Error('Native child Run factory unavailable');
                    children.push(child);
                    await child.provisionRuntime();
                    return opened;
                }
                const service = createDefaultPluginTerminalHostService({ happyHomeDir,
                    hasCapability: capability => capability === 'terminalHost', readSessionId: () => sessionId,
                    ...(executionRunId ? { executionRunId } : {}) });
                const operations = createClaudeUnifiedTerminalTurnOperations({
                    ctx: createPluginContextFixture(service, createEventsFixture().service), directory: happyHomeDir,
                    happierSessionId: sessionId, hostPreference: 'tmux', initialModelId: 'claude-haiku-4-5',
                    launchEnv: { HAPPIER_CLAUDE_PATH: process.execPath }, permissionMode: 'read_only',
                });
                runtimes.push(operations);
                return await operations.startProviderSession();
            };
            try {
                await expect(open()).resolves.toMatchObject({ hostKind: 'tmux' });
                const parent = await readTerminalHostAttachmentInfo({ happyHomeDir, sessionId });
                await expect(open('run-explicit-one')).resolves.toMatchObject({ hostKind: 'tmux' });
                await expect(open('run-explicit-two')).resolves.toMatchObject({ hostKind: 'tmux' });
                expect(inventory.tmuxSessions.size).toBe(3);
                expect(await readTerminalHostAttachmentInfo({ happyHomeDir, sessionId })).toEqual(parent);
                await children[0]!.dispose();
                await vi.waitFor(() => expect(inventory.tmuxSessions.size).toBe(2));
                expect(inventory.tmuxSessions.size).toBe(2);
                expect(inventory.tmuxSessions.has(`happier-claude-${sessionId}`)).toBe(true);
                expect(await readTerminalHostAttachmentInfo({ happyHomeDir, sessionId })).toEqual(parent);
            } finally {
                await Promise.all(children.map(child => child.dispose()));
                await vi.waitFor(() => expect([...inventory.tmuxSessions.keys()].filter(name => name !== `happier-claude-${sessionId}`)).toEqual([]));
                await Promise.all(runtimes.map(runtime => runtime.disposeProviderSession('session_closed')));
                await session.close();
                inventory.tmuxEnabled = false;
                inventory.tmuxSessions.clear();
            }
        });
    });
    it.skipIf(process.platform === 'win32')('isolates a child Run terminal from its live parent attachment and retires only the child', async () => {
        await withTempDir('plugin-run-terminal-', async happyHomeDir => await withHerdrApi(async api => {
            inventory.socketPath = api.socketPath;
            const sessionId = 'parent-with-explicit-child';
            api.panes.add('parent-provider');
            const parent = await writeTerminalHostAttachmentInfo({ happyHomeDir, sessionId, lifecycle: 'owned', handle: {
                kind: 'herdr', sessionName: 'work', socketPath: api.socketPath, terminalId: 'parent-provider', paneId: 'parent-provider',
                attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' },
            } });
            const params = { happyHomeDir, hasCapability: (capability: string) => capability === 'terminalHost',
                readSessionId: () => sessionId, executionRunId: 'run-explicit-selector',
                readSessionMetadata: () => ({ terminal: buildTerminalMetadataFromHostHandle(parent.handle) }),
                currentTerminalMetadata: { terminal: buildTerminalMetadataFromHostHandle(parent.handle) } };
            const service = createDefaultPluginTerminalHostService(params);
            const operations = createClaudeUnifiedTerminalTurnOperations({
                ctx: createPluginContextFixture(service, createEventsFixture().service), directory: happyHomeDir,
                happierSessionId: sessionId, hostPreference: 'herdr', initialModelId: 'claude-haiku-4-5',
                launchEnv: { HAPPIER_CLAUDE_PATH: process.execPath }, permissionMode: 'read_only',
            });
            try {
                await expect(operations.startProviderSession()).resolves.toMatchObject({ hostKind: 'herdr' });
                expect(inventory.inheritedSpawns).toBe(0);
                expect(await readTerminalHostAttachmentInfo({ happyHomeDir, sessionId })).toEqual(parent);
                expect(api.requests.filter(request => request.method === 'layout.apply')).toHaveLength(1);
            } finally { await operations.disposeProviderSession('session_closed'); }
            expect(api.panes.has('parent-provider')).toBe(true);
            expect(api.panes.has('managed')).toBe(false);
            expect(await readTerminalHostAttachmentInfo({ happyHomeDir, sessionId })).toEqual(parent);
        }));
    });
    it.each(['current', 'predecessor', 'ordinary', 'borrowed', 'mismatched', 'unreadable', 'absent', 'retired', 'snapshot-unavailable', 'plain-current', 'plain-predecessor', 'missing-current', 'missing-predecessor', 'fresh'] as const)('preserves the exact retained provider through real headless initialization and adoption (%s)', async (format) => {
        await withTempDir('retained-startup-', async happyHomeDir => await withHerdrApi(async api => {
            inventory.socketPath = api.socketPath;
            const previousHome = configuration.happyHomeDir;
            Object.assign(configuration, { happyHomeDir });
            const sessionId = `retained-startup-${format}`;
            api.panes.add('original-provider');
            const attachment = await writeTerminalHostAttachmentInfo({ happyHomeDir, sessionId, lifecycle: format === 'borrowed' ? 'borrowed' : 'owned',
                handle: { kind: 'herdr', sessionName: 'work', socketPath: api.socketPath, terminalId: 'original-provider', paneId: 'original-provider',
                    attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' } } });
            const terminal = buildTerminalMetadataFromHostHandle(attachment.handle)!;
            const missingAssociation = format.startsWith('plain-') || format.startsWith('missing-');
            const predecessor = format === 'predecessor' || format.endsWith('-predecessor');
            const snapshotTerminal = format.startsWith('missing-') ? undefined
                : format.startsWith('plain-') || format === 'fresh' ? { mode: 'plain' as const }
                : format === 'mismatched'
                ? { ...terminal, herdr: { ...terminal.herdr!, terminalId: 'different-provider' } }
                : format === 'retired' ? { ...terminal, controlServiceabilityV1: { ...terminal.controlServiceabilityV1!, retired: true } } : terminal;
            if (format === 'unreadable') await writeFile(join(happyHomeDir, 'terminal', 'sessions', `${sessionId}.host.json`), '{');
            if (format === 'absent' || format === 'fresh') await unlink(join(happyHomeDir, 'terminal', 'sessions', `${sessionId}.host.json`));
            if (predecessor) {
                // The supported predecessor persists the exact v2 binding in the display filename.
                await writeFile(join(happyHomeDir, 'terminal', 'sessions', `${sessionId}.json`), JSON.stringify({ ...attachment, terminal }));
                await unlink(join(happyHomeDir, 'terminal', 'sessions', `${sessionId}.host.json`));
            }
            const fixture = createPlainSessionFixture({ id: sessionId, metadata: createTestMetadata({ startedBy: 'daemon', terminal: snapshotTerminal }) });
            const retainedRecordPath = join(happyHomeDir, 'terminal', 'sessions', `${sessionId}.${predecessor ? 'json' : 'host.json'}`);
            const retainedRecord = missingAssociation ? await readFile(retainedRecordPath, 'utf8') : null;
            let row: ReturnType<typeof V2SessionByIdResponseSchema.parse>['session'] & { agentStateVersion: number } = {
                ...createSessionNotificationContextFixture(sessionId), active: true, metadata: JSON.stringify(fixture.metadata),
                metadataVersion: fixture.metadataVersion, agentState: null, agentStateVersion: fixture.agentStateVersion,
                encryptionMode: 'plain', metadataLayoutVersion: 0, share: null,
            };
            const originalMetadata = row.metadata;
            const socket = createApiSessionSocketStub({ connected: true });
            const userSocket = createApiSessionSocketStub({ connected: true });
            bindApiSessionSocketPairMock(sessionTransport.io, { sessionSocket: socket, userSocket });
            vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
                if (path === `/v2/sessions/${sessionId}`) {
                    if (format === 'snapshot-unavailable') {
                        // The start waits 30 seconds for the Session's saved facts before it gives up.
                        setImmediate(() => vi.advanceTimersByTime(30_000));
                        throw new Error('Snapshot transport unavailable');
                    }
                    return { status: 200, data: V2SessionByIdResponseSchema.parse({ session: row }) };
                }
                throw new Error(`Unexpected HTTP path ${path}`);
            });
            vi.spyOn(axios, 'patch').mockImplementation(async (_url, body) => {
                const patch = SessionMetadataTuplePatchV1Schema.parse(body);
                if (patch.mode === 'shared_editor') throw new Error('Unexpected shared editor');
                const target = patch.mode === 'owner_migration' ? patch.target : patch;
                row = { ...row, metadataLayoutVersion: 1, metadata: target.sharedMetadata.ciphertext,
                    metadataVersion: row.metadataVersion + 1, ownerMetadata: target.ownerMetadata,
                    agentState: target.agentState.ciphertext, agentStateVersion: row.agentStateVersion + 1 };
                return { status: 200, data: { success: true, metadataLayoutVersion: 1,
                    sharedMetadata: { version: row.metadataVersion }, agentState: { version: row.agentStateVersion } } };
            });
            let client: ApiSessionClient | undefined;
            try {
                await withSessionRunnerOwnership(async () => {
                    const initialize = {
                        api: { getOrCreateSession: async () => { throw new Error('Must not create another Session'); },
                            sessionSyncClient: (base: Parameters<typeof createTestApiSessionClient>[2]) => {
                                client = createTestApiSessionClient(ApiSessionClient, 'fixture-token', base,
                                    { metadataAuthority: { kind: 'owner', credentials: { token: 'fixture-token', encryption: null } } });
                                return client;
                            } },
                        existingSessionId: sessionId, sessionTag: sessionId, metadata: createTestMetadata({ startedBy: 'daemon', terminal: { mode: 'plain', requested: 'herdr' } }),
                        sessionAttachSecret: { encryptionMode: 'plain' as const, snapshot: { metadata: fixture.metadata,
                            metadataVersion: format === 'snapshot-unavailable' ? -1 : fixture.metadataVersion, agentState: fixture.agentState, agentStateVersion: fixture.agentStateVersion } },
                        state: { controlledByUser: false }, uiLogPrefix: '[retained-test]',
                        startupMetadataOverrides: { permissionModeOverride: { mode: 'default' as const, updatedAt: 1 } },
                        ...(format === 'ordinary' ? {} : { retainedTerminalRecovery: 'adopt' as const }),
                    };
                    if (missingAssociation || format === 'mismatched' || format === 'unreadable' || format === 'absent' || format === 'snapshot-unavailable') {
                        if (format === 'snapshot-unavailable') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
                        const outcome = await initializeBackendRunSession(initialize).then(() => 'completed', (error: unknown) => error)
                            .finally(() => vi.useRealTimers());
                        if (missingAssociation) {
                            expect(await readFile(retainedRecordPath, 'utf8')).toBe(retainedRecord);
                            expect(row.metadata).toBe(originalMetadata);
                            expect(await readTerminalHostAttachmentInfo({ happyHomeDir, sessionId })).toMatchObject({ version: 2, attachmentId: attachment.attachmentId });
                        }
                        expect(outcome).toMatchObject({ code: 'PLUGIN_TERMINAL_HOST_UNAVAILABLE' });
                        expect(row.metadataVersion).toBe(fixture.metadataVersion);
                        expect(row.metadata).toBe(originalMetadata);
                        return;
                    }
                    const initialized = await initializeBackendRunSession(initialize);
                    const retained = format === 'current' || format === 'predecessor';
                    expect(initialized.session.getMetadataSnapshot()?.terminal).toEqual(retained ? terminal : initialize.metadata.terminal);
                    const currentAttachment = await readTerminalHostAttachmentInfo({ happyHomeDir, sessionId });
                    if (format === 'fresh') expect(currentAttachment).toBeNull();
                    else expect(currentAttachment).toMatchObject({ version: attachment.version, attachmentId: attachment.attachmentId });
                    const service = createDefaultPluginTerminalHostService({ happyHomeDir, hasCapability: capability => capability === 'terminalHost',
                        readSessionId: () => sessionId, readSessionMetadata: () => initialized.session.getMetadataSnapshot(),
                        currentTerminalMetadata: { terminal: initialize.metadata.terminal } });
                    if (retained) await expect(service.adoptExistingHost?.()).resolves.toMatchObject({ kind: 'herdr', terminalId: 'original-provider', attachmentId: attachment.attachmentId });
                    else if (format === 'borrowed' || format === 'fresh') await expect(service.adoptExistingHost?.()).resolves.toBeNull();
                    else await expect(service.adoptExistingHost?.()).rejects.toMatchObject({ code: 'PLUGIN_TERMINAL_HOST_UNAVAILABLE' });
                    expect(api.requests.some(request => request.method === 'layout.apply' || request.method === 'pane.close')).toBe(false);
                });
            } finally {
                await client?.close();
                Object.assign(configuration, { happyHomeDir: previousHome });
                vi.restoreAllMocks(); vi.unstubAllGlobals();
            }
        }));
    });
    it('keeps the admitted Herdr endpoint before a native provider selects a different ambient configuration root', async () => {
        await withTempDir('admitted-herdr-endpoint-', async happyHomeDir => await withHerdrApi(async admitted => await withHerdrApi(async ambient => {
            inventory.socketPath = ambient.socketPath;
            const params = { happyHomeDir, hasCapability: (capability: string) => capability === 'terminalHost',
                readSessionId: () => 'admitted-endpoint-session',
                herdrRuntime: { herdrSessionName: 'work', herdrSocketPath: admitted.socketPath } };
            const service = createDefaultPluginTerminalHostService(params);
            try {
                const handle = await service.createOrAttachHost({ preference: 'herdr', sessionName: 'work',
                    workingDirectory: tmpdir(), isolatedEnv: true,
                    launch: { kind: 'agent-cli', agentId: 'claude', args: ['--version'], env: { HAPPIER_CLAUDE_PATH: process.execPath } } });
                expect(handle.socketPath).toBe(admitted.socketPath);
                expect(admitted.requests.filter(request => request.method === 'layout.apply')).toHaveLength(1);
                expect(ambient.requests).toEqual([]);
            } finally {
                for (const api of [admitted, ambient]) {
                    const layout = api.requests.find(request => request.method === 'layout.apply');
                    const root = layout?.params.root as { command?: string[] } | undefined;
                    const specPath = root?.command?.[2];
                    if (specPath) { await unlink(specPath); await rmdir(dirname(specPath)); }
                }
            }
        })));
    });
    it('preserves a failed exact disposal through the canonical Action failure reader', async () => {
        await withTempDir('terminal-disposal-cause-', async happyHomeDir => await withHerdrApi(async api => {
            inventory.socketPath = api.socketPath;
            const service = createDefaultPluginTerminalHostService({ happyHomeDir,
                hasCapability: capability => capability === 'terminalHost', readSessionId: () => 'disposal-cause-session',
                herdrRuntime: { herdrSessionName: 'work', herdrSocketPath: api.socketPath } });
            const handle = await service.createOrAttachHost({ preference: 'herdr', sessionName: 'work',
                workingDirectory: happyHomeDir, isolatedEnv: true,
                launch: { kind: 'agent-cli', agentId: 'claude', args: ['--version'], env: { HAPPIER_CLAUDE_PATH: process.execPath } } });
            api.faults.set('pane.close', 'error');
            try {
                const failure = await service.dispose(handle, { kind: 'destroy_owned_host', reason: 'session_closed' })
                    .then(() => undefined, (error: unknown) => error);
                expect(failure).toBeInstanceOf(Error);
                expect(projectActionFailureCauseV1(failure, 'action.stop')).toMatchObject({
                    phase: 'terminal_host.disposition.destroy', errorClass: 'Error',
                });
                expect(api.panes.has('managed')).toBe(true);
            } finally {
                api.faults.delete('pane.close');
                await service.dispose(handle, { kind: 'destroy_owned_host', reason: 'session_closed' });
            }
        }));
    });

    it('retries private cleanup after positive exact physical disposal without destroying the host twice', async () => {
        await withTempDir('prepared-host-cleanup-', async happyHomeDir => await withHerdrApi(async api => {
            inventory.socketPath = api.socketPath;
            const owner = createDefaultPreparedTerminalHostOwner({ happyHomeDir, readSessionId: () => 'cleanup-session',
                herdrRuntime: { herdrSessionName: 'work', herdrSocketPath: api.socketPath } });
            const exec = createStablePluginExecService({ signal: new AbortController().signal, isOccurrenceCurrent: () => true,
                resolveExecutable: async () => { throw new Error('Prepared Agent must not resolve another executable'); },
                resolvePath: async () => happyHomeDir,
                prepareAgentNativeLaunch: async () => { throw new Error('Prepared launch must not evaluate the Project twice'); },
            });
            const binding = installAgentChildLaunchEnvironmentTransformerForTerminalHost(owner.service, environment => environment, { exec });
            const created = await owner.createPreparedHost({ preference: 'herdr', sessionName: 'work', workingDirectory: happyHomeDir,
                spawnArgv: [process.execPath, '--version'], spawnEnv: {} });
            const extra = join(dirname(created.launch.specPath), 'retained.fixture');
            await writeFile(extra, 'owned fixture');
            try {
                await expect(owner.dispose(created.handle, { kind: 'destroy_owned_host', reason: 'session_closed' }))
                    .rejects.toMatchObject({ code: 'ENOTEMPTY' });
                expect(api.requests.filter(request => request.method === 'pane.close')).toHaveLength(1);
                await unlink(extra);
                await expect(owner.dispose(created.handle, { kind: 'destroy_owned_host', reason: 'session_closed' })).resolves.toBeUndefined();
                expect(api.requests.filter(request => request.method === 'pane.close')).toHaveLength(1);
                expect(await readTerminalHostAttachmentInfo({ happyHomeDir, sessionId: 'cleanup-session' })).toBeNull();
            } finally {
                binding.dispose();
                await unlink(extra).catch(() => undefined);
                await created.launch.discard();
            }
        }));
    });

    it('keeps an unbound created presenter in the same owner until its failed exact rollback can retry', async () => {
        await withTempDir('prepared-host-unbound-', async happyHomeDir => await withHerdrApi(async api => {
            inventory.socketPath = api.socketPath;
            const blockedParent = join(happyHomeDir, 'terminal');
            api.beforeResponse.set('layout.apply', () => {
                writeFileSync(blockedParent, 'filesystem boundary refuses binding only after physical host creation');
            });
            api.faults.set('pane.close', 'error');
            const owner = createDefaultPreparedTerminalHostOwner({ happyHomeDir, readSessionId: () => 'unbound-session',
                herdrRuntime: { herdrSessionName: 'work', herdrSocketPath: api.socketPath } });
            const request = { preference: 'herdr' as const, sessionName: 'work', workingDirectory: happyHomeDir,
                spawnArgv: [process.execPath, '--version'], spawnEnv: {} };
            let specPath: string | undefined;
            try {
                await expect(owner.createPreparedHost(request)).rejects.toBeInstanceOf(AggregateError);
                const root = api.requests.find(item => item.method === 'layout.apply')?.params.root as { command: string[] };
                specPath = root.command[2];
                expect(api.panes.has('managed')).toBe(true);
                await expect(owner.createPreparedHost(request)).rejects.toMatchObject({ code: 'PLUGIN_TERMINAL_HOST_HANDLE_NOT_ACTIVE' });
                expect(api.requests.filter(item => item.method === 'layout.apply')).toHaveLength(1);
                api.faults.delete('pane.close');
                await unlink(blockedParent);
                await expect(owner.disposePending()).resolves.toBeUndefined();
                expect(api.panes.has('managed')).toBe(false);
                await expect(readFile(specPath!, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
            } finally {
                api.faults.delete('pane.close');
                await unlink(blockedParent).catch(() => undefined);
                await owner.disposePending();
            }
        }));
    });

    it.skipIf(process.platform === 'win32')('preserves hosted attach startup failure when pane cleanup fails', async () => {
        await withTempDir('prepared-native-cleanup-', async happyHomeDir => await withHerdrApi(async api => {
            inventory.socketPath = api.socketPath;
            const diagnostic = vi.spyOn(logger, 'infoFile');
            const sessionId = 'prepared-native-session';
            const owner = createDefaultPreparedTerminalHostOwner({ happyHomeDir, readSessionId: () => sessionId });
            const surface = createProviderCliAttachSurface({
                agentId: 'opencode', resolveTarget: resolveOpenCodeAttachTarget, createArgs: createOpenCodeAttachArgs,
                env: { HERDR_ENV: '1' },
                resolveLaunchSpec: () => ({ source: 'managed', resolvedPath: process.execPath, command: process.execPath, args: [] }),
            });
            try {
                await expect(surface.attachManaged({
                    sessionId,
                    metadata: { path: happyHomeDir, runtimeDescriptorV1: {
                        v: 1, agentId: 'opencode', agent: { backendMode: 'server', providerSessionId: 'native-session',
                            serverBaseUrl: 'http://127.0.0.1:4312', serverBaseUrlExplicit: true },
                    } },
                    onAttached: async () => {},
                    hostPresentation: {
                        owner, preference: 'herdr', sessionName: 'work', workingDirectory: happyHomeDir,
                        startupDeadline: () => Date.now() + 10_000, startupPollIntervalMs: 5,
                        bindHost: async () => {
                            api.faults.set('pane.close', 'error');
                            throw new Error('Session metadata transport disconnected');
                        },
                        waitForRetirement: async () => false,
                    },
                })).resolves.toMatchObject({ ok: false, code: 'attach_failed' });
                expect(api.requests.some(request => request.method === 'pane.close')).toBe(true);
                expect(diagnostic).toHaveBeenCalledWith(expect.stringContaining('cleanup failed'),
                    expect.objectContaining({ error: 'provider_attach_cleanup_failed', sessionId }));
            } finally {
                api.faults.delete('pane.close');
                try {
                    await owner.disposePending();
                } finally {
                    diagnostic.mockRestore();
                    vi.unstubAllEnvs();
                }
            }
        }));
    });

    it('hosts only the prepared same-server native client, retaining the admitted Session after its pane exits', async ({ task }) => {
        await withTempDir('prepared-native-host-', async happyHomeDir => await withHerdrApi(async api => {
            inventory.socketPath = api.socketPath;
            const sessionId = 'prepared-native-session';
            const record = join(happyHomeDir, 'native.json');
            const script = join(happyHomeDir, 'native.cjs');
            await writeFile(script, `require('node:fs').writeFileSync(${JSON.stringify(record)}, JSON.stringify({args:process.argv.slice(2),herdrEnv:process.env.HERDR_ENV}));process.stdin.resume();`);
            const launcher = await createBundledTerminalLauncher();
            onTestFinished(launcher.dispose);
            const metadata = createTestMetadata({ path: happyHomeDir });
            const session = createMutableApiSessionClientFixture({ sessionId, metadata });
            const owner = createDefaultPreparedTerminalHostOwner({ happyHomeDir, readSessionId: () => sessionId,
                readSessionMetadata: () => session.getMetadataSnapshot() });
            let nativeExited!: () => void;
            const nativeCompletion = new Promise<void>(resolve => { nativeExited = resolve; });
            const os = await vi.importActual<typeof import('node:child_process')>('node:child_process');
            const nativeBoundary: { child?: ChildProcess } = {};
            api.beforeResponse.set('layout.apply', () => {
                const root = api.requests.at(-1)?.params.root as { command: string[] };
                const native = os.spawn(root.command[0]!, [launcher.path, ...root.command.slice(2)], { stdio: ['pipe', 'ignore', 'ignore'] });
                nativeBoundary.child = native;
                native.once('error', nativeExited);
                native.once('exit', nativeExited);
            });
            const surface = createProviderCliAttachSurface({ agentId: 'opencode', resolveTarget: resolveOpenCodeAttachTarget,
                createArgs: createOpenCodeAttachArgs, env: { HERDR_ENV: '1' },
                resolveLaunchSpec: () => ({ source: 'managed', resolvedPath: process.execPath, command: process.execPath, args: [script] }) });
            let attached = false;
            try {
                const result = await surface.attachManaged({ sessionId, metadata: { path: happyHomeDir, runtimeDescriptorV1: {
                v: 1, agentId: 'opencode', agent: { backendMode: 'server', providerSessionId: 'native-session-one',
                    serverBaseUrl: 'http://127.0.0.1:4312', serverBaseUrlExplicit: true },
            } }, onAttached: async () => {
                // Startup IPC proves spawning, not that this fixture's own write ran.
                await vi.waitFor(async () => { expect(JSON.parse(await readFile(record, 'utf8')).args).toBeDefined(); }, { timeout: task.timeout });
                attached = true;
                nativeBoundary.child?.stdin?.end();
            }, hostPresentation: {
                owner, preference: 'herdr', sessionName: 'work', workingDirectory: happyHomeDir,
                startupDeadline: () => Date.now() + 10_000, startupPollIntervalMs: 5,
                bindHost: async handle => { await session.updateMetadata(current => ({ ...current!, terminal: buildTerminalMetadataFromHostHandle(handle) })); },
                waitForRetirement: async handle => {
                    await nativeCompletion;
                    api.panes.delete('managed');
                    const adapter = createHerdrTerminalHostAdapter({ binary: 'herdr', sessionName: 'work',
                        actionTimeoutMs: 500, startupTimeoutMs: 500 });
                    const retired = await executeTerminalHostDisposition({ happyHomeDir, sessionId,
                        expectedAttachmentId: handle.attachmentId!, adapter,
                        intent: { kind: 'retire_confirmed_dead_attachment', reason: 'positive_dead_recovery' } });
                    expect(retired.status).toBe('retired');
                    return true;
                },
            } });
            expect(result).toMatchObject({ ok: true });
            expect(attached).toBe(true);
            expect(api.requests.filter(request => request.method === 'layout.apply')).toHaveLength(1);
            expect(JSON.parse(await readFile(record, 'utf8'))).toEqual({ args: ['attach', 'http://127.0.0.1:4312/', '--dir', happyHomeDir, '--session', 'native-session-one'] });
            expect(await readTerminalHostAttachmentInfo({ happyHomeDir, sessionId })).toBeNull();
            expect(session.sessionId).toBe(sessionId);
            } finally {
                if (nativeBoundary.child) {
                    nativeBoundary.child.stdin?.end();
                    await nativeCompletion;
                }
            }
        }));
    });
    it.skipIf(process.platform === 'win32').each(['missing_lock', 'missing_metadata', 'malformed', 'foreign_terminal', 'replacement', 'unknown'] as const)(
      'keeps retained-host recovery fenced with %s evidence', async (evidence) => {
        await withTempDir('plugin-adopt-fence-', async happyHomeDir => await withHerdrApi(async api => {
            inventory.socketPath = api.socketPath;
            inventory.inheritedSpawns = 0;
            api.panes.add('original-provider');
            const sessionId = 'adoption-fence-session';
            const attachment = await writeTerminalHostAttachmentInfo({ happyHomeDir, sessionId, lifecycle: 'owned',
                handle: { kind: 'herdr', sessionName: 'work', socketPath: api.socketPath,
                    terminalId: 'original-provider', paneId: 'original-provider',
                    attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' } } });
            const lock = evidence === 'missing_lock' ? null
                : await acquireSessionRunnerLock({ happyHomeDir, sessionId, pid: process.pid });
            if (lock && !lock.ok) throw new Error('Could not admit fixture controller');
            let terminal = buildTerminalMetadataFromHostHandle(attachment.handle);
            if (evidence === 'malformed') {
                await writeFile(join(happyHomeDir, 'terminal', 'sessions', `${sessionId}.host.json`), '{');
            } else if (evidence === 'foreign_terminal' && terminal?.herdr) {
                terminal = { ...terminal, herdr: { ...terminal.herdr, terminalId: 'foreign-provider' } };
            } else if (evidence === 'replacement') {
                api.beforeResponse.set('pane.process_info', () => {
                    if (terminal?.herdr) terminal = { ...terminal, herdr: { ...terminal.herdr, terminalId: 'replacement-provider' } };
                });
            } else if (evidence === 'unknown') api.faults.set('pane.process_info', 'disconnect');
            const service = createDefaultPluginTerminalHostService({ happyHomeDir,
                hasCapability: capability => capability === 'terminalHost', readSessionId: () => sessionId,
                readSessionMetadata: () => evidence === 'missing_metadata' ? null : ({ startedBy: 'daemon', terminal }) });
            try {
                await expect(service.adoptExistingHost?.()).rejects.toMatchObject({ code: 'PLUGIN_TERMINAL_HOST_UNAVAILABLE' });
                expect(inventory.inheritedSpawns).toBe(0);
                expect(api.requests.some(request => request.method === 'layout.apply' || request.method === 'pane.close')).toBe(false);
                expect(api.panes.has('original-provider')).toBe(true);
            } finally { if (lock?.ok) await lock.release(); }
        }));
    });
    it.skipIf(process.platform === 'win32').each(['hook', 'statusline', 'foreign_hook', 'changed_preference'] as const)(
      'rebinds an explicit Claude resume to its exact retained owned host without starting another provider (%s)', async (observation) => {
        await withTempDir('plugin-adopt-retained-', async (happyHomeDir) => await withHerdrApi(async (api) => {
            inventory.socketPath = api.socketPath;
            inventory.inheritedSpawns = 0;
            inventory.startedServers = [];
            api.panes.add('original-provider');
            const sessionId = 'retained-claude-session';
            const attachment = await writeTerminalHostAttachmentInfo({
                happyHomeDir, sessionId, lifecycle: 'owned', handle: {
                    kind: 'herdr', sessionName: 'work', socketPath: api.socketPath,
                    terminalId: 'original-provider', paneId: 'original-provider',
                    attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' },
                },
            });
            const lock = await acquireSessionRunnerLock({ happyHomeDir, sessionId, pid: process.pid });
            if (!lock.ok) throw new Error('Could not admit the fixture controller');
            const hooks = createSessionHooksService({ happyHomeDir, hasCapability: capability => capability === 'sessionHooks' });
            const oldEndpoint = await hooks.startServer({ providerId: 'claude', sessionId,
                lifecycle: { kind: 'session', sessionId } });
            const retainedSessionSecret = await readFile(oldEndpoint.sessionHookSecretFile!, 'utf8');
            await oldEndpoint.dispose();
            const hostParams = {
                happyHomeDir, hasCapability: (capability: string) => capability === 'terminalHost', readSessionId: () => sessionId,
                readSessionMetadata: () => ({ startedBy: 'daemon' as const, terminal: buildTerminalMetadataFromHostHandle(attachment.handle) }),
            };
            const service = createDefaultPluginTerminalHostService(hostParams);
            const transcriptPath = join(happyHomeDir, 'same-native-provider-id.jsonl');
            await writeFile(transcriptPath, '');
            const operations = createClaudeUnifiedTerminalTurnOperations({
                ctx: createPluginContextFixture(service, createEventsFixture().service, {
                    sessionHooks: hooks, transcriptFileFollowAllowedPaths: [transcriptPath],
                }),
                directory: tmpdir(), happierSessionId: sessionId,
                hostPreference: observation === 'changed_preference' ? 'tmux' : 'herdr',
                launchEnv: { HAPPIER_CLAUDE_PATH: process.execPath }, permissionMode: 'default',
                launchIntent: { kind: 'resume_native', providerSessionId: 'same-native-provider-id' },
                knownProviderSession: { providerSessionId: 'same-native-provider-id', transcriptPath },
            });
            const providerEvents: Array<{ kind: string }> = [];
            let retainedObservationSettled!: () => void;
            const observationSettled = new Promise<void>(resolve => { retainedObservationSettled = resolve; });
            operations.subscribeProviderEvents(event => {
                providerEvents.push(event);
                if (event.kind === 'turn-cancelled') retainedObservationSettled();
            });
            try {
                await expect(operations.startProviderSession()).resolves.toMatchObject({
                    hostKind: 'herdr', hostSessionName: 'work', paneId: 'original-provider',
                });
                expect(inventory.inheritedSpawns).toBe(0);
                expect(api.requests.some(request => request.method === 'layout.apply' || request.method === 'pane.close')).toBe(false);
                expect(await readTerminalHostAttachmentInfo({ happyHomeDir, sessionId })).toEqual(attachment);
                // A surviving Claude process does not emit a new SessionStart.
                // Its authenticated primary observation, not the pane, proves the native ID.
                expect(operations.readProviderIdentity()).toEqual({ sessionId: null });
                const response = await fetch(`http://127.0.0.1:${oldEndpoint.port}/hook/${observation === 'statusline' ? 'statusline' : 'session-start'}`, {
                    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-happier-hook-secret': retainedSessionSecret },
                    body: JSON.stringify({
                        session_id: observation === 'foreign_hook' ? 'foreign-native-id' : 'same-native-provider-id',
                        hook_event_name: 'PostToolUse', transcript_path: transcriptPath,
                    }),
                });
                expect(response.status).toBe(200);
                // Statusline transport intentionally ACKs before its consumer runs.
                if (observation !== 'foreign_hook') await observationSettled;
                expect(operations.readProviderIdentity()).toEqual({
                    sessionId: observation === 'foreign_hook' ? null : 'same-native-provider-id',
                });
                expect(providerEvents.filter(event => event.kind === 'turn-cancelled')).toHaveLength(
                    observation === 'foreign_hook' ? 0 : 1,
                );
            } finally {
                await operations.disposeProviderSession('runtime_recovery');
                await lock.release();
                const layout = api.requests.find(request => request.method === 'layout.apply');
                const root = layout?.params.root as { command?: string[] } | undefined;
                const specPath = root?.command?.[2];
                if (specPath) { await unlink(specPath).catch(() => {}); await rmdir(dirname(specPath)).catch(() => {}); }
            }
        }));
    });

    it.skipIf(process.platform === 'win32').each(['borrowed', 'owned'] as const)(
        'refuses a metadata-recovered %s Herdr host on an unsupported running server before launching',
        async (lifecycle) => {
            await withTempDir('plugin-current-herdr-version-', async (happyHomeDir) => await withHerdrApi(async (api) => {
                inventory.socketPath = api.socketPath;
                inventory.inheritedSpawns = 0;
                inventory.startedServers = [];
                api.setServerVersion('0.9.1');
                api.panes.add('original-pane');
                const sessionId = 'session-recovered-version';
                const attachment = await writeTerminalHostAttachmentInfo({
                    happyHomeDir, sessionId, lifecycle,
                    handle: {
                        kind: 'herdr', sessionName: 'work', socketPath: api.socketPath,
                        terminalId: 'original-pane', paneId: 'original-pane',
                        attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' },
                    },
                });
                const service = createDefaultPluginTerminalHostService({
                    happyHomeDir, hasCapability: (capability) => capability === 'terminalHost', readSessionId: () => sessionId,
                    currentTerminalMetadata: {
                        terminal: buildTerminalMetadataFromRuntimeFlags({
                            mode: 'herdr', herdrSessionName: 'work', herdrSocketPath: api.socketPath,
                            herdrTerminalId: 'original-pane', herdrPaneId: 'original-pane', attachmentId: attachment.attachmentId,
                        }),
                        startedBy: 'terminal',
                    },
                });
                await expect(service.createOrAttachHost({
                    preference: 'herdr', sessionName: 'recovered-agent-label', workingDirectory: tmpdir(), isolatedEnv: true,
                    launch: { kind: 'agent-cli', agentId: 'claude', args: ['--version'], env: { HAPPIER_CLAUDE_PATH: process.execPath } },
                })).rejects.toMatchObject({ code: 'unsupported_server_version' });
                expect(inventory.inheritedSpawns).toBe(0);
                expect(inventory.startedServers).toEqual([]);
                expect(api.requests.some((request) => request.method === 'layout.apply' || request.method === 'pane.close')).toBe(false);
                expect([...api.panes]).toEqual(['original-pane']);
                await expect(readTerminalHostAttachmentInfo({ happyHomeDir, sessionId })).resolves.toEqual(attachment);
            }));
        },
    );

    it.skipIf(process.platform === 'win32').each([
        { hasCurrentFlags: false, requestedSessionName: 'default', expectedSessionName: 'work' },
        { hasCurrentFlags: false, requestedSessionName: 'explicit', expectedSessionName: 'explicit' },
        { hasCurrentFlags: true, requestedSessionName: 'default', expectedSessionName: 'work' },
    ])('uses verified placement and namespace precedence for $requestedSessionName with inherited flags=$hasCurrentFlags', async ({ hasCurrentFlags, requestedSessionName, expectedSessionName }) => {
        await withTempDir('plugin-current-terminal-', async (happyHomeDir) => await withHerdrApi(async (api) => {
            inventory.socketPath = api.socketPath;
            inventory.inheritedSpawns = 0;
            inventory.startedServers = [];
            const originalPane = hasCurrentFlags ? 'managed' : 'old-user-pane';
            api.panes.add(originalPane);
            const attachment = await writeTerminalHostAttachmentInfo({
                happyHomeDir, sessionId: 'session-existing-terminal', lifecycle: 'borrowed',
                handle: {
                    kind: 'herdr', sessionName: 'work', socketPath: api.socketPath,
                    terminalId: hasCurrentFlags ? 'terminal_1' : originalPane, paneId: originalPane,
                    attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' },
                },
            });
            const currentRuntime = hasCurrentFlags ? await resolveInheritedHerdrRuntime({
                terminalRuntime: { mode: 'herdr', herdrSessionName: 'work', attachmentId: attachment.attachmentId },
                env: { HERDR_ENV: '1', HERDR_SOCKET_PATH: api.socketPath, HERDR_PANE_ID: originalPane, HERDR_BIN_PATH: herdrBinary },
            }) : null;
            const service = createDefaultPluginTerminalHostService({
                happyHomeDir, hasCapability: (capability) => capability === 'terminalHost',
                readSessionId: () => 'session-existing-terminal',
                ...(currentRuntime ? { currentTerminalMetadata: {
                    terminal: buildTerminalMetadataFromRuntimeFlags(currentRuntime), startedBy: 'terminal' as const,
                } } : {}),
            });
            let handle: Awaited<ReturnType<typeof service.createOrAttachHost>> | null = null;
            try {
                const request = {
                    preference: 'herdr' as const, sessionName: requestedSessionName, label: 'happier-claude-recovered', workingDirectory: tmpdir(), isolatedEnv: true,
                    launch: { kind: 'agent-cli' as const, agentId: 'claude', args: ['--version'], env: { HAPPIER_CLAUDE_PATH: process.execPath } },
                };
                handle = await service.createOrAttachHost(request);
                expect(handle.sessionName).toBe(expectedSessionName);
                expect(inventory.startedServers).toEqual([]);
                expect(inventory.inheritedSpawns).toBe(hasCurrentFlags ? 1 : 0);
                expect(api.requests.filter((request) => request.method === 'layout.apply')).toHaveLength(hasCurrentFlags ? 0 : 1);
                expect(api.panes.has(originalPane)).toBe(true);
                await expect(readTerminalHostAttachmentInfo({ happyHomeDir, sessionId: 'session-existing-terminal' })).resolves.toMatchObject({
                    version: hasCurrentFlags ? 3 : 2,
                });
            } finally {
                if (handle) await service.dispose(handle, { kind: 'destroy_owned_host', reason: 'session_closed' });
                const layout = api.requests.find((request) => request.method === 'layout.apply');
                const root = layout?.params.root as { command?: string[] } | undefined;
                const specPath = root?.command?.[2];
                if (specPath) {
                    await unlink(specPath).catch(() => {});
                    await rmdir(dirname(specPath)).catch(() => {});
                }
            }
        }));
    });

    it.skipIf(process.platform === 'win32')('creates standalone Claude panes in the default Herdr server with the generated agent label', async () => {
        await withTempDir('plugin-default-herdr-', async (happyHomeDir) => await withHerdrApi(async (api) => {
            inventory.socketPath = api.socketPath;
            inventory.startedServers = [];
            const sessionId = 'standalone-claude-grouping';
            const service = createDefaultPluginTerminalHostService({
                happyHomeDir, hasCapability: (capability) => capability === 'terminalHost', readSessionId: () => sessionId,
            });
            const operations = createClaudeUnifiedTerminalTurnOperations({
                ctx: createPluginContextFixture(service, createEventsFixture().service),
                directory: tmpdir(), happierSessionId: sessionId, hostPreference: 'herdr',
                launchEnv: { HAPPIER_CLAUDE_PATH: process.execPath, CLAUDE_CODE_ENTRYPOINT: 'happier', CLAUDECODE: '1' }, permissionMode: 'default',
            });
            try {
                await expect(operations.startProviderSession()).resolves.toMatchObject({ hostKind: 'herdr', hostSessionName: 'default' });
                const layout = api.requests.find((request) => request.method === 'layout.apply');
                const root = layout?.params.root as { command?: string[] } | undefined;
                const launchSpec: unknown = JSON.parse(await readFile(root!.command![2]!, 'utf8'));
                expect(launchSpec).toMatchObject({ env: { CLAUDE_CODE_ENTRYPOINT: 'happier' } });
                expect(launchSpec).not.toMatchObject({ env: { CLAUDECODE: '1' } });
                expect(inventory.startedServers).toEqual([]);
                expect(api.requests.find((request) => request.method === 'layout.apply')?.params).toMatchObject({
                    tab_label: `happier-claude-${sessionId}`, root: { label: `happier-claude-${sessionId}` },
                });
                await expect(readTerminalHostAttachmentInfo({ happyHomeDir, sessionId })).resolves.toMatchObject({
                    version: 2, handle: { kind: 'herdr', sessionName: 'default' },
                });
            } finally {
                await operations.disposeProviderSession('session_closed');
                const layout = api.requests.find((request) => request.method === 'layout.apply');
                const root = layout?.params.root as { command?: string[] } | undefined;
                const specPath = root?.command?.[2];
                if (specPath) {
                    await unlink(specPath).catch(() => {});
                    await rmdir(dirname(specPath)).catch(() => {});
                }
            }
        }));
    });

    it.skipIf(process.platform === 'win32')('creates and retires a Claude session terminal on the selected Core socket', async () => {
        await withTempDir('plugin-herdr-core-', async happyHomeDir => await withHerdrCoreApi(async api => {
            await runAddedHostedSession({ environment: { ...process.env, HC_SOCKET: api.socketPath },
                workingDirectory: happyHomeDir, end() {} }, async () => {
                const sessionId = 'claude-on-core';
                const service = createDefaultPluginTerminalHostService({ happyHomeDir,
                    hasCapability: capability => capability === 'terminalHost', readSessionId: () => sessionId });
                const operations = createClaudeUnifiedTerminalTurnOperations({
                    ctx: createPluginContextFixture(service, createEventsFixture().service), directory: happyHomeDir,
                    happierSessionId: sessionId, hostPreference: 'herdr_core',
                    launchEnv: { HAPPIER_CLAUDE_PATH: process.execPath }, permissionMode: 'default',
                });
                try {
                    await expect(operations.startProviderSession()).resolves.toMatchObject({ hostKind: 'herdr_core' });
                    await expect(readTerminalHostAttachmentInfo({ happyHomeDir, sessionId })).resolves.toMatchObject({
                        version: 2, handle: { kind: 'herdr_core', socketPath: api.socketPath, terminalId: 't1' },
                    });
                } finally {
                    await operations.disposeProviderSession('session_closed');
                    const argv = api.requests.find(request => request.method === 'terminal.run')?.params.argv;
                    if (Array.isArray(argv) && typeof argv[2] === 'string') {
                        await unlink(argv[2]).catch(() => {});
                        await rmdir(dirname(argv[2])).catch(() => {});
                    }
                }
                expect(api.terminals.size).toBe(0);
                await expect(readTerminalHostAttachmentInfo({ happyHomeDir, sessionId })).resolves.toBeNull();
            });
        }));
    });

    it.skipIf(process.platform === 'win32')('retires a Claude Agent Manager terminal on its recorded socket despite a different ambient root', async () => {
        await withTempDir('plugin-agent-manager-', async happyHomeDir => {
            const sessionId = 'claude-on-agent-manager';
            const manager = { socketPath: join(happyHomeDir, 'tmux-root', `tmux-${process.getuid?.()}`, 'agentmgr'), live: false,
                command: undefined as string | undefined, specPath: undefined as string | undefined };
            inventory.agentManager = manager;
            inventory.tmuxEnabled = true;
            const service = createDefaultPluginTerminalHostService({ happyHomeDir,
                hasCapability: capability => capability === 'terminalHost', readSessionId: () => sessionId });
            const operations = createClaudeUnifiedTerminalTurnOperations({
                ctx: createPluginContextFixture(service, createEventsFixture().service), directory: happyHomeDir,
                happierSessionId: sessionId, hostPreference: 'agent_manager',
                launchEnv: { HAPPIER_CLAUDE_PATH: process.execPath }, permissionMode: 'default',
            });
            try {
                await expect(operations.startProviderSession()).resolves.toMatchObject({ hostKind: 'agent_manager' });
                expect(manager.live).toBe(true);
                expect(manager.command).toContain('terminal_launch_spec_runner.cjs');
                await expect(readTerminalHostAttachmentInfo({ happyHomeDir, sessionId })).resolves.toMatchObject({
                    version: 2, handle: { kind: 'agent_manager', socketPath: manager.socketPath, terminalId: '0123abcd' },
                });
                await operations.disposeProviderSession('session_closed');
                expect(manager.live).toBe(false);
                await expect(readTerminalHostAttachmentInfo({ happyHomeDir, sessionId })).resolves.toBeNull();
            } finally {
                try {
                    await operations.disposeProviderSession('session_closed');
                } finally {
                    if (manager.specPath) {
                        await unlink(manager.specPath).catch(() => {});
                        await rmdir(dirname(manager.specPath)).catch(() => {});
                    }
                    inventory.tmuxEnabled = false;
                    inventory.agentManager = null;
                }
            }
        });
    });

    it('retains persistence and host cleanup failures when a created pane cannot be stopped', async () => {
        await withHerdrApi(async (api) => {
            inventory.socketPath = api.socketPath;
            api.faults.set('pane.close', 'error');
            const adapter = createHerdrTerminalHostAdapter({
                binary: 'herdr', sessionName: 'work', actionTimeoutMs: 500, startupTimeoutMs: 500,
            });
            const service = createPluginTerminalHostService({
                hasCapability: (capability) => capability === 'terminalHost',
                resolveTerminalHost: (preference) => resolveTerminalHost({
                    preference, platform: { os: 'linux', arch: process.arch }, adapters: { herdr: adapter },
                    tmuxAvailable: false, zellijAvailable: false,
                }),
                resolveAgentCliLaunch: (launch) => requireAgentCliLaunchSpec(launch.agentId, {
                    processEnv: { HAPPIER_CLAUDE_PATH: process.execPath },
                }),
                // The socket cannot be a directory: exercise the real attachment filesystem owner.
                onHostCreated: async (handle) => {
                    await writeTerminalHostAttachmentInfo({ happyHomeDir: api.socketPath, sessionId: 'test-session', handle });
                },
                disposeHost: async ({ handle }) => await adapter.dispose(handle),
            });
            try {
                const error = await service.createOrAttachHost({
                    preference: 'herdr', sessionName: 'work', workingDirectory: tmpdir(), isolatedEnv: true,
                    launch: { kind: 'agent-cli', agentId: 'claude', args: ['--version'] },
                }).catch((failure: unknown) => failure);
                expect(error).toBeInstanceOf(AggregateError);
                expect(error).toMatchObject({
                    errors: [expect.objectContaining({ code: 'ENOTDIR' }), expect.objectContaining({ code: 'pane.close_failed' })],
                });
                expect([...api.panes]).toEqual(['managed']);
            } finally {
                const layout = api.requests.find((request) => request.method === 'layout.apply');
                const root = layout?.params.root as { command?: string[] } | undefined;
                const specPath = root?.command?.[2];
                if (specPath) {
                    await unlink(specPath).catch(() => {});
                    await rmdir(dirname(specPath)).catch(() => {});
                }
            }
        });
    });
});
