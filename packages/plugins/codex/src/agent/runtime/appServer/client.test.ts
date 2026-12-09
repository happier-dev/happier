import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import type {
    ExecService,
    PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import type {
    PluginJsonRpcClient,
    PluginJsonRpcConnectionSpec,
    PluginProtocolClientHandle,
    PluginProtocolClientSpec,
} from '@happier-dev/plugin-sdk/exec/protocol-clients';

import { createCodexAppServerLaunchPreparation, createCodexNativeAppServerClient, probeCodexRealtimeConversationFeature } from './client';
import { openCodexNativeAppServerSession } from './native';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { admitTestExecSpawn, prepareTestNativeSocketDirectory } from './client.test-support';
import { buildCodexAppServerConfigOverrides } from './config/overrides';
import { createCodexAppServerRealtimeConversation } from './realtime';
import { PLUGIN_MANIFEST } from '../../../manifest.js';
import { buildCodexCloudAuthFile } from '../../auth/services/openai/cloud/authFile.js';
import { createJsonRpcApplicationError } from '@happier-dev/plugin-sdk/exec/protocol-clients';
import { createCodexAppServerTurnFailure, readCodexAppServerFailureCause } from './turns/failure';
import { createStableRunnerPluginExecService, issueAgentNativeLaunchQualifierForHost } from '@/plugins/runtime/invocation/services/exec';
import { withCodexNativeStartupLock } from './nativeStartupLock';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { sanitizeNativeAgentSessionBoundaryError } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionBoundaryError';

type AgentNativeLaunchQualifier = NonNullable<NonNullable<Parameters<ExecService['spawn']>[1]>['nativeLaunch']>;

const osBoundary = vi.hoisted(() => ({ home: '' }));
vi.mock('node:os', async importOriginal => {
    const os = await importOriginal<typeof import('node:os')>();
    return { ...os, userInfo: () => ({ ...os.userInfo(), homedir: osBoundary.home }) };
});
beforeEach(async () => { osBoundary.home = await mkdtemp(join(tmpdir(), 'codex-client-startup-home-')); });
afterEach(async () => { await rm(osBoundary.home, { recursive: true, force: true }); });

function processResult(stdout: string, options?: Readonly<{
    exitCode?: number;
    stdoutTruncated?: boolean;
    stderrTruncated?: boolean;
    requestedBy?: PluginProcessResult['termination']['requestedBy'];
}>): PluginProcessResult {
    return {
        termination: {
            observed: { kind: 'exit', exitCode: options?.exitCode ?? 0 },
            requestedBy: options?.requestedBy ?? { kind: 'none' },
        },
        stdout: new TextEncoder().encode(stdout),
        stderr: new Uint8Array(),
        stdoutTruncated: options?.stdoutTruncated ?? false,
        stderrTruncated: options?.stderrTruncated ?? false,
    };
}

function createCapturingExec(
    clientOverrides: Partial<PluginJsonRpcClient> = {},
    featureListResult: PluginProcessResult | Error = processResult(
        'realtime_conversation                under development  false\n',
    ),
): Readonly<{
    exec: ExecService;
    specs: PluginProtocolClientSpec[];
    connections: PluginJsonRpcConnectionSpec[];
    requests: Array<Readonly<{ method: string; params: unknown; timeoutMs?: number | null }>>;
    notifications: Array<Readonly<{ method: string; params: unknown }>>;
    emitExit(result: PluginProcessResult): void;
}> {
    const specs: PluginProtocolClientSpec[] = [];
    const connections: PluginJsonRpcConnectionSpec[] = [];
    const requests: Array<Readonly<{ method: string; params: unknown; timeoutMs?: number | null }>> = [];
    const notifications: Array<Readonly<{ method: string; params: unknown }>> = [];
    let settleExit: ((result: PluginProcessResult) => void) | null = null;
    const wait = new Promise<PluginProcessResult>((resolve) => {
        settleExit = resolve;
    });
    const client: PluginJsonRpcClient = {
        async request(method, params, options) {
            requests.push({ method, params: params ?? {}, timeoutMs: options?.timeoutMs });
            return { ok: true };
        },
        async notify(method, params) {
            notifications.push({ method, params: params ?? {} });
        },
        onRequest() {
            return { dispose: () => undefined };
        },
        onNotification() {
            return { dispose: () => undefined };
        },
        onNotificationReceived: () => ({ dispose: () => undefined }),
        dispose: async () => undefined,
        ...clientOverrides,
    };
    const handle: PluginProtocolClientHandle<'jsonRpc'> = {
        client,
        process: {
            pid: 123,
            write: async () => undefined,
            closeStdin: async () => undefined,
            async waitForExit() { return (await this.wait()).termination; },
            wait: () => wait,
            onOutput: () => ({ dispose: () => undefined }),
            dispose: async () => undefined,
        },
        wait: () => wait,
        dispose: async () => undefined,
    };
    return {
        specs,
        connections,
        requests,
        notifications,
        emitExit(result) {
            settleExit?.(result);
        },
        exec: {
            withSpawnAdmission: admitTestExecSpawn,
            readEnvironment: () => ({}),
            run: vi.fn(async (request: Parameters<ExecService['run']>[0]) => {
                if (featureListResult instanceof Error) throw featureListResult;
                if (request.args.includes('--version')) return processResult('codex-cli 0.162.1');
                return featureListResult;
            }),
            systemTools: {
                resolve: vi.fn(async () => ({
                    executable: { kind: 'systemTool', id: 'codex-cli' },
                    executablePath: '/fixture/codex',
                })),
            },
            clients: {
                async connectJsonRpc(spec: PluginJsonRpcConnectionSpec) {
                    connections.push(spec);
                    let close!: () => void;
                    const closed = new Promise<void>(resolve => { close = resolve; });
                    return { client, closed, async dispose() { close(); } };
                },
                spawn: async (spec: PluginProtocolClientSpec) => {
                    specs.push(spec);
                    return handle;
                },
            },
        } as unknown as ExecService,
    };
}

describe('createCodexAppServerClient', () => {
    it('composes runner native qualification and real spawn admission for protocol and plain children', async () => {
        const lockPath = join(osBoundary.home, '.happier-codex-native-startup.lock');
        // Substitute only daemon launch authorization and the native executable.
        // Runner Exec, qualifier validation, JSON-RPC, process and lock owners stay real.
        const script = `
            const fs = require('node:fs');
            const facts = () => ({ native: process.env.NATIVE_MATERIAL === 'present',
                lockHeld: fs.existsSync(process.env.STARTUP_LOCK) });
            if (process.argv.includes('features')) process.stdout.write('realtime_conversation under development false');
            else if (process.argv.includes('--version')) process.stdout.write('codex-cli 0.162.1');
            else if (process.argv.includes('plain')) process.stdout.write(JSON.stringify(facts()));
            else {
                let initialized;
                require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
                    const request = JSON.parse(line);
                    if (request.method === 'initialize') initialized = facts();
                    if (request.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id,
                        result: request.method === 'fixture/inspect' ? initialized : {} }) + '\\n');
                });
            }
        `;
        const exec = createStableRunnerPluginExecService({
            signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            agentCli: { async checkReadiness(request) { return { launchable: request.candidates.map(agentId => ({ agentId })) }; } },
            resolveExecutable: async () => { throw new Error('No host executable resolution expected'); },
            async resolveSystemTool(request) {
                return { resolutionId: 'codex-fixture', launch: { command: process.execPath, args: [], env: {} }, result: { executable: { kind: 'systemTool', id: request.toolId },
                    executablePath: process.execPath } };
            },
            async authorizeLaunch(request, options, resolutionId) {
                expect(resolutionId).toBe('codex-fixture');
                return { command: process.execPath, args: ['-e', script, '--', ...(request.args ?? [])],
                    cwd: osBoundary.home, env: { STARTUP_LOCK: lockPath,
                        ...(options?.agentNativeLaunch ? { NATIVE_MATERIAL: 'present' } : {}) }, release() {} };
            },
        });
        const nativeLaunch = issueAgentNativeLaunchQualifierForHost(exec);
        const client = await createCodexNativeAppServerClient({
            exec, nativeLaunch, cwd: osBoundary.home,
            processEnv: { CODEX_HOME: osBoundary.home, CODEX_SQLITE_HOME: osBoundary.home },
        });
        try {
            expect(await client.request('fixture/inspect')).toEqual({ native: true, lockHeld: true });
            await expect(access(lockPath)).rejects.toMatchObject({ code: 'ENOENT' });
        } finally { await client.dispose(); }
        const tool = await exec.systemTools.resolve({ toolId: 'codex-cli', purpose: 'Exercise shared-server plain native spawning' });
        const result = await withCodexNativeStartupLock(async (_overrides, admit) =>
            await exec.withSpawnAdmission(admit, async scoped => {
                const child = await scoped.spawn({ executable: tool.executable, args: ['plain'] }, { nativeLaunch });
                try { return await child.wait(); } finally { await child.dispose(); }
            }), undefined, undefined, { processEnv: {}, deferUntilSpawn: true });
        expect(JSON.parse(new TextDecoder().decode(result.stdout))).toEqual({ native: true, lockHeld: true });
        await expect(access(lockPath)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it.each(['spawn', 'initialize'] as const)(
        'retains the initiating failure beneath realtime startup wrapping at %s', async stage => {
            const original = stage === 'spawn'
                ? Object.assign(new Error('Native socket refused: api_key=PRIVATE_SOCKET'), { code: 'EACCES', syscall: 'connect' })
                : createJsonRpcApplicationError({ method: 'initialize', code: -32603,
                    message: 'Native initialization rejected: Bearer private-provider-token' });
            const capture = createCapturingExec({
                async request() { throw original; },
            });
            if (stage === 'spawn') capture.exec.clients.spawn = async () => { throw original; };
            const result: unknown = await createCodexNativeAppServerClient({ exec: capture.exec, processEnv: {} })
                .catch(error => error);
            const conversation = createCodexAppServerRealtimeConversation({ getClient: async () => { throw result; },
                getThreadId: () => 'thread-1', isDisposed: () => false });
            expect(await conversation.inspect()).toMatchObject({ status: 'unavailable',
                diagnostic: { code: 'codex_realtime_launch_enablement_unavailable' } });
            const failure = createCodexAppServerTurnFailure({ phase: 'client_start', value: result });
            expect(failure).toMatchObject({ code: stage === 'spawn' ? 'agent_startup_transport_failed' : 'agent_startup_rpc_rejected' });
            expect(readCodexAppServerFailureCause(failure)).toMatchObject(stage === 'spawn'
                ? { code: 'EACCES', phase: 'client_start' }
                : { providerErrorCode: -32603, phase: 'client_start', providerErrorMessage: expect.stringContaining('JSON-RPC -32603') });
            expect(JSON.stringify(failure)).not.toContain('PRIVATE_');
            expect(JSON.stringify(failure)).not.toContain('private-provider-token');
        });

    it('preserves a member-runnable refusal through real native startup without retrying or private error data', async () => {
        const capture = createCapturingExec();
        capture.exec.prepareNativeSocketDirectory = async () => {
            throw new PluginError({ code: 'plugin_exec_native_socket_unavailable', message: 'Placed fixture' });
        };
        const refusal = new PluginError({ code: 'agent_cli_not_runnable', retryable: false,
            message: 'PRIVATE_OWNER_HOME /private/agent', details: { agentId: 'codex', private: 'PRIVATE_TOKEN' } });
        vi.mocked(capture.exec.run).mockRejectedValue(refusal);
        // Exec is the genuine process boundary; shared server, native startup and sanitizers are real.
        const context = { signal: new AbortController().signal, services: { exec: capture.exec,
            logger: { debug() {}, warn() {} }, sessions: { current: null } },
            session: { id: 'member-startup', services: {} },
            workState: { publisher: () => ({ publish: async () => ({ status: 'applied', revision: 'fixture-plan' }) }) },
        } as unknown as AgentSessionRuntimeContext;
        const guestHome = join(osBoundary.home, 'nonexistent-guest-home');
        const error: unknown = await openCodexNativeAppServerSession({ kind: 'create', sessionId: 'member-startup',
            cwd: osBoundary.home, launchEnvironment: { values: { CODEX_HOME: guestHome, CODEX_SQLITE_HOME: guestHome }, unset: [] },
        }, context).then(async runtime => { await runtime.dispose(); return null; }, error => error);
        expect(error).toMatchObject({ code: 'agent_cli_not_runnable', retryable: false });
        expect(JSON.stringify(error)).not.toContain('PRIVATE_');
        expect((error as Error).message).toMatch(/install.*managed runtime/iu);
        expect(capture.exec.run).toHaveBeenCalledTimes(1);
        expect(capture.specs).toEqual([]);
    });

    it.each(['create', 'fork'] as const)('preserves the confinement refusal through native Session %s startup sanitization before spawn', async kind => {
        const capture = createCapturingExec();
        capture.exec.prepareNativeSocketDirectory = prepareTestNativeSocketDirectory;
        vi.spyOn(capture.exec, 'run').mockImplementation(async request => processResult(request.args.includes('--version')
            ? 'codex-cli 0.167.0' : 'realtime_conversation under development false'));
        // Exec substitutes native OS/process services; the native Session,
        // runtime initialization and error sanitization remain real.
        const context = { signal: new AbortController().signal, services: { exec: capture.exec,
            logger: { debug() {}, warn() {} }, sessions: { current: null } },
            session: { id: 'restricted-startup', services: {} },
            workState: { publisher: () => ({ publish: async () => ({ status: 'applied', revision: 'fixture-plan' }) }) },
        } as unknown as AgentSessionRuntimeContext;
        const failure: unknown = await openCodexNativeAppServerSession({
            ...(kind === 'create' ? { kind: 'create' as const } : { kind: 'fork' as const,
                source: { sessionId: 'source-session', providerSessionId: '11111111-1111-4111-8111-111111111111' } }),
            sessionId: 'restricted-startup', cwd: osBoundary.home,
            launchEnvironment: { values: { CODEX_HOME: osBoundary.home, CODEX_SQLITE_HOME: osBoundary.home }, unset: [] },
            configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
                permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {},
                allowedTools: ['mcp__context7__resolve-library-id'], unlistedTools: 'deny' },
            mcpServers: { context7: { command: '/fixture/context7', enabledTools: ['resolve-library-id'] } },
        }, context).then(async runtime => { await runtime.dispose(); return null; }, error => error);
        expect(failure).toMatchObject({ code: 'codex_tool_restriction_unsupported_runtime',
            message: expect.stringContaining('qualified for tool confinement'), diagnostic: {
                code: 'codex_tool_restriction_unsupported_runtime', severity: 'error',
                message: expect.stringContaining('qualified for tool confinement'),
            } });
        expect(classifyPrimarySessionRuntimeIssue({ cause: 'session_error',
            error: sanitizeNativeAgentSessionBoundaryError(failure, true) }).code)
            .toBe('codex_tool_restriction_unsupported_runtime');
        expect(capture.specs).toEqual([]);
        expect(capture.connections).toEqual([]);
    });

    it.each(['config/read', 'auth', 'models'] as const)('releases native admission before pending %s without a first turn', async stage => {
        let release!: () => void;
        let enter!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const entered = new Promise<void>(resolve => { enter = resolve; });
        const pause = async (point: typeof stage) => { if (stage === point) { enter(); await held; } };
        const methods: string[] = [];
        const capture = createCapturingExec({
            async request(method): Promise<JsonValue> {
                methods.push(method);
                if (method === 'initialize') return { userAgent: 'happier_cli/0.162.1 (fixture)' };
                await pause('config/read');
                return { config: { mcp_servers: {}, features: { code_mode: { excluded_tool_namespaces: ['functions'] } } } };
            },
        }, processResult(''));
        capture.exec.run = async request => {
            if (request.args.includes('models')) { await pause('models'); return processResult('{"models":[]}'); }
            if (request.args.includes('--version')) return processResult('codex-cli 0.162.1');
            return processResult('');
        };
        const opening = createCodexNativeAppServerClient({ exec: capture.exec, processEnv: {}, toolRestrictionRequired: true,
            nativeHome: { readFiles: async () => { await pause('auth'); return {}; } } });
        let first: Awaited<typeof opening> | undefined;
        let second: Awaited<typeof opening> | undefined;
        try {
            await entered;
            await expect(access(join(osBoundary.home, '.happier-codex-native-startup.lock'))).rejects.toMatchObject({ code: 'ENOENT' });
            second = await createCodexNativeAppServerClient({ exec: createCapturingExec().exec, processEnv: {} });
            expect(methods).toContain('initialize');
            expect(methods).not.toContain('turn/start');
        } finally {
            release();
            first = await opening;
            await first.dispose();
            await second?.dispose();
        }
    });

    it('opens a historical native fork with Session MCP credentials scoped to its RPC', async () => {
        const capture = createCapturingExec({
            async request(method, params): Promise<JsonValue> {
                capture.requests.push({ method, params });
                if (method === 'initialize') return { userAgent: 'happier_cli/0.162.1 (fixture)' };
                if (method.startsWith('thread/')) return { thread: { id: '22222222-2222-4222-8222-222222222222' } };
                return {};
            },
        });
        const context = { signal: new AbortController().signal, services: { exec: capture.exec,
            logger: { debug() {}, warn() {} }, sessions: { current: null } },
            session: { id: 'fork-mcp', services: {} },
            workState: { publisher: () => ({ publish: async () => ({ status: 'applied', revision: 'fixture-plan' }) }) },
        } as unknown as AgentSessionRuntimeContext;
        const runs = vi.mocked(capture.exec.run);
        // A stdio-only native fixture needs no Unix socket service.
        runs.mockImplementation(async request => processResult(request.args.includes('--version') ? 'codex-cli 0.130.0' : ''));

        const runtime = await openCodexNativeAppServerSession({
            kind: 'fork', sessionId: 'fork-mcp', cwd: osBoundary.home,
            source: {
                sessionId: 'source-session',
                providerSessionId: '11111111-1111-4111-8111-111111111111',
                target: { turnId: 'host-turn-2', providerCheckpoint: 'codex-turn-2' },
            },
            launchEnvironment: { values: { CODEX_HOME: osBoundary.home, CODEX_SQLITE_HOME: osBoundary.home }, unset: [] },
            mcpServers: { happier: { command: 'fixture-bridge', env: { HAPPIER_SESSION_MCP_BEARER: 'fixture-fork-mcp-bearer' } } },
        }, context);
        try {
            expect(capture.specs.length).toBeGreaterThan(0);
            expect(capture.specs.flatMap(spec => spec.launch.args).join(' ')).not.toContain('fixture-fork-mcp-bearer');
            expect(vi.mocked(capture.exec.run).mock.calls.flatMap(([request]) => request.args).join(' ')).not.toContain('fixture-fork-mcp-bearer');
            expect(capture.requests.find(request => request.method === 'thread/fork')?.params).toMatchObject({
                lastTurnId: 'codex-turn-2',
                config: {
                    'mcp_servers.happier.command': 'fixture-bridge',
                    'mcp_servers.happier.env': { HAPPIER_SESSION_MCP_BEARER: 'fixture-fork-mcp-bearer' },
                },
            });
        } finally {
            await runtime.dispose();
        }
    });

    it('launches one byte-equal app-server for Sessions that differ only in late-bound inputs and binds them at thread/start', async () => {
        // A parked app-server is adopted only when its launch is byte-equal to the Session's.
        // Exec is the genuine process boundary; the native Session, runtime and launch builder stay real.
        const codexHome = join(osBoundary.home, 'codex-home');
        await mkdir(codexHome, { recursive: true });
        await writeFile(join(codexHome, 'config.toml'), '[mcp_servers.usermcp]\ncommand = "/fixture/user-mcp"\n');
        const open = async (variant: Readonly<{ model: string; permission: 'default' | 'read-only'; mcp: string; instructions: string; codeMode: boolean }>) => {
            const capture = createCapturingExec({
                async request(method, params): Promise<JsonValue> {
                    capture.requests.push({ method, params: params ?? {} });
                    if (method === 'initialize') return { userAgent: 'happier_cli/0.162.1 (fixture)' };
                    if (method.startsWith('thread/')) return { thread: { id: '11111111-1111-4111-8111-111111111111' } };
                    return {};
                },
            });
            // A runtime without Unix shared control takes the stdio launch the holder hand-off adopts.
            vi.spyOn(capture.exec, 'run').mockImplementation(async request => processResult(request.args.includes('--version')
                ? 'codex-cli 0.130.0' : 'realtime_conversation under development false'));
            const context = { signal: new AbortController().signal, services: { exec: capture.exec,
                logger: { debug() {}, warn() {} }, sessions: { current: null },
                settings: { forScope: () => ({ get: async (key: string) => key === 'codexCodeModeEnabled' ? 'on' : null }) } },
                session: { id: 'late-bind', services: {
                    features: { isEnabled: (key: string) => key === 'sessions.codeMode' && variant.codeMode },
                } },
                workState: { publisher: () => ({ publish: async () => ({ status: 'applied', revision: 'fixture-plan' }) }) },
            } as unknown as AgentSessionRuntimeContext;
            const runtime = await openCodexNativeAppServerSession({
                kind: 'create', sessionId: 'late-bind', cwd: osBoundary.home,
                launchEnvironment: { values: { CODEX_HOME: codexHome }, unset: [] },
                configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: variant.model, updatedAtMs: 0 },
                    permissionIntent: { value: variant.permission, updatedAtMs: 0 }, options: {} },
                mcpServers: { [variant.mcp]: { command: `/fixture/${variant.mcp}` } },
                startupInstructions: { v: 1, id: 'instructions', revision: 1, instructions: variant.instructions },
            } as Parameters<typeof openCodexNativeAppServerSession>[0], context);
            await runtime.dispose();
            return capture;
        };
        const first = await open({ model: 'gpt-5.4', permission: 'default', mcp: 'alpha', instructions: 'first', codeMode: true });
        const second = await open({ model: 'gpt-5.5', permission: 'read-only', mcp: 'beta', instructions: 'second', codeMode: false });

        expect(first.specs).toHaveLength(1);
        expect(second.specs).toHaveLength(1);
        expect(second.specs[0]?.launch).toEqual(first.specs[0]?.launch);
        expect(JSON.stringify(first.specs[0]?.launch)).not.toMatch(/mcp_servers|fixture/u);
        const threadConfig = (capture: typeof first) => JSON.stringify(
            (capture.requests.find(request => request.method === 'thread/start')?.params as { config?: unknown } | undefined)?.config);
        expect(threadConfig(first)).toContain('/fixture/alpha');
        expect(threadConfig(second)).toContain('/fixture/beta');
        expect(JSON.parse(threadConfig(first))).toMatchObject({ 'mcp_servers.usermcp.enabled': false, 'features.code_mode.enabled': true });
        expect(JSON.parse(threadConfig(second))).not.toHaveProperty(['features.code_mode.enabled']);
    });

    it('leaves cold stdio admission available during a pending feature probe and after native readiness', async () => {
        const capture = createCapturingExec();
        let releaseProbe!: () => void;
        let probeEntered!: () => void;
        const held = new Promise<void>(resolve => { releaseProbe = resolve; });
        const entered = new Promise<void>(resolve => { probeEntered = resolve; });
        let probes = 0;
        capture.exec.run = async request => {
            if (request.args?.includes('--version')) return processResult('codex-cli 0.162.1');
            if (++probes === 1) { probeEntered(); await held; }
            return processResult('realtime_conversation under development false');
        };
        const clients: Awaited<ReturnType<typeof createCodexNativeAppServerClient>>[] = [];
        const start = async () => {
            const client = await createCodexNativeAppServerClient({ exec: capture.exec, processEnv: {} });
            clients.push(client);
            return client;
        };
        const first = start();
        try {
            await entered;
            await expect(access(join(osBoundary.home, '.happier-codex-native-startup.lock'))).rejects.toMatchObject({ code: 'ENOENT' });
            const second = await start();
            await expect(second.request('test/ping')).resolves.toEqual({ ok: true });
            releaseProbe();
            await first;
            // Both initialized native handles remain alive: readiness, not exit,
            // must allow another cold start through the same physical lock.
            const third = await start();
            await expect(third.request('test/ping')).resolves.toEqual({ ok: true });
            expect(probes).toBe(3);
        } finally {
            releaseProbe();
            await first;
            await Promise.all(clients.map(client => client.dispose()));
        }
    });

    describe.each(['version', 'realtime'] as const)('%s probe ownership', (kind) => {
        function sessionProbe(executablePath: string, signal?: AbortSignal) {
            const { exec } = createCapturingExec();
            const tool = { executable: { kind: 'systemTool' as const, id: 'codex-cli' }, executablePath };
            vi.mocked(exec.systemTools.resolve).mockResolvedValue(tool);
            return {
                run: vi.mocked(exec.run),
                probe: () => kind === 'version'
                    ? createCodexAppServerLaunchPreparation(exec, signal).readVersion('native', {})
                    : probeCodexRealtimeConversationFeature({ exec, ...tool, env: {}, signal }),
            };
        }

        const original = kind === 'version' ? 'codex-cli 0.162.1' : '';
        const replacement = kind === 'version' ? 'codex-cli 0.167.0' : 'realtime_conversation stable true';
        const expected = kind === 'version' ? replacement : true;

        it('keeps the second Session probe alive when the first Session cancels', async () => {
            const executablePath = join(osBoundary.home, 'codex');
            await writeFile(executablePath, 'first binary');
            const controller = new AbortController();
            const first = sessionProbe(executablePath, controller.signal);
            const second = sessionProbe(executablePath, new AbortController().signal);
            const cancelled = new Error('first Session cancelled');
            const firstEntered = Promise.withResolvers<void>();
            const releaseSecond = Promise.withResolvers<void>();
            first.run.mockImplementation(async (_request, options) => {
                const signal = options?.signal;
                if (!signal) throw new Error('expected first Session signal');
                const result = new Promise<PluginProcessResult>((_resolve, reject) => {
                    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
                });
                firstEntered.resolve();
                return await result;
            });
            second.run.mockImplementation(async () => {
                await releaseSecond.promise;
                return processResult(replacement);
            });

            const firstOutcome = first.probe().catch(error => error);
            await firstEntered.promise;
            const secondOutcome = second.probe().catch(error => error);
            try {
                await vi.waitFor(() => expect(second.run).toHaveBeenCalledOnce());
            } finally {
                controller.abort(cancelled);
                releaseSecond.resolve();
                await expect(firstOutcome).resolves.toBe(cancelled);
                await expect(secondOutcome).resolves.toBe(expected);
            }
        });

        it('probes the replacement binary while the old binary probe is pending', async () => {
            const executablePath = join(osBoundary.home, 'codex');
            await writeFile(executablePath, 'first binary');
            const first = sessionProbe(executablePath);
            const second = sessionProbe(executablePath);
            const firstEntered = Promise.withResolvers<void>();
            const releaseFirst = Promise.withResolvers<void>();
            first.run.mockImplementation(async () => {
                firstEntered.resolve();
                await releaseFirst.promise;
                return processResult(original);
            });
            second.run.mockResolvedValue(processResult(replacement));

            const firstOutcome = first.probe();
            await firstEntered.promise;
            try {
                await writeFile(executablePath, 'replacement binary with different size');
                const secondOutcome = second.probe();
                try {
                    await vi.waitFor(() => expect(second.run).toHaveBeenCalledOnce());
                } finally {
                    releaseFirst.resolve();
                    await expect(secondOutcome).resolves.toBe(expected);
                }
            } finally {
                releaseFirst.resolve();
                await expect(firstOutcome).resolves.toBe(kind === 'version' ? original : false);
            }
        });
    });

    it.skipIf(process.platform !== 'linux')('starts both unrestricted stdio probes before native startup admission', async () => {
        const capture = createCapturingExec();
        const releaseFeatures = Promise.withResolvers<void>();
        const probes: string[] = [];
        const onStartupWaiting = vi.fn();
        vi.mocked(capture.exec.run).mockImplementation(async request => {
            probes.push(request.args.join(' '));
            if (request.args.includes('--version')) return processResult('codex-cli 0.162.1');
            await releaseFeatures.promise;
            return processResult('realtime_conversation under development false');
        });
        const starting = createCodexNativeAppServerClient({
            exec: capture.exec,
            cwd: osBoundary.home,
            processEnv: { CODEX_HOME: osBoundary.home, CODEX_SQLITE_HOME: osBoundary.home },
            onStartupWaiting,
        });
        try {
            await vi.waitFor(() => expect(probes.toSorted()).toEqual(['--version', 'features list']));
            expect(capture.specs).toHaveLength(0);
            await expect(access(join(osBoundary.home, '.happier-codex-native-startup.lock'))).rejects.toMatchObject({ code: 'ENOENT' });
        } finally {
            releaseFeatures.resolve();
            await (await starting).dispose();
        }
        expect(probes.toSorted()).toEqual(['--version', 'features list']);
        expect(onStartupWaiting).not.toHaveBeenCalledWith(true);
        expect(capture.specs[0]?.launch.args).toEqual(expect.arrayContaining(['--enable', 'realtime_conversation']));
    });

    it.each([
        { credentialStore: 'file', env: {}, accountProof: 'selected-account' },
        { credentialStore: 'keyring', env: {}, accountProof: undefined },
        { credentialStore: 'file', env: { CODEX_API_KEY: 'fixture-other-auth' }, accountProof: undefined },
    ])('binds confined model evidence to the Session materialized Account and launch environment ($credentialStore, $accountProof)', async ({ credentialStore, env, accountProof }) => {
        const capture = createCapturingExec({
            async request(method): Promise<JsonValue> {
                if (method === 'initialize') return { userAgent: 'happier_cli/0.162.1 (fixture)' };
                return { config: { cli_auth_credentials_store: credentialStore, mcp_servers: {},
                    features: { code_mode: { excluded_tool_namespaces: ['functions'] } } } };
            },
        }, processResult(JSON.stringify({ models: [{ slug: 'fixture-model', tool_mode: 'code_mode_only' }] })));
        const authBytes = new TextEncoder().encode(JSON.stringify(buildCodexCloudAuthFile({
            accessToken: 'fixture-access', idToken: null, accountId: 'selected-account', lastRefreshIso: '2026-10-26T00:00:00.000Z',
        })));
        const client = await createCodexNativeAppServerClient({
            exec: capture.exec, cwd: '/workspace', processEnv: { CODEX_HOME: '/session/materialized', SESSION_PROXY: 'fixture', ...env },
            toolRestrictionRequired: true,
            nativeHome: { readFiles: async () => ({ 'auth.json': authBytes }) },
        });
        try {
            expect(client.launchFeatures.toolRestrictionAccountId).toBe(accountProof);
            expect(client.launchFeatures.toolRestrictionSupportedModelIds).toEqual(['fixture-model']);
            const probes = vi.mocked(capture.exec.run).mock.calls.filter(([request]) => request.args.includes('models'));
            expect(probes).toHaveLength(1);
            expect(probes[0]?.[0].env).toEqual(capture.specs[0]?.launch.env);
            expect(probes[0]?.[0].env).toMatchObject({ CODEX_HOME: '/session/materialized', SESSION_PROXY: 'fixture' });
        } finally { await client.dispose(); }
    });
    it.skipIf(process.platform !== 'linux')('leaves the configured SQLite root unpinned and admits both warm stdio clients before either initializes', async () => {
        await mkdir(join(osBoundary.home, '.codex'));
        await writeFile(join(osBoundary.home, '.codex', 'config.toml'), 'cli_auth_credentials_store = "keyring"\n');
        const cwd = join(osBoundary.home, 'project');
        await mkdir(join(cwd, '.git'), { recursive: true });
        await writeFile(join(cwd, '.git', 'HEAD'), 'ref: refs/heads/main\n');
        const sqliteHome = join(osBoundary.home, 'shared-sqlite');
        const processEnv = { CODEX_HOME: join(osBoundary.home, 'auth'), CODEX_SQLITE_HOME: join(osBoundary.home, 'decoy') };
        await mkdir(processEnv.CODEX_HOME);
        await writeFile(join(processEnv.CODEX_HOME, 'config.toml'), 'sqlite_home = "../shared-sqlite"\n');
        await mkdir(sqliteHome);
        const captures = [0, 1, 2].map(() => createCapturingExec());
        for (const capture of captures) {
            vi.spyOn(capture.exec, 'run').mockImplementation(async request => processResult(request.args[0] === '--version'
                ? 'codex-cli 0.162.1\n' : ''));
        }
        await writeFile(join(sqliteHome, 'state_5.sqlite'), 'SQLite format 3\0');
        const first = await createCodexNativeAppServerClient({ exec: captures[0]!.exec, processEnv, cwd });
        await first.dispose();
        let release = () => {};
        const initialized = new Promise<void>(resolve => { release = resolve; });
        const entered: number[] = [];
        for (const [index, capture] of captures.slice(1).entries()) {
            vi.spyOn(capture.exec.clients, 'spawn').mockImplementation(async (spec) => {
                expect(spec.launch.args).not.toContainEqual(expect.stringMatching(/^sqlite_home=/u));
                expect(spec.launch.env.CODEX_SQLITE_HOME).toBe(processEnv.CODEX_SQLITE_HOME);
                const handle = createCapturingExec({ async request(method) {
                    if (method === 'initialize') { entered.push(index); await initialized; }
                    return { ok: true };
                } });
                return await handle.exec.clients.spawn(spec);
            });
        }
        const opening = Promise.allSettled(captures.slice(1).map(capture => createCodexNativeAppServerClient({ exec: capture.exec, processEnv, cwd })));
        try { await vi.waitFor(() => expect(entered).toHaveLength(2)); }
        finally {
            release();
            const results = await opening;
            await Promise.all(results.map(async result => { if (result.status === 'fulfilled') await result.value.dispose(); }));
            expect(results.every(result => result.status === 'fulfilled')).toBe(true);
        }
    });
    it('accepts the qualified runtime for confinement while managed acquisition follows stable', async () => {
        const recipe = PLUGIN_MANIFEST.contributes.agents[0]?.cli.install.managed;
        expect(recipe).toMatchObject({ kind: 'github_release_binary', githubRepo: 'openai/codex' });
        expect(recipe).not.toHaveProperty('releaseTag');
        const version = '0.162.1';
        const capture = createCapturingExec({
            async request(method): Promise<JsonValue> {
                if (method === 'initialize') return { userAgent: `happier_cli/${version} (fixture)` };
                return { config: { mcp_servers: {}, features: { code_mode: { excluded_tool_namespaces: ['functions'] } } } };
            },
        }, processResult(JSON.stringify({ models: [{ slug: 'fixture', tool_mode: 'code_mode_only' }] })));
        const client = await createCodexNativeAppServerClient({
            exec: capture.exec, processEnv: {}, toolRestrictionRequired: true,
            configOverrides: buildCodexAppServerConfigOverrides({}, { unlistedTools: 'deny', allowedTools: [] }).processOverrides,
        });
        await client.dispose();
    });
    it('preserves typed host native launch refusals when realtime is advertised', async () => {
        const capture = createCapturingExec({}, processResult('realtime_conversation stable true\n'));
        const refusal = new PluginError({ code: 'native_environment_launch_required', message: 'Native launch was refused' });
        vi.spyOn(capture.exec.clients, 'spawn').mockRejectedValueOnce(refusal);
        await expect(createCodexNativeAppServerClient({ exec: capture.exec, processEnv: {} })).rejects.toBe(refusal);
    });
    it.each([undefined, { kind: 'daemonProxy' as const }])('qualifies only a cold stdio launch, preserving nonactivating probes and proxy attachment (%j)', async (transport) => {
        const capture = createCapturingExec();
        const spawn = vi.spyOn(capture.exec.clients, 'spawn');
        // Opaque host-issued value represented only at the genuine Exec boundary.
        const nativeLaunch = Object.freeze({}) as AgentNativeLaunchQualifier;
        const controller = new AbortController();
        const client = await createCodexNativeAppServerClient({
            exec: capture.exec, processEnv: {}, nativeLaunch, signal: controller.signal,
            ...(transport ? { transport } : {}),
        });
        expect(spawn.mock.calls[0]?.[1]).toEqual({
            signal: controller.signal,
            ...(transport ? {} : { nativeLaunch }),
        });
        for (const call of vi.mocked(capture.exec.run).mock.calls) {
            expect(call[1]).toEqual({ signal: controller.signal });
        }
        await client.dispose();
    });
    it('refuses enabled native MCP entries from the selected session cwd outside the injected subset', async () => {
        const capture = createCapturingExec({
            async request(method, params): Promise<JsonValue> {
                if (method === 'initialize') return { userAgent: 'happier_cli/0.162.1 (fixture)' };
                const selectedCwd = params !== null && typeof params === 'object' && !Array.isArray(params)
                    && 'cwd' in params && params.cwd === '/workspace';
                return { config: { mcp_servers: selectedCwd ? { projectOnly: { enabled: true } } : {}, features: { code_mode: { excluded_tool_namespaces: ['functions'] } } } };
            },
        }, processResult(JSON.stringify({ models: [{ slug: 'fixture', tool_mode: 'code_mode_only' }] })));
        await expect(createCodexNativeAppServerClient({
            exec: capture.exec, cwd: '/workspace', processEnv: {}, toolRestrictionRequired: true,
            toolRestrictionAllowedMcpServerKeys: [],
        })).rejects.toMatchObject({ code: 'codex_tool_restriction_unsupported_runtime' });
    });
    it.each(['0.159.2', '0.175.0'])('refuses empty-deny confinement before launching unverified runtime %s', async (version) => {
        const capture = createCapturingExec({
            async request(method): Promise<JsonValue> {
                if (method === 'initialize') return { userAgent: `happier_cli/${version} (fixture)` };
                return { config: { features: { code_mode: { excluded_tool_namespaces: ['functions'] } } } };
            },
        });
        vi.spyOn(capture.exec, 'run').mockImplementation(async request => processResult(request.args.includes('--version')
            ? `codex-cli ${version}` : 'realtime_conversation under development false'));
        await expect(createCodexNativeAppServerClient({
            exec: capture.exec, processEnv: {},
            toolRestrictionRequired: true,
            configOverrides: buildCodexAppServerConfigOverrides({}, { unlistedTools: 'deny', allowedTools: [] }).processOverrides,
        })).rejects.toMatchObject({
            code: 'codex_tool_restriction_unsupported_runtime',
            message: expect.stringContaining('qualified for tool confinement'),
        });
        expect(capture.specs).toEqual([]);
        expect(capture.connections).toEqual([]);
    });
    it('serializes the native spawn through initialization without locking ongoing clients', async () => {
        // Exec is the host-owned process/protocol boundary. Simulate the native
        // SQLite startup exclusion there, retaining the plugin's real admission.
        let nativeInitializing = false;
        let releaseInitialization: () => void = () => undefined;
        const initializationReady = new Promise<void>(resolve => { releaseInitialization = resolve; });
        const captures = [0, 1].map(() => createCapturingExec({
            async request(method) {
                if (method === 'initialize') {
                    await initializationReady;
                    nativeInitializing = false;
                }
                return { ok: true };
            },
        }));
        for (const capture of captures) {
            const spawn = capture.exec.clients.spawn.bind(capture.exec.clients);
            vi.spyOn(capture.exec.clients, 'spawn').mockImplementation(async (spec, options) => {
                if (nativeInitializing) throw new Error('native_sqlite_startup_conflict');
                nativeInitializing = true;
                return await spawn(spec, options);
            });
        }
        const clients: Awaited<ReturnType<typeof createCodexNativeAppServerClient>>[] = [];
        const debug = vi.fn();
        const opening = Promise.allSettled(captures.map(async capture => {
            const client = await createCodexNativeAppServerClient({ exec: capture.exec, processEnv: {}, logger: { debug } });
            clients.push(client);
            return await client.request('test/ping');
        }));
        try {
            await vi.waitFor(() => expect(debug.mock.calls.filter(([message]) => message === 'Codex native startup is waiting for another start')).toHaveLength(1));
            releaseInitialization();
            const outcomes = await opening;
            expect(outcomes).toEqual([
                { status: 'fulfilled', value: { ok: true } },
                { status: 'fulfilled', value: { ok: true } },
            ]);
            expect(debug.mock.calls.filter(([message]) => message === 'Codex native startup is waiting for another start')).toHaveLength(1);
            // Admission can observe an occupied path before its owner record
            // is readable. The canonical reporter preserves that as null.
            const observation = debug.mock.calls.find(([message]) => message === 'Codex native startup is waiting for another start')?.[1];
            expect(debug).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
                waitedForMs: expect.any(Number),
            }));
            expect(observation).toEqual(expect.objectContaining(observation?.pid === null
                ? { pid: null, heldForMs: null }
                : { pid: process.pid, heldForMs: expect.any(Number) }));
        } finally {
            releaseInitialization();
            await opening;
            await Promise.all(clients.map(client => client.dispose()));
        }
    });

    it('attaches to the native daemon through managed WebSocket framing without probing or starting an app-server', async () => {
        const capture = createCapturingExec();
        const client = await createCodexNativeAppServerClient({ exec: capture.exec, processEnv: {}, transport: { kind: 'daemonProxy' } });
        try {
            expect(capture.specs).toHaveLength(1);
            expect(capture.specs[0]).toMatchObject({ kind: 'jsonRpc', framing: 'webSocket', launch: { args: ['app-server', 'proxy'] } });
            expect(capture.exec.run).not.toHaveBeenCalled();
            expect(capture.requests[0]).toMatchObject({ method: 'initialize' });
        } finally { await client.dispose(); }
    });

    it.each([true, false])('reads the daemon’s own SQLite store when native config exposes it (%s)', async configured => {
        const sqliteHome = join(osBoundary.home, 'native-store');
        const capture = createCapturingExec({ async request(method): Promise<JsonValue> {
            if (method === 'configRequirements/read') return { requirements: null };
            if (method === 'config/read') return { config: configured ? { sqlite_home: sqliteHome } : {} };
            return {};
        } });
        const client = await createCodexNativeAppServerClient({
            exec: capture.exec,
            cwd: osBoundary.home,
            processEnv: { CODEX_HOME: osBoundary.home, CODEX_SQLITE_HOME: join(osBoundary.home, 'decoy-store') },
            transport: { kind: 'daemonProxy' },
        });
        try {
            expect(client.readRuntimeSqliteHome).toBeTypeOf('function');
            if (configured) await expect(client.readRuntimeSqliteHome?.()).resolves.toBe(sqliteHome);
            else await expect(client.readRuntimeSqliteHome?.()).resolves.toBeUndefined();
        } finally { await client.dispose(); }
    });

    it.each(['thread/resume', 'thread/fork'])('repairs the daemon’s effective rollout index before dispatching %s', async threadMethod => {
        const codexHome = join(osBoundary.home, 'materialized-home');
        const sqliteHome = join(osBoundary.home, 'native-store');
        const threadId = '019fea40-8040-7d00-9b7e-9b8f3b5cfca8';
        const rolloutName = `rollout-2026-09-07T12-00-00-${threadId}.jsonl`;
        const rolloutDirectory = join(codexHome, 'sessions', '2026', '09', '07');
        const rolloutPath = join(rolloutDirectory, rolloutName);
        const databasePath = join(sqliteHome, 'state_5.sqlite');
        await mkdir(rolloutDirectory, { recursive: true });
        await mkdir(sqliteHome);
        await writeFile(rolloutPath, JSON.stringify({ type: 'session_meta', payload: { id: threadId } }) + '\n');
        const database = new DatabaseSync(databasePath);
        try {
            database.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL)');
            database.prepare('INSERT INTO threads (id, rollout_path) VALUES (?, ?)')
                .run(threadId, join(osBoundary.home, 'removed-generation', rolloutName));
        } finally {
            database.close();
        }

        let pathAtDispatch: unknown;
        const capture = createCapturingExec({ async request(method): Promise<JsonValue> {
            if (method === 'configRequirements/read') return { requirements: null };
            if (method === 'config/read') return { config: { sqlite_home: sqliteHome } };
            if (method !== threadMethod) return {};
            const index = new DatabaseSync(databasePath);
            try {
                pathAtDispatch = index.prepare('SELECT rollout_path FROM threads WHERE id = ?').get(threadId)?.rollout_path;
                return { thread: { id: threadId } };
            } finally {
                index.close();
            }
        } });
        const client = await createCodexNativeAppServerClient({
            exec: capture.exec,
            cwd: codexHome,
            processEnv: { CODEX_HOME: codexHome, CODEX_SQLITE_HOME: join(osBoundary.home, 'decoy-store') },
            transport: { kind: 'daemonProxy' },
        });
        try {
            await expect(client.request(threadMethod, { threadId })).resolves.toEqual({ thread: { id: threadId } });
            expect(pathAtDispatch).toBe(rolloutPath);
        } finally {
            await client.dispose();
        }
    });

    it('connects an explicit native socket through the managed host without another native server launch', async () => {
        const capture = createCapturingExec({ async request(method) {
            return method === 'thread/read' ? { thread: { id: 'native-thread', name: 'λ😀 Native title' } } : {};
        } });
        const controller = new AbortController();
        const connectJsonRpc = vi.fn(capture.exec.clients.connectJsonRpc);
        const client = await createCodexNativeAppServerClient({ exec: { ...capture.exec, clients: { ...capture.exec.clients, connectJsonRpc } },
            processEnv: { CODEX_HOME: '/fixture/native-home' }, signal: controller.signal,
            nativeLaunch: Object.freeze({}) as AgentNativeLaunchQualifier,
            configOverrides: ['server.setting="retained-by-server"'], disableUserMcpServers: true,
            transport: { kind: 'unixWebSocket', socketPath: '/fixture/exact-native.sock', realtimeConversationAdvertised: true },
        });
        try {
            await expect(client.request('thread/read', { threadId: 'native-thread', includeTurns: false }))
                .resolves.toEqual({ thread: { id: 'native-thread', name: 'λ😀 Native title' } });
            expect(capture.connections.map(connection => connection.endpoint)).toEqual([
                { kind: 'unixWebSocket', socketPath: '/fixture/exact-native.sock' },
            ]);
            expect(capture.specs).toEqual([]);
            expect(connectJsonRpc).toHaveBeenCalledWith(expect.anything(), { signal: controller.signal });
            expect(capture.exec.run).not.toHaveBeenCalled();
            expect(client.launchFeatures.realtimeConversationAdvertised).toBe(true);
        } finally { await client.dispose(); }
    });

    it('resolves the declared Codex system tool before every native app-server launch path', async () => {
        const capture = createCapturingExec();
        const resolvedExecutable = Object.freeze({
            kind: 'systemTool' as const,
            id: 'codex-cli',
        });
        const resolveSystemTool = vi.fn(async () => ({
            executable: resolvedExecutable,
            executablePath: '/fixture/codex',
        }));
        const run = vi.fn(async (request: Parameters<ExecService['run']>[0]) => {
            if (request.executable !== resolvedExecutable) {
                throw new Error('Codex capability probe bypassed the resolved system-tool grant');
            }
            return processResult('realtime_conversation                under development  false\n');
        });
        const spawn = vi.fn(async (
            spec: Parameters<ExecService['clients']['spawn']>[0],
        ) => {
            if (spec.launch.executable !== resolvedExecutable) {
                throw new Error('Codex app-server launch bypassed the resolved system-tool grant');
            }
            return await capture.exec.clients.spawn(spec);
        });
        const exec = {
            ...capture.exec,
            run,
            clients: { spawn },
            systemTools: { resolve: resolveSystemTool },
        } as unknown as ExecService;

        const client = await createCodexNativeAppServerClient({ exec, processEnv: {} });
        await client.dispose();

        expect(resolveSystemTool).toHaveBeenCalledOnce();
        expect(resolveSystemTool).toHaveBeenCalledWith({
            toolId: 'codex-cli',
            purpose: 'Launch the Codex native app-server',
        });
        expect(spawn).toHaveBeenCalledOnce();
    });

    it('launches the native app-server through the stable invocation exec service', async () => {
        const specs: PluginProtocolClientSpec[] = [];
        const requests: Array<Readonly<{ method: string; params?: JsonValue }>> = [];
        const notifications: Array<Readonly<{ method: string; params?: JsonValue }>> = [];
        const client: PluginJsonRpcClient = {
            async request(method, params) {
                requests.push({ method, ...(params === undefined ? {} : { params }) });
                return { ok: true };
            },
            async notify(method, params) {
                notifications.push({ method, ...(params === undefined ? {} : { params }) });
            },
            onRequest: () => ({ dispose: () => undefined }),
            onNotification: () => ({ dispose: () => undefined }),
            onNotificationReceived: () => ({ dispose: () => undefined }),
            dispose: async () => undefined,
        };
        const never = new Promise<Awaited<ReturnType<PluginProtocolClientHandle<'jsonRpc'>['wait']>>>(() => undefined);
        const handle: PluginProtocolClientHandle<'jsonRpc'> = {
            client,
            process: {
                pid: 123,
                write: async () => undefined,
                closeStdin: async () => undefined,
                async waitForExit() { return (await this.wait()).termination; },
                wait: () => never,
                onOutput: () => ({ dispose: () => undefined }),
                dispose: async () => undefined,
            },
            wait: () => never,
            dispose: async () => undefined,
        };
        const exec = {
            withSpawnAdmission: admitTestExecSpawn,
            run: vi.fn(async (_request: Parameters<ExecService['run']>[0]) => (
                processResult('realtime_conversation                under development  false\n')
            )),
            systemTools: {
                resolve: vi.fn(async () => ({
                    executable: { kind: 'systemTool', id: 'codex-cli' },
                    executablePath: '/fixture/codex',
                })),
            },
            clients: {
                spawn: vi.fn(async (spec: PluginProtocolClientSpec) => {
                    specs.push(spec);
                    return handle;
                }),
            },
        } as unknown as ExecService;

        const nativeClient = await createCodexNativeAppServerClient({
            exec,
            cwd: '/worktree',
            processEnv: {
                CODEX_THREAD_ID: 'must-not-leak',
                OPENAI_API_KEY: 'native-key',
            },
            configOverrides: ['model="gpt-5.4"'],
        });
        await nativeClient.dispose();

        expect(specs).toEqual([{
            kind: 'jsonRpc',
            launch: {
                executable: { kind: 'systemTool', id: 'codex-cli' },
                args: [
                    'app-server',
                    '--listen',
                    'stdio://',
                    '--enable',
                    'realtime_conversation',
                    '-c',
                    'model="gpt-5.4"',
                ],
                cwd: { root: 'workspace', relativePath: '' },
                env: { OPENAI_API_KEY: 'native-key' },
            },
            framing: 'jsonLines',
            maxFrameBytes: 128 * 1024 * 1024,
            requestTimeoutMs: 60_000,
            // A crashed runner's replacement may adopt this held app-server.
            adoptsHeldAgentTurns: true,
        }]);
        expect(requests[0]).toEqual({
            method: 'initialize',
            params: {
                clientInfo: {
                    name: 'happier_cli',
                    title: 'Happier',
                    version: '0.1.0',
                },
                capabilities: { experimentalApi: true },
            },
        });
        expect(notifications).toEqual([{ method: 'initialized' }]);
    });

    it('preserves the sticky host exit channel on the wrapped client', async () => {
        const capture = createCapturingExec();
        const client = await createCodexNativeAppServerClient({ exec: capture.exec, processEnv: {} });
        const exits: Array<Readonly<{ exitCode: number | null; signal: string | null }>> = [];
        client.onExit((result) => exits.push(result));

        capture.emitExit({
            termination: {
                observed: { kind: 'exit', exitCode: 17 },
                requestedBy: { kind: 'none' },
            },
            stdout: new Uint8Array(),
            stderr: new TextEncoder().encode('crashed'),
            stdoutTruncated: false,
            stderrTruncated: false,
        });

        await vi.waitFor(() => expect(exits).toEqual([{ exitCode: 17, signal: null }]));
    });

    it('builds a strict-LF JSON-RPC spawn-client spec with Codex launch policy and sanitized env', async () => {
        const capture = createCapturingExec();

        const client = await createCodexNativeAppServerClient({
            exec: capture.exec,
            cwd: '/worktree',
            processEnv: {
                HOME: '/home/test',
                HAPPIER_CODEX_APP_SERVER_BIN: '/tmp/fake-codex-app-server.mjs',
                HAPPIER_CODEX_APP_SERVER_RPC_LOG_PATH: '~/codex-rpc.jsonl',
                HAPPIER_CODEX_APP_SERVER_RPC_LOG_MAX_BYTES: '1234',
                HAPPIER_CODEX_APP_SERVER_RPC_LOG_ROTATE_COUNT: '3',
                HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS: '4321',
                CODEX_THREAD_ID: 'parent-thread',
                CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'originator',
                HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: '[{"serviceId":"openai-codex"}]',
                HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON: '["CODEX_HOME"]',
                HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON: '["CODEX_HOME"]',
            },
            configOverrides: ['model="gpt-5.4"'],
        });

        await client.dispose();

        expect(capture.specs).toHaveLength(1);
        expect(capture.specs[0]).toMatchObject({
            kind: 'jsonRpc',
            launch: {
                executable: { kind: 'systemTool', id: 'codex-cli' },
                cwd: { root: 'workspace', relativePath: '' },
                args: [
                    'app-server',
                    '--listen',
                    'stdio://',
                    '--enable',
                    'realtime_conversation',
                    '-c',
                    'model="gpt-5.4"',
                ],
                env: {
                    HAPPIER_CODEX_PATH: '/tmp/fake-codex-app-server.mjs',
                },
            },
            framing: 'jsonLines',
            requestTimeoutMs: 4321,
        });
        const launchEnv = capture.specs[0]?.launch.env ?? {};
        expect(launchEnv).not.toHaveProperty('CODEX_THREAD_ID');
        expect(launchEnv).not.toHaveProperty('CODEX_INTERNAL_ORIGINATOR_OVERRIDE');
        expect(launchEnv).not.toHaveProperty('HAPPIER_CODEX_APP_SERVER_RPC_LOG_PATH');
        expect(launchEnv).not.toHaveProperty('HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS');
        expect(launchEnv).not.toHaveProperty('HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON');
        expect(launchEnv).not.toHaveProperty('HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON');
        expect(launchEnv).not.toHaveProperty('HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON');
        expect(capture.requests[0]).toMatchObject({
            method: 'initialize',
            params: {
                clientInfo: {
                    name: 'happier_cli',
                    title: 'Happier',
                    version: '0.1.0',
                },
                capabilities: {
                    experimentalApi: true,
                },
            },
            timeoutMs: 60_000,
        });
        expect(capture.notifications).toContainEqual({ method: 'initialized', params: {} });
    });

    it('keeps the shared startup timeout when initialization is operation-cancellable', async () => {
        const capture = createCapturingExec();
        const controller = new AbortController();

        const client = await createCodexNativeAppServerClient({
            exec: capture.exec,
            processEnv: {},
            signal: controller.signal,
        });
        await client.dispose();

        expect(capture.requests).toContainEqual(expect.objectContaining({
            method: 'initialize',
            timeoutMs: 60_000,
        }));
    });

    it('allows an operation owner to disable only the initialization timeout while retaining cancellation', async () => {
        const request = vi.fn(async () => ({ ok: true }));
        const capture = createCapturingExec({ request });
        const controller = new AbortController();

        const client = await createCodexNativeAppServerClient({
            exec: capture.exec,
            processEnv: {},
            signal: controller.signal,
            initializeRequestOptions: {
                signal: controller.signal,
                timeoutMs: null,
            },
        });
        await client.dispose();

        expect(request).toHaveBeenCalledWith(
            'initialize',
            expect.objectContaining({ capabilities: { experimentalApi: true } }),
            { signal: controller.signal, timeoutMs: null },
        );
    });

    it('forwards a caller AbortSignal to the native protocol client request', async () => {
        const request = vi.fn(async () => ({ ok: true }));
        const capture = createCapturingExec({ request });
        const client = await createCodexNativeAppServerClient({
            exec: capture.exec,
            processEnv: {},
        });
        const controller = new AbortController();

        await client.request(
            'thread/fork',
            { threadId: 'parent-thread', persistExtendedHistory: true },
            { timeoutMs: null, signal: controller.signal },
        );
        await client.dispose();

        expect(request).toHaveBeenLastCalledWith(
            'thread/fork',
            { threadId: 'parent-thread', persistExtendedHistory: true },
            { timeoutMs: null, signal: controller.signal },
        );
    });

    it('disables the wrapped protocol deadline for every thread/resume request', async () => {
        const capture = createCapturingExec();
        const client = await createCodexNativeAppServerClient({
            exec: capture.exec,
            processEnv: {
                HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS: '250',
                HAPPIER_CODEX_APP_SERVER_STARTUP_RPC_TIMEOUT_MS: '250',
            },
        });

        await client.request('thread/resume', { threadId: 'thread-slow' });
        await client.dispose();

        expect(capture.requests).toContainEqual(expect.objectContaining({
            method: 'thread/resume',
            timeoutMs: null,
        }));
    });

    it('enables an advertised realtime feature independently of startup version probing', async () => {
        const capture = createCapturingExec(
            {},
            processResult('realtime_conversation                under development  false\n'),
        );

        const client = await createCodexNativeAppServerClient({
            exec: capture.exec,
            cwd: '/worktree',
            processEnv: {},
        });
        await client.dispose();

        expect(capture.exec.run).toHaveBeenCalledWith({
            executable: { kind: 'systemTool', id: 'codex-cli' },
            args: ['features', 'list'],
            cwd: { root: 'workspace', relativePath: '' },
            env: {},
            timeoutMs: 60_000,
        });
        expect(capture.specs[0]?.launch.args).toEqual([
            'app-server',
            '--listen',
            'stdio://',
            '--enable',
            'realtime_conversation',
        ]);
        expect(client.launchFeatures).toEqual({
            realtimeConversationAdvertised: true,
        });
    });

    it('makes a feature-enabled Codex runtime available through the loaded client', async () => {
        const capture = createCapturingExec(
            {
                request: vi.fn(async (method) => method === 'experimentalFeature/list'
                    ? {
                        data: [{ name: 'realtime_conversation', enabled: true }],
                        nextCursor: null,
                    }
                    : {}),
            },
            processResult('realtime_conversation                under development  false\n'),
        );
        const client = await createCodexNativeAppServerClient({
            exec: capture.exec,
            processEnv: {},
        });
        const conversation = createCodexAppServerRealtimeConversation({
            getClient: async () => client,
            getThreadId: () => 'thread-1',
            isDisposed: () => false,
        });

        await expect(conversation.inspect()).resolves.toEqual({
            status: 'available',
            transport: 'webrtc',
        });
        expect(capture.specs[0]?.launch.args).toEqual([
            'app-server',
            '--listen',
            'stdio://',
            '--enable',
            'realtime_conversation',
        ]);
        await client.dispose();
    });

    it.each([
        ['missing feature', processResult('apps stable true\n')],
        ['failed feature probe', processResult('', { exitCode: 2 })],
        ['truncated feature probe', processResult(
            'realtime_conversation under development false\n',
            { stdoutTruncated: true },
        )],
        ['stderr-truncated feature probe', processResult(
            'realtime_conversation under development false\n',
            { stderrTruncated: true },
        )],
        ['timed-out feature probe', processResult(
            'realtime_conversation under development false\n',
            { requestedBy: { kind: 'timeout' } },
        )],
        ['thrown feature probe', new Error('feature probe failed: sk-private-feature-probe')],
    ])('does not enable realtime when the feature probe is unusable: %s', async (
        _label,
        featureListResult,
    ) => {
        const capture = createCapturingExec({}, featureListResult);

        const client = await createCodexNativeAppServerClient({
            exec: capture.exec,
            processEnv: {},
        });
        await client.dispose();

        expect(capture.specs[0]?.launch.args).toEqual([
            'app-server',
            '--listen',
            'stdio://',
        ]);
        expect(client.launchFeatures).toEqual({
            realtimeConversationAdvertised: false,
        });
    });

    it('classifies a rejected realtime-enabled launch without retrying or leaking the provider error', async () => {
        const capture = createCapturingExec();
        const spawn = vi.spyOn(capture.exec.clients, 'spawn')
            .mockRejectedValueOnce(new Error('unsupported --enable value: sk-private-launch'));

        await expect(createCodexNativeAppServerClient({
            exec: capture.exec,
            processEnv: {},
        })).rejects.toMatchObject({
            code: 'CODEX_REALTIME_ENABLED_LAUNCH_UNAVAILABLE',
            message: 'The realtime-enabled Codex app-server launch was unavailable.',
        });
        await expect(createCodexNativeAppServerClient({
            exec: {
            withSpawnAdmission: admitTestExecSpawn,
                ...capture.exec,
                clients: {
                    spawn: vi.fn().mockRejectedValueOnce(
                        new Error('unsupported --enable value: sk-private-launch'),
                    ),
                },
            },
            processEnv: {},
        })).rejects.not.toThrow('sk-private-launch');

        expect(spawn).toHaveBeenCalledOnce();
        expect(spawn.mock.calls[0]?.[0].launch.args).toEqual([
            'app-server',
            '--listen',
            'stdio://',
            '--enable',
            'realtime_conversation',
        ]);
    });

    it('classifies realtime-enabled launch failure observed during initialization', async () => {
        const capture = createCapturingExec({
            request: vi.fn(async (method) => {
                if (method === 'initialize') {
                    throw new Error('protocol closed after rejected flag: sk-private-initialize');
                }
                return { ok: true };
            }),
        });

        await expect(createCodexNativeAppServerClient({
            exec: capture.exec,
            processEnv: {},
        })).rejects.toMatchObject({
            code: 'CODEX_REALTIME_ENABLED_LAUNCH_UNAVAILABLE',
            message: 'The realtime-enabled Codex app-server launch was unavailable.',
        });
        await expect(createCodexNativeAppServerClient({
            exec: capture.exec,
            processEnv: {},
        })).rejects.not.toThrow('sk-private-initialize');
    });

    it('does not classify ordinary or aborted app-server launch failures as realtime enablement failures', async () => {
        const ordinaryCapture = createCapturingExec({}, processResult('apps stable true\n'));
        vi.spyOn(ordinaryCapture.exec.clients, 'spawn')
            .mockRejectedValueOnce(new Error('ordinary app-server launch failed'));

        await expect(createCodexNativeAppServerClient({
            exec: ordinaryCapture.exec,
            processEnv: {},
        })).rejects.toThrow('ordinary app-server launch failed');

        const abortController = new AbortController();
        const abortedCapture = createCapturingExec();
        vi.spyOn(abortedCapture.exec.clients, 'spawn').mockImplementationOnce(async () => {
            abortController.abort();
            throw new Error('realtime launch aborted');
        });

        await expect(createCodexNativeAppServerClient({
            exec: abortedCapture.exec,
            processEnv: {},
            signal: abortController.signal,
        })).rejects.toThrow('realtime launch aborted');
    });

    it('preserves Codex default params and handler null-result quirks over generic JSON-RPC', async () => {
        let registeredRequest: ((params: unknown) => Promise<unknown> | unknown) | null = null;
        let registeredNotification: ((params: unknown) => Promise<void> | void) | null = null;
        const capture = createCapturingExec({
            onRequest(method, handler) {
                registeredRequest = (params) => handler({
                    id: 1,
                    method,
                    params: params as JsonValue,
                });
                return { dispose: () => {
                    registeredRequest = null;
                } };
            },
            onNotification(handler) {
                registeredNotification = (params) => handler({
                    method: 'turn/started',
                    params: params as JsonValue,
                });
                return { dispose: () => {
                    registeredNotification = null;
                } };
            },
        });
        const client = await createCodexNativeAppServerClient({
            exec: capture.exec,
            processEnv: {
                HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS: '250',
                HAPPIER_CODEX_APP_SERVER_STARTUP_RPC_TIMEOUT_MS: '5000',
            },
        });

        const unregisterRequest = client.registerRequestHandler('server/compute', () => undefined);
        const notificationCalls: unknown[] = [];
        const unregisterNotification = client.registerNotificationHandler('turn/started', (params) => {
            notificationCalls.push(params);
        });

        await expect(client.request('thread/start')).resolves.toEqual({ ok: true });
        await client.notify('client/trigger');
        await expect(registeredRequest?.({ suffix: 'one' })).resolves.toBeNull();
        await registeredNotification?.({ suffix: 'two' });
        unregisterRequest();
        unregisterNotification();
        await client.dispose();

        expect(capture.requests.at(-1)).toEqual({
            method: 'thread/start',
            params: {},
            timeoutMs: null,
        });
        expect(capture.notifications.at(-1)).toEqual({
            method: 'client/trigger',
            params: {},
        });
        expect(notificationCalls).toEqual([{ suffix: 'two' }]);
        expect(registeredRequest).toBeNull();
        expect(registeredNotification).toBeNull();
    });

    it('forwards native receipt time independently of ordered notification processing', async () => {
        const transport: {
            receive?: Parameters<PluginJsonRpcClient['onNotification']>[0];
            received?: Parameters<PluginJsonRpcClient['onNotificationReceived']>[0];
        } = {};
        const capture = createCapturingExec({
            onNotification(handler) { transport.receive = handler; return { dispose() {} }; },
            onNotificationReceived(handler) { transport.received = handler; return { dispose() { delete transport.received; } }; },
        });
        const client = await createCodexNativeAppServerClient({ exec: capture.exec, processEnv: {} });
        const receipts: Array<{ method: string; receivedAtMs: number }> = [];
        expect(transport.received).toBeUndefined();
        const unsubscribe = client.onNativeEvent((method, _params, receivedAtMs) => receipts.push({ method, receivedAtMs }));
        let release!: () => void;
        client.registerNotificationHandler('item/completed', () => new Promise<void>(resolve => { release = resolve; }));
        try {
            if (!transport.receive) throw new Error('Missing ordered notification callback');
            const processing = transport.receive({ method: 'item/completed' });
            transport.received?.({ method: 'error', params: { threadId: 'native-thread' }, receivedAtMs: 1234 });
            expect(receipts).toContainEqual({ method: 'error', receivedAtMs: 1234 });
            release();
            await processing;
        } finally {
            release?.();
            unsubscribe();
            expect(transport.received).toBeUndefined();
            await client.dispose();
        }
    });

    it('publishes all synchronous notification handlers before the following notification', async () => {
        const transport: { receive?: Parameters<PluginJsonRpcClient['onNotification']>[0] } = {};
        const capture = createCapturingExec({
            onNotification(handler) {
                transport.receive = handler;
                return { dispose: () => { delete transport.receive; } };
            },
        });
        const client = await createCodexNativeAppServerClient({ exec: capture.exec, processEnv: {} });
        try {
            const output: string[] = [];
            client.registerNotificationHandler('item/completed', () => undefined);
            client.registerNotificationHandler('item/completed', () => { output.push('corrected final'); });
            client.registerNotificationHandler('item/agentMessage/delta', () => { output.push('following delta'); });
            if (!transport.receive) throw new Error('Missing JSON-RPC notification subscription');
            const completed = transport.receive({ method: 'item/completed' });
            const following = transport.receive({ method: 'item/agentMessage/delta' });
            await Promise.all([completed, following]);
            expect(output).toEqual(['corrected final', 'following delta']);
        } finally {
            await client.dispose();
        }
    });

    it('awaits asynchronous notification handlers and propagates their failure', async () => {
        const transport: { receive?: Parameters<PluginJsonRpcClient['onNotification']>[0] } = {};
        const capture = createCapturingExec({
            onNotification(handler) {
                transport.receive = handler;
                return { dispose: () => { delete transport.receive; } };
            },
        });
        const client = await createCodexNativeAppServerClient({ exec: capture.exec, processEnv: {} });
        try {
            let finish: () => void = () => { throw new Error('Handler has not started'); };
            const output: string[] = [];
            client.registerNotificationHandler('item/completed', () => new Promise<void>((resolve) => {
                finish = () => { output.push('async completed'); resolve(); };
            }));
            client.registerNotificationHandler('item/completed', () => { output.push('following handler'); });
            if (!transport.receive) throw new Error('Missing JSON-RPC notification subscription');
            const completed = transport.receive({ method: 'item/completed' });
            expect(output).toEqual([]);
            finish();
            await completed;
            expect(output).toEqual(['async completed', 'following handler']);

            const failure = new Error('Notification failed');
            client.registerNotificationHandler('turn/completed', async () => { throw failure; });
            await expect(transport.receive({ method: 'turn/completed' })).rejects.toBe(failure);
        } finally {
            await client.dispose();
        }
    });

    it('passes request-specific timeout overrides through to the JSON-RPC client', async () => {
        const capture = createCapturingExec();
        const client = await createCodexNativeAppServerClient({
            exec: capture.exec,
            processEnv: {
                HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS: '250',
            },
        });

        await expect(client.request('slow/request', undefined, { timeoutMs: 1200 })).resolves.toEqual({ ok: true });
        await client.dispose();

        expect(capture.requests.at(-1)).toEqual({
            method: 'slow/request',
            params: {},
            timeoutMs: 1200,
        });
    });

    it('passes the realtime-start policy timeout through to the JSON-RPC client', async () => {
        const capture = createCapturingExec();
        const client = await createCodexNativeAppServerClient({
            exec: capture.exec,
            processEnv: {},
        });

        await expect(client.request('thread/realtime/start')).resolves.toEqual({ ok: true });
        await client.dispose();

        expect(capture.requests.at(-1)).toEqual({
            method: 'thread/realtime/start',
            params: {},
            timeoutMs: 60_000,
        });
    });

    it('reuses stat-keyed version and realtime feature probes across opens for an unchanged local executable and re-probes when the binary changes', async () => {
        const codexBin = join(osBoundary.home, 'codex-cached-bin');
        await writeFile(codexBin, 'codex-v1');
        let versionRuns = 0;
        let featureRuns = 0;
        const makeExec = () => {
            const capture = createCapturingExec();
            vi.spyOn(capture.exec.systemTools, 'resolve').mockResolvedValue({
                executable: { kind: 'systemTool', id: 'codex-cli' },
                executablePath: codexBin,
            });
            vi.spyOn(capture.exec, 'run').mockImplementation(async (request) => {
                if (request.args.includes('--version')) {
                    versionRuns += 1;
                    return processResult('codex-cli 0.162.1\n');
                }
                if (request.args[0] === 'features' && request.args[1] === 'list') {
                    featureRuns += 1;
                    return processResult('realtime_conversation under development false\n');
                }
                return processResult('');
            });
            return capture;
        };

        const first = makeExec();
        const prep1 = createCodexAppServerLaunchPreparation(first.exec);
        await expect(prep1.readVersion('native', {})).resolves.toBe('codex-cli 0.162.1\n');
        const c1 = await createCodexNativeAppServerClient({ exec: first.exec, processEnv: {}, launchPreparation: prep1 });
        await c1.dispose();

        const second = makeExec();
        const prep2 = createCodexAppServerLaunchPreparation(second.exec);
        await expect(prep2.readVersion('native', {})).resolves.toBe('codex-cli 0.162.1\n');
        const c2 = await createCodexNativeAppServerClient({ exec: second.exec, processEnv: {}, launchPreparation: prep2 });
        await c2.dispose();

        expect({ versionRuns, featureRuns }).toEqual({ versionRuns: 1, featureRuns: 1 });

        // Real-change control: modifying the executable invalidates the stat key and re-probes.
        await writeFile(codexBin, 'codex-v2-updated-binary');
        const third = makeExec();
        const prep3 = createCodexAppServerLaunchPreparation(third.exec);
        await expect(prep3.readVersion('native', {})).resolves.toBe('codex-cli 0.162.1\n');
        const c3 = await createCodexNativeAppServerClient({ exec: third.exec, processEnv: {}, launchPreparation: prep3 });
        await c3.dispose();

        expect({ versionRuns, featureRuns }).toEqual({ versionRuns: 2, featureRuns: 2 });
    });

    it('overlaps config/read and codex debug models during tool-restriction verification', async () => {
        let releaseConfigRead!: () => void;
        const configReadGate = new Promise<void>((resolve) => { releaseConfigRead = resolve; });
        let debugModelsStarted = false;
        const capture = createCapturingExec({
            async request(method) {
                if (method === 'initialize') {
                    return { userAgent: 'codex-cli/0.162.1' };
                }
                if (method === 'config/read') {
                    await configReadGate;
                    return {
                        config: {
                            features: { code_mode: { excluded_tool_namespaces: ['functions'] } },
                            mcp_servers: {},
                        },
                    };
                }
                return { ok: true };
            },
        });
        vi.spyOn(capture.exec, 'run').mockImplementation(async (request) => {
            if (request.args.includes('--version')) return processResult('codex-cli 0.162.1\n');
            if (request.args[0] === 'features' && request.args[1] === 'list') {
                return processResult('realtime_conversation under development false\n');
            }
            if (request.args[0] === 'debug' && request.args[1] === 'models') {
                debugModelsStarted = true;
                return processResult(JSON.stringify({ models: [{ slug: 'gpt-5.4', tool_mode: 'code_mode_only' }] }));
            }
            return processResult('');
        });

        const pending = createCodexNativeAppServerClient({
            exec: capture.exec,
            processEnv: {},
            toolRestrictionRequired: true,
            configOverrides: buildCodexAppServerConfigOverrides({}, { unlistedTools: 'deny', allowedTools: [] }).processOverrides,
        });
        try {
            await vi.waitFor(() => expect(debugModelsStarted).toBe(true));
        } finally {
            releaseConfigRead();
        }
        const client = await pending;
        expect(client.launchFeatures.toolRestrictionSupportedModelIds).toEqual(['gpt-5.4']);
        await client.dispose();
    });
});
