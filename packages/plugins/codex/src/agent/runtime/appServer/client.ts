import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { PluginError, type JsonValue, type LoggerService } from '@happier-dev/plugin-sdk';
import type { ActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';
import { codexNativeUpstreamConfigOverrides } from '../../providerBinding/runtimeConfig.js';
import type {
    ManagedExecutableRef } from '@happier-dev/plugin-sdk/managed-services';
import type {
    ExecService,
    PluginProcessResult,
    ResolvedSystemTool,
} from '@happier-dev/plugin-sdk/exec';
import type {
    PluginProtocolClientHandle,
    PluginJsonRpcConnection,
} from '@happier-dev/plugin-sdk/exec/protocol-clients';
import type { AgentSessionNativeHomeService } from '@happier-dev/plugin-sdk/agents/runtime';
import {
    expandHomePath,
    resolveHomeDirFromEnvironment,
} from '@happier-dev/plugin-sdk/fs';

import { readCodexAppServerRequestTimeoutMs, readCodexAppServerRpcTimeoutMs, readCodexAppServerStartupRpcTimeoutMs } from './client/timeout.js';
import { readJsonLineMaxChars } from './client/framing.js';
import {
    buildCodexAppServerBaseArgs,
    codexProcessExitedSuccessfully,
    CODEX_REALTIME_CONVERSATION_FEATURE,
    initializeCodexAppServerClient,
} from './connection.js';
import { withCodexNativeStartupLock } from './nativeStartupLock.js';
import { applyCodexRuntimeStoreEnvironment, proveCodexNativeRuntimeStore, resolveCodexDaemonProxyStore, type CodexRuntimeStore } from '../../auth/services/state/sharing/files.js';
import { reconcileCodexResumeRolloutPath } from '../../auth/services/state/sharing/reconcileResumeRolloutPath.js';
import { buildCodexUserMcpServerDisableOverrides } from './config/overrides.js';
import { assertCodexToolRestrictionRuntimeSupported, readCodexToolRestrictionEvidence } from './client/toolRestriction.js';
import { parseCodexCliStableVersion } from '../../cli/detect.js';
import { createCodexRealtimeEnabledAppServerLaunchUnavailableError, projectCodexContinuationInitializeFailure, readCodexAppServerProbeFailureCode } from './startupFailure.js';
export { isCodexRealtimeEnabledAppServerLaunchUnavailableError } from './startupFailure.js';
export { resolveCodexHome } from '../../mcp/configServers.js';

type CodexAppServerEnv = Readonly<Record<string, string | undefined>>;
type AgentNativeLaunchQualifier = NonNullable<NonNullable<Parameters<ExecService['spawn']>[1]>['nativeLaunch']>;

export type CodexAppServerTransport =
    | Readonly<{ kind: 'stdio' }>
    | Readonly<{ kind: 'daemonProxy' }>
    | Readonly<{
        kind: 'unixWebSocket';
        socketPath: string;
        realtimeConversationAdvertised: boolean;
        /** Host-held native identity requires its exact-socket proxy. */
        nativeProxy?: true;
    }>;

function isCodexProxyTransport(transport: CodexAppServerTransport | undefined): transport is Exclude<CodexAppServerTransport, { kind: 'stdio' }> {
    return transport !== undefined && transport.kind !== 'stdio';
}

type JsonRpcRequestHandler = (params: unknown, message: Readonly<{ id?: unknown }>) => Promise<unknown> | unknown;
type JsonRpcNotificationHandler = (params: unknown) => Promise<void> | void;

export type CodexAppServerRequestOptions = Readonly<{
    signal?: AbortSignal;
    timeoutMs?: number | null;
}>;

export type CodexAppServerClient = Readonly<{
    request: (method: string, params?: unknown, options?: CodexAppServerRequestOptions) => Promise<unknown>;
    notify: (method: string, params?: unknown) => Promise<void>;
    registerRequestHandler: (method: string, handler: JsonRpcRequestHandler) => () => void;
    registerNotificationHandler: (method: string, handler: JsonRpcNotificationHandler) => () => void;
}>;

export type DisposableCodexAppServerClient = CodexAppServerClient & Readonly<{
    onNativeEvent: (observer: (method: string, params: unknown, receivedAtMs: number) => void) => () => void;
    launchDetails?: Readonly<{
        executablePath: string;
        codexHome: string | null;
        requestedSqliteHome: string | null;
    }>;
    readRuntimeSqliteHome?: (options?: CodexAppServerRequestOptions) => Promise<string | undefined>;
    launchFeatures: Readonly<{
        realtimeConversationAdvertised: boolean;
        nativeVersion?: string;
        toolRestrictionSupportedModelIds?: readonly string[];
        toolRestrictionAccountId?: string;
    }>;
    onExit: (listener: (result: Readonly<{
        exitCode: number | null;
        signal: string | null;
    }>) => void) => () => void;
    dispose: () => Promise<void>;
}>;

export function assertCodexToolRestrictionAccountSupported(client: DisposableCodexAppServerClient, accountId: string | null): void {
    if (!accountId || client.launchFeatures.toolRestrictionAccountId !== accountId) {
        throw new PluginError({ code: 'codex_tool_restriction_unsupported_auth',
            message: 'Codex MCP confinement requires native model evidence from the selected materialized Account.' });
    }
}

export function assertCodexToolRestrictionModelSupported(
    client: DisposableCodexAppServerClient,
    modelId: string | null,
): void {
    if (!modelId || !client.launchFeatures.toolRestrictionSupportedModelIds?.includes(modelId)) {
        throw new PluginError({
            code: 'codex_tool_restriction_unsupported_model',
            message: 'Codex MCP confinement requires a native model advertising code-mode-only tools.',
        });
    }
}

export function isCodexAppServerOversizedJsonFrameError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const record = error as Readonly<{ code?: unknown; message?: unknown }>;
    return record.code === 'PLUGIN_EXEC_CLIENT_PROTOCOL_ERROR'
        && typeof record.message === 'string'
        && record.message.includes('JSON-RPC frame exceeded the configured size limit');
}

const CODEX_APP_SERVER_BINARY_OVERRIDE_ENV_KEYS = [
    'HAPPIER_CODEX_APP_SERVER_BIN',
    'HAPPIER_CODEX_TUI_BIN',
    'HAPPY_CODEX_TUI_BIN',
] as const;

const CODEX_APP_SERVER_RUNTIME_ONLY_ENV_KEYS = new Set([
    'CODEX_THREAD_ID',
    'CODEX_INTERNAL_ORIGINATOR_OVERRIDE',
    'HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS',
    'HAPPIER_CODEX_APP_SERVER_RPC_LOG_PATH',
    'HAPPIER_CODEX_APP_SERVER_RPC_LOG_MAX_BYTES',
    'HAPPIER_CODEX_APP_SERVER_RPC_LOG_ROTATE_COUNT',
    'HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON',
    'HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON',
    'HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON',
]);

function expandHomeDirPath(value: string, env: CodexAppServerEnv): string {
    return expandHomePath(value, resolveHomeDirFromEnvironment(env));
}

function appendConfigOverrides(args: readonly string[], overrides: readonly string[]): string[] {
    if (overrides.length === 0) return [...args];
    return [
        ...args,
        ...overrides.flatMap((override) => ['-c', override]),
    ];
}

function resolveCodexAppServerBinaryOverride(env: CodexAppServerEnv): string | null {
    for (const key of CODEX_APP_SERVER_BINARY_OVERRIDE_ENV_KEYS) {
        const raw = typeof env[key] === 'string' ? env[key]?.trim() : '';
        if (raw) return expandHomeDirPath(raw, env);
    }
    return null;
}

export function buildCodexAppServerEnv(env: CodexAppServerEnv): Record<string, string> {
    const output: Record<string, string> = {};
    for (const [key, value] of Object.entries(env)) {
        if (typeof value !== 'string') continue;
        if (CODEX_APP_SERVER_RUNTIME_ONLY_ENV_KEYS.has(key)) continue;
        output[key] = value;
    }

    const appServerOverride = resolveCodexAppServerBinaryOverride(env);
    if (appServerOverride) {
        output.HAPPIER_CODEX_PATH = appServerOverride;
    }
    return output;
}

export function buildCodexAppServerArgs(params: Readonly<{
    env: CodexAppServerEnv;
    configOverrides?: readonly string[];
    disableUserMcpServers?: boolean;
    enableRealtimeConversation?: boolean;
    listenUrl?: string;
    transport?: CodexAppServerTransport;
}>): string[] {
    if (params.transport?.kind === 'daemonProxy') {
        return ['app-server', 'proxy'];
    }
    if (params.transport?.kind === 'unixWebSocket' && params.transport.nativeProxy) {
        return ['app-server', 'proxy', '--sock', params.transport.socketPath];
    }
    const userMcpOverrides = params.disableUserMcpServers === true
        ? buildCodexUserMcpServerDisableOverrides(params.env)
        : [];
    return appendConfigOverrides(buildCodexAppServerBaseArgs(
        params.enableRealtimeConversation === true,
        params.listenUrl,
    ), [
        ...userMcpOverrides,
        ...(params.configOverrides ?? []),
        ...codexNativeUpstreamConfigOverrides(params.env),
    ]);
}

function advertisesRealtimeConversation(result: PluginProcessResult): boolean {
    if (
        !codexProcessExitedSuccessfully(result)
        || result.stdoutTruncated
        || result.stderrTruncated
    ) return false;
    const stdout = new TextDecoder().decode(result.stdout);
    return stdout
        .split(/\r?\n/u)
        .some((line) => line.trimStart().startsWith(`${CODEX_REALTIME_CONVERSATION_FEATURE} `));
}

type CodexBinaryProbeCacheEntry<T> = Readonly<{ binary: string; value: T }>;
const codexVersionProbeByExecutablePath = new Map<string, CodexBinaryProbeCacheEntry<string>>();
const codexVersionProbeInFlight = new Map<string, Promise<string>>();
const codexRealtimeProbeByExecutablePath = new Map<string, CodexBinaryProbeCacheEntry<boolean>>();
const codexRealtimeProbeInFlight = new Map<string, Promise<boolean>>();

async function statLocalCodexBinary(executablePath: string | undefined): Promise<string | null> {
    if (!executablePath) return null;
    return await stat(executablePath)
        .then(file => `${file.size}:${file.mtimeMs}:${file.ino}`)
        .catch(() => null);
}

export async function probeCodexRealtimeConversationFeature(params: Readonly<{
    exec: ExecService;
    executable: ManagedExecutableRef;
    executablePath?: string;
    env: CodexAppServerEnv;
    signal?: AbortSignal;
}>): Promise<boolean> {
    const binary = await statLocalCodexBinary(params.executablePath);
    if (binary !== null && params.executablePath) {
        const held = codexRealtimeProbeByExecutablePath.get(params.executablePath);
        if (held?.binary === binary) return held.value;
        const inFlight = codexRealtimeProbeInFlight.get(params.executablePath);
        if (inFlight) return await inFlight;
    }
    const runProbe = async (): Promise<boolean> => {
        try {
            const request = {
                executable: params.executable,
                args: ['features', 'list'],
                cwd: { root: 'workspace', relativePath: '' },
                env: buildCodexAppServerEnv(params.env),
                timeoutMs: readCodexAppServerRpcTimeoutMs(params.env),
            } as const;
            const result = params.signal
                ? await params.exec.run(request, { signal: params.signal })
                : await params.exec.run(request);
            const advertised = advertisesRealtimeConversation(result);
            if (binary !== null && params.executablePath && codexProcessExitedSuccessfully(result) && !result.stdoutTruncated && !result.stderrTruncated) {
                codexRealtimeProbeByExecutablePath.set(params.executablePath, { binary, value: advertised });
            }
            return advertised;
        } catch (error) {
            if (params.signal?.aborted || readCodexAppServerProbeFailureCode(error)) throw error;
            return false;
        }
    };
    if (binary !== null && params.executablePath) {
        const pending = runProbe().finally(() => { codexRealtimeProbeInFlight.delete(params.executablePath!); });
        codexRealtimeProbeInFlight.set(params.executablePath, pending);
        return await pending;
    }
    return await runProbe();
}

function createCircularSafeJsonClone(value: unknown): unknown {
    if (value === undefined) return {};
    const seen = new WeakSet<object>();
    return JSON.parse(JSON.stringify(value, (_key, child) => {
        if (typeof child !== 'object' || child === null) return child;
        if (seen.has(child)) return '[Circular]';
        seen.add(child);
        return child;
    })) as unknown;
}

function toJsonValue(value: unknown): JsonValue {
    return createCircularSafeJsonClone(value) as JsonValue;
}

function toNativeExit(result: Pick<PluginProcessResult, 'termination'>): Readonly<{
    exitCode: number | null;
    signal: string | null;
}> {
    if (result.termination.observed.kind === 'exit') {
        return { exitCode: result.termination.observed.exitCode, signal: null };
    }
    if (result.termination.observed.kind === 'signal') {
        return { exitCode: null, signal: result.termination.observed.signal };
    }
    return { exitCode: null, signal: null };
}

function wrapNativeCodexAppServerClient(
    handle: Pick<PluginProtocolClientHandle<'jsonRpc'>, 'client' | 'process' | 'dispose'> | PluginJsonRpcConnection,
    env: CodexAppServerEnv,
    launchFeatures: DisposableCodexAppServerClient['launchFeatures'],
    logger?: Pick<LoggerService, 'debug'>,
    injectedMcpServerKeys?: readonly string[],
): DisposableCodexAppServerClient {
    const requestHandlerDisposables = new Map<string, { dispose(): void }>();
    const notificationHandlers = new Map<string, Set<JsonRpcNotificationHandler>>();
    const nativeEventObservers = new Map<(method: string, params: unknown, receivedAtMs: number) => void, () => void>();
    const observeNativeEvent = (method: string, params: unknown): void => {
        if (nativeEventObservers.size === 0) return;
        const receivedAtMs = Date.now();
        for (const observer of nativeEventObservers.keys()) observer(method, params, receivedAtMs);
    };
    const exitListeners = new Set<(result: Readonly<{ exitCode: number | null; signal: string | null }>) => void>();
    let settledExit: Readonly<{ exitCode: number | null; signal: string | null }> | null = null;

    const notificationSubscription = handle.client.onNotification(async (message) => {
        if (message.method === 'mcpServer/startupStatus/updated' && message.params && typeof message.params === 'object') {
            const notification = message.params as Readonly<Record<string, unknown>>;
            const status = notification.status;
            const serverKey = notification.name;
            if (typeof serverKey === 'string' && injectedMcpServerKeys?.includes(serverKey)
                && (status === 'starting' || status === 'ready' || status === 'failed' || status === 'cancelled')) {
                // Observe before initialize; omit native error prose and configuration.
                logger?.debug('Codex startup phase', { phase: 'mcp_startup', server: serverKey, status });
            }
        }
        const handlers = notificationHandlers.get(message.method);
        if (!handlers) return;
        for (const handler of [...handlers]) {
            const completion = handler(message.params);
            // Synchronous observers must finish before the next notification can overtake them.
            if (completion !== undefined) await completion;
        }
    });
    const closed = 'closed' in handle
        ? handle.closed.then(() => ({ exitCode: null, signal: null }))
        : handle.process.waitForExit().then(termination => toNativeExit({ termination }));
    void closed.then((result) => {
        settledExit = result;
        for (const listener of [...exitListeners]) listener(settledExit);
    }).catch(() => {
        settledExit = { exitCode: null, signal: null };
        for (const listener of [...exitListeners]) listener(settledExit);
    });

    return {
        launchFeatures,
        onNativeEvent(observer) {
            nativeEventObservers.get(observer)?.();
            const subscription = handle.client.onNotificationReceived(message => {
                observer(message.method, message.params, message.receivedAtMs);
            });
            const unsubscribe = () => subscription.dispose();
            nativeEventObservers.set(observer, unsubscribe);
            return () => {
                if (nativeEventObservers.get(observer) !== unsubscribe) return;
                nativeEventObservers.delete(observer);
                unsubscribe();
            };
        },
        async request(method, requestParams, options) {
            const timeoutMs = options?.timeoutMs === null
                ? null
                : options?.timeoutMs ?? readCodexAppServerRequestTimeoutMs(method, env);
            return await handle.client.request(
                method,
                toJsonValue(requestParams),
                {
                    timeoutMs,
                    ...(options?.signal ? { signal: options.signal } : {}),
                },
            );
        },
        async notify(method, notificationParams) {
            if (notificationParams === undefined) {
                await handle.client.notify(method);
                return;
            }
            await handle.client.notify(method, toJsonValue(notificationParams));
        },
        registerRequestHandler(method, handler) {
            requestHandlerDisposables.get(method)?.dispose();
            const disposable = handle.client.onRequest(method, async (request) => {
                observeNativeEvent(method, request.params);
                const result = await handler(request.params, { id: request.id });
                return result === undefined ? null : toJsonValue(result);
            });
            requestHandlerDisposables.set(method, disposable);
            return () => {
                if (requestHandlerDisposables.get(method) === disposable) {
                    requestHandlerDisposables.delete(method);
                    disposable.dispose();
                }
            };
        },
        registerNotificationHandler(method, handler) {
            const handlers = notificationHandlers.get(method) ?? new Set<JsonRpcNotificationHandler>();
            handlers.add(handler);
            notificationHandlers.set(method, handlers);
            return () => {
                handlers.delete(handler);
                if (handlers.size === 0) notificationHandlers.delete(method);
            };
        },
        onExit(listener) {
            if (settledExit) {
                queueMicrotask(() => listener(settledExit!));
                return () => undefined;
            }
            exitListeners.add(listener);
            return () => exitListeners.delete(listener);
        },
        async dispose() {
            for (const disposable of requestHandlerDisposables.values()) disposable.dispose();
            requestHandlerDisposables.clear();
            notificationHandlers.clear();
            notificationSubscription.dispose();
            for (const unsubscribe of nativeEventObservers.values()) unsubscribe();
            nativeEventObservers.clear();
            exitListeners.clear();
            await handle.dispose();
        },
    };
}

function buildNativeCodexAppServerClientSpec(params: Readonly<{
    executable: ManagedExecutableRef;
    env: CodexAppServerEnv;
    configOverrides?: readonly string[];
    disableUserMcpServers?: boolean;
    enableRealtimeConversation?: boolean;
    transport?: CodexAppServerTransport;
}>) {
    return {
        kind: 'jsonRpc' as const,
        launch: {
            executable: params.executable,
            args: buildCodexAppServerArgs(params),
            cwd: { root: 'workspace' as const, relativePath: '' },
            env: buildCodexAppServerEnv(params.env),
        },
        framing: isCodexProxyTransport(params.transport) ? 'webSocket' as const : 'jsonLines' as const,
        maxFrameBytes: readJsonLineMaxChars(params.env),
        requestTimeoutMs: readCodexAppServerRpcTimeoutMs(params.env),
        // Replayed turn notifications on the primary thread open a provider turn.
        adoptsHeldAgentTurns: true as const,
    };
}

/** The executable and proven version belong to one native Session or Run open. */
export function createCodexAppServerLaunchPreparation(exec: ExecService, signal?: AbortSignal) {
    let tool: ResolvedSystemTool | undefined;
    let versionOutput: string | undefined;
    const resolve = async (kind: 'shared' | 'native') => {
        signal?.throwIfAborted();
        return tool ??= await exec.systemTools.resolve({
            toolId: 'codex-cli', purpose: `Launch the Codex ${kind} app-server`, ...(signal ? { signal } : {}),
        });
    };
    return {
        resolve,
        async readVersion(kind: 'shared' | 'native', env: CodexAppServerEnv): Promise<string> {
            signal?.throwIfAborted();
            if (versionOutput !== undefined) return versionOutput;
            const resolved = tool ?? await resolve(kind);
            const { executable, executablePath } = resolved;
            const binary = await statLocalCodexBinary(executablePath);
            if (binary !== null) {
                const held = codexVersionProbeByExecutablePath.get(executablePath);
                if (held?.binary === binary) {
                    versionOutput = held.value;
                    return held.value;
                }
                const inFlight = codexVersionProbeInFlight.get(executablePath);
                if (inFlight) {
                    const output = await inFlight;
                    if (parseCodexCliStableVersion(output)) versionOutput = output;
                    return output;
                }
            }
            const sharedControl = kind === 'shared';
            const runProbe = async (): Promise<string> => {
                const result = await exec.run({
                    executable,
                    args: ['--version'],
                    cwd: { root: 'workspace', relativePath: '' },
                    env: buildCodexAppServerEnv(env),
                    ...(sharedControl ? { maxStdoutBytes: 4_096, maxStderrBytes: 4_096 } : {}),
                    timeoutMs: sharedControl ? readCodexAppServerStartupRpcTimeoutMs(env) : readCodexAppServerRpcTimeoutMs(env),
                }, signal ? { signal } : undefined);
                if (!codexProcessExitedSuccessfully(result) || result.stdoutTruncated || (sharedControl && result.stderrTruncated)) return '';
                const output = new TextDecoder().decode(result.stdout);
                if (parseCodexCliStableVersion(output)) {
                    versionOutput = output;
                    if (binary !== null) codexVersionProbeByExecutablePath.set(executablePath, { binary, value: output });
                }
                return output;
            };
            if (binary !== null) {
                const pending = runProbe().finally(() => { codexVersionProbeInFlight.delete(executablePath); });
                codexVersionProbeInFlight.set(executablePath, pending);
                return await pending;
            }
            return await runProbe();
        },
    };
}

export type CodexAppServerLaunchPreparation = ReturnType<typeof createCodexAppServerLaunchPreparation>;

type CodexNativeAppServerClientParams = Readonly<{
    exec: ExecService;
    logger?: Pick<LoggerService, 'debug'>;
    nativeLaunch?: AgentNativeLaunchQualifier;
    processEnv?: CodexAppServerEnv;
    cwd?: string;
    configOverrides?: readonly string[];
    disableUserMcpServers?: boolean;
    toolRestrictionRequired?: boolean;
    toolRestrictionAllowedMcpServerKeys?: readonly string[];
    nativeHome?: AgentSessionNativeHomeService;
    signal?: AbortSignal;
    initializeRequestOptions?: CodexAppServerRequestOptions;
    /** Content-free control diagnostics distinguish transport creation from initialization. */
    onInitialize?: () => void;
    onContinuationInitializeFailure?: (cause: ActionFailureCauseV1) => void;
    onStartupWaiting?: (waiting: boolean) => void;
    transport?: CodexAppServerTransport;
    runtimeStore?: CodexRuntimeStore;
    launchPreparation?: CodexAppServerLaunchPreparation;
}>;

export async function createCodexNativeAppServerClient(params: CodexNativeAppServerClientParams): Promise<DisposableCodexAppServerClient> {
    if (params.transport && params.transport.kind !== 'stdio') {
        const needsExecutable = (params.transport.kind === 'unixWebSocket' && params.transport.nativeProxy) || params.toolRestrictionRequired;
        const executable = params.launchPreparation && needsExecutable
            ? (await params.launchPreparation.resolve('native')).executable
            : undefined;
        const client = await verifyCodexNativeAppServerClient(params, await createUnlockedCodexNativeAppServerClient(params, undefined, executable), executable);
        if (params.transport.kind !== 'daemonProxy') return client;
        const store = resolveCodexDaemonProxyStore({ env: params.processEnv ?? process.env, cwd: params.cwd ?? process.cwd() });
        return bindCodexNativeRuntimeStore(client, store);
    }
    const env = params.processEnv ?? process.env;
    const launchPreparation = params.launchPreparation ?? createCodexAppServerLaunchPreparation(params.exec, params.signal);
    const resolvedSystemTool = await launchPreparation.resolve('native');
    let realtimeConversation: Promise<boolean> | undefined;
    const readRealtimeConversation = () => realtimeConversation ??= probeCodexRealtimeConversationFeature({
        exec: params.exec,
        executable: resolvedSystemTool.executable,
        executablePath: resolvedSystemTool.executablePath,
        env,
        ...(params.signal ? { signal: params.signal } : {}),
    });
    // Confinement and local store qualification can each require a version.
    // When either needs it, discover both facts in one wave before admission.
    const readVersion = async () => {
        const [versionOutput] = await Promise.all([
            launchPreparation.readVersion('native', env).catch(error => {
                if (params.signal?.aborted || readCodexAppServerProbeFailureCode(error)) throw error;
                return '';
            }),
            readRealtimeConversation(),
        ]);
        return versionOutput;
    };
    const versionOutput = params.toolRestrictionRequired ? await readVersion() : undefined;
    if (params.toolRestrictionRequired) {
        assertCodexToolRestrictionRuntimeSupported(parseCodexCliStableVersion(versionOutput ?? '')?.value);
    }
    const ready = await withCodexNativeStartupLock(
        async (configOverrides, admit, store) => {
            const realtimeConversationAdvertised = await readRealtimeConversation();
            const client = await params.exec.withSpawnAdmission(admit, async exec =>
                await createUnlockedCodexNativeAppServerClient({ ...params, exec, configOverrides,
                    processEnv: applyCodexRuntimeStoreEnvironment(env, store) }, {
                    executable: resolvedSystemTool.executable, executablePath: resolvedSystemTool.executablePath,
                    realtimeConversationAdvertised, requestedSqliteHome: store?.sqliteHome ?? null,
                }));
            return { configOverrides, store, client };
        },
        params.initializeRequestOptions?.signal ?? params.signal,
        params.logger,
        { processEnv: env, readVersion, versionOutput, configOverrides: params.configOverrides, cwd: params.cwd,
            separateNativeIdentity: params.nativeLaunch?.separateNativeIdentity, runtimeStore: params.runtimeStore, deferUntilSpawn: true },
        params.onStartupWaiting,
    );
    const verified = await verifyCodexNativeAppServerClient({ ...params, configOverrides: ready.configOverrides }, ready.client, resolvedSystemTool.executable);
    return bindCodexNativeRuntimeStore(verified, ready.store);
}

/** Local resume and fork use the store of the native process receiving the request. */
export function bindCodexNativeRuntimeStore(client: DisposableCodexAppServerClient, store: CodexRuntimeStore | null): DisposableCodexAppServerClient {
    if (!store) return client;
    let activeStore = store;
    const resolveStore = async (options?: CodexAppServerRequestOptions) => {
        const proven = await proveCodexNativeRuntimeStore({ store: activeStore,
            request: (method, value) => client.request(method, value, {
                signal: options?.signal, timeoutMs: options?.timeoutMs ?? undefined,
            }) });
        if (proven.sqliteHome) activeStore = proven;
        return proven;
    };
    return {
        ...client,
        readRuntimeSqliteHome: async options => (await resolveStore(options)).sqliteHome ?? undefined,
        async request(method, value, options) {
            if ((method === 'thread/resume' || method === 'thread/fork') && value && typeof value === 'object' && 'threadId' in value
                && typeof value.threadId === 'string') {
                const activeStore = await resolveStore(options);
                options?.signal?.throwIfAborted();
                await reconcileCodexResumeRolloutPath({ store: activeStore, vendorResumeId: value.threadId });
            }
            return await client.request(method, value, options);
        },
    };
}

export async function verifyCodexNativeAppServerClient(
    params: CodexNativeAppServerClientParams,
    client: DisposableCodexAppServerClient,
    executable?: ManagedExecutableRef,
): Promise<DisposableCodexAppServerClient> {
    if (!params.toolRestrictionRequired) return client;
    try {
        const resolvedExecutable = executable ?? (await params.exec.systemTools.resolve({ toolId: 'codex-cli', purpose: 'Verify the Codex native tool catalog' })).executable;
        const evidence = await readCodexToolRestrictionEvidence({ client, exec: params.exec, executable: resolvedExecutable,
            env: buildCodexAppServerEnv(params.processEnv ?? process.env), timeoutMs: readCodexAppServerRpcTimeoutMs(params.processEnv ?? process.env), cwd: params.cwd, configOverrides: params.configOverrides,
            nativeHome: params.nativeHome, signal: params.signal });
        return { ...client, launchFeatures: { ...client.launchFeatures, ...evidence } };
    } catch (error) {
        await client.dispose().catch(() => undefined);
        if (error instanceof PluginError || params.signal?.aborted || isCodexProxyTransport(params.transport) || !client.launchFeatures.realtimeConversationAdvertised) throw error;
        throw createCodexRealtimeEnabledAppServerLaunchUnavailableError(error);
    }
}

function annotateUnixSocketStartupFailure(error: unknown, transport: CodexNativeAppServerClientParams['transport']): void {
    if (transport?.kind !== 'unixWebSocket' || !(error instanceof Error)) return;
    const maximumPathBytes = process.platform === 'darwin' ? 103 : process.platform === 'linux' ? 107 : undefined;
    Object.assign(error, { transport: 'unixWebSocket', ...(maximumPathBytes === undefined ? {} : {
        socketPathLengthClass: Buffer.byteLength(transport.socketPath) <= maximumPathBytes ? 'within_limit' : 'exceeds_limit',
    }) });
}

async function createUnlockedCodexNativeAppServerClient(params: CodexNativeAppServerClientParams, prepared?: Readonly<{
    executable: ManagedExecutableRef;
    executablePath: string;
    realtimeConversationAdvertised: boolean;
    requestedSqliteHome: string | null;
}>, qualifiedExecutable?: ManagedExecutableRef): Promise<DisposableCodexAppServerClient> {
    const env = params.processEnv ?? process.env;
    const realtimeConversationAdvertised = params.transport?.kind === 'unixWebSocket'
        ? params.transport.realtimeConversationAdvertised
        : prepared?.realtimeConversationAdvertised === true;
    const proxyTransport = isCodexProxyTransport(params.transport);
    const enableRealtimeConversation = !proxyTransport && realtimeConversationAdvertised;
    let handle: Pick<PluginProtocolClientHandle<'jsonRpc'>, 'client' | 'process' | 'dispose'> | PluginJsonRpcConnection;
    try {
        handle = params.transport?.kind === 'unixWebSocket' && !params.transport.nativeProxy
            ? await params.exec.clients.connectJsonRpc({
                endpoint: { kind: 'unixWebSocket', socketPath: params.transport.socketPath },
                maxFrameBytes: readJsonLineMaxChars(env), requestTimeoutMs: readCodexAppServerRpcTimeoutMs(env),
            }, params.signal ? { signal: params.signal } : undefined)
            : await params.exec.clients.spawn(buildNativeCodexAppServerClientSpec({
                executable: prepared?.executable ?? qualifiedExecutable ?? (await params.exec.systemTools.resolve({
                    toolId: 'codex-cli', purpose: 'Launch the Codex native app-server',
                })).executable,
                env,
                configOverrides: params.configOverrides,
                disableUserMcpServers: params.disableUserMcpServers,
                enableRealtimeConversation,
                transport: params.transport,
            }), params.signal || (params.nativeLaunch && params.transport?.kind !== 'daemonProxy') ? {
                ...(params.signal ? { signal: params.signal } : {}),
                ...(params.nativeLaunch && params.transport?.kind !== 'daemonProxy' ? { nativeLaunch: params.nativeLaunch } : {}),
            } : undefined) as PluginProtocolClientHandle<'jsonRpc'>;
    } catch (error) {
        annotateUnixSocketStartupFailure(error, params.transport);
        if (error instanceof PluginError) throw error;
        if (params.signal?.aborted || !enableRealtimeConversation) throw error;
        throw createCodexRealtimeEnabledAppServerLaunchUnavailableError(error);
    }
    const launchFeatures: { realtimeConversationAdvertised: boolean; nativeVersion?: string } = {
        realtimeConversationAdvertised,
    };
    const client = wrapNativeCodexAppServerClient(handle, env, launchFeatures, params.logger, params.toolRestrictionAllowedMcpServerKeys);
    try {
        const initializeRequestOptions = params.initializeRequestOptions ?? (params.signal
            ? { signal: params.signal }
            : undefined);
        params.onInitialize?.();
        const initializeStartedAt = Date.now();
        const initialized = await initializeCodexAppServerClient({
            request: async (method, requestParams) => {
                const reply = await client.request(method, requestParams, initializeRequestOptions);
                params.logger?.debug('Codex startup phase', {
                    phase: 'initialize_reply', elapsedMs: Date.now() - initializeStartedAt,
                });
                return reply;
            },
            notify: async (method) => await client.notify(method),
        });
        params.logger?.debug('Codex startup phase', { phase: 'initialize', elapsedMs: Date.now() - initializeStartedAt });
        const { userAgent, codexHome } = initialized && typeof initialized === 'object'
            ? initialized as Readonly<{ userAgent?: unknown; codexHome?: unknown }>
            : {};
        const nativeVersion = typeof userAgent === 'string' ? /\/(\d+\.\d+\.\d+)(?:\s|$)/u.exec(userAgent)?.[1] : undefined;
        if (nativeVersion) launchFeatures.nativeVersion = nativeVersion;
        return prepared ? { ...client, launchDetails: {
            executablePath: prepared.executablePath,
            codexHome: typeof codexHome === 'string' && isAbsolute(codexHome) ? codexHome : null,
            requestedSqliteHome: prepared.requestedSqliteHome,
        } } : client;
    } catch (error) {
        annotateUnixSocketStartupFailure(error, params.transport);
        await client.dispose().catch(() => undefined);
        if (params.onContinuationInitializeFailure && prepared) {
            try {
                const { cause, localDetails } = projectCodexContinuationInitializeFailure({
                    error, env, requestedSqliteHome: prepared.requestedSqliteHome,
                });
                params.onContinuationInitializeFailure(cause);
                params.logger?.debug('Codex continuation app-server initialization failed', localDetails);
            } catch {
                // Diagnostic failure leaves the initiating error in charge.
            }
        }
        if (error instanceof PluginError) throw error;
        if (params.signal?.aborted || !enableRealtimeConversation) throw error;
        throw createCodexRealtimeEnabledAppServerLaunchUnavailableError(error);
    }
}
