import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { setTimeout, clearTimeout } from 'node:timers';
import { stat } from 'node:fs/promises';
import { createConnection } from 'node:net';

import {
    execFileWithDeadline,
    resolveWindowsCommandInvocation,
    type CommandInvocation,
} from '@happier-dev/cli-common/process';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import type { CatalogAgentLookupId } from '@/agent/catalog/types';
import type {
    AttachAvailabilityRequestV1,
    AttachSessionMetadataV1,
} from '@happier-dev/agents';
import type {
    AgentProviderCliAttachReachabilityV1,
    AgentTerminalLaunchPlan,
    AttachSurface,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentCliLaunchSpec } from '@/packagedRuntime/managedTools/requireAgentCliLaunchSpec';
import { requireAgentCliLaunchSpec } from '@/packagedRuntime/managedTools/requireAgentCliLaunchSpec';
import { AgentCliNotFoundError } from '@/packagedRuntime/managedTools/agentCliNotFoundError';
import { logger } from '@/ui/logger';
import type { HostAgentNativeLaunchAuthority } from '@/plugins/runtime/invocation/services/exec';
import { withHostProcessOwnerEnvironment } from '@/processes/ownerTag';
import { launchBorrowedTerminalProcess, type TerminalSpawnProcess, type BorrowedTerminalProcessIdentity } from '@/terminal/host/borrowedTerminalProcess';
import { finalizeSessionChildEnvironment } from '@/session/runtime/control/finalizeSessionChildEnvironment';
import { mergeProcessEnv, stripUnsetEnvironmentVariables } from '@/utils/processEnv/buildScopedProcessEnv';
import { runAgentTerminalPresentation } from '@/terminal/pty/agentTerminals';
import type { TerminalHostHandle, TerminalHostPreference } from '@happier-dev/agents';
import type { PreparedTerminalHostOwner } from '@/plugins/runtime/context/terminalHost';
import { SessionProviderCliAttachPrepareResultV1Schema } from '@happier-dev/protocol/sessions/control/sessionProviderCliAttachPrepareV1';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';
import type { SessionProviderCliAttachPrepareRequestV1 } from '@happier-dev/protocol';

const PROVIDER_ATTACH_STOP_GRACE_MS = 3_000;

type ProviderCliAttachHostFacts = Readonly<{ cliVersion: string | null }>;

export type ProviderCliAttachManagedServiceAccess = Readonly<{
    baseUrl: string;
    request(input: Readonly<{
        pathAndQuery: string;
        signal: AbortSignal;
    }>): Promise<Readonly<{ ok: boolean }>>;
    childEnvironment: Readonly<Record<string, string>>;
    isCurrent?(): boolean;
}>;

/** Host-owned managed custody, not a public Agent AttachSurface extension. */
export type HostProviderCliAttachRequest = Parameters<AttachSurface['attach']>[0] & Readonly<{
    onAttached(): Promise<void>;
    /** Captured original Session incarnation, not a caller-selected identity. */
    nativeLaunchAuthority?: HostAgentNativeLaunchAuthority;
    readSessionLaunchEnvironment?(keys: readonly string[]): Readonly<Record<string, string>>;
    /** Inputs prepared by the opened runtime for this managed launch only. */
    launchInputs?: Pick<AgentTerminalLaunchPlan, 'environment' | 'requiredFiles'>;
    /** Original Session placement, not authored native-presentation metadata. */
    workingDirectory?: string;
    /** Strict controller observation owns custody; ordinary AttachSurface never publishes it. */
    terminalClient?: Readonly<{
        onStarted(identity: BorrowedTerminalProcessIdentity): Promise<void>;
        onExited(identity: BorrowedTerminalProcessIdentity): Promise<void>;
    }>;
    /** Stream the native client from this Session's auxiliary PTY. */
    streamPresentation?: true;
    /** Captured host placement, supplied only by the admitted Session mode owner. */
    hostPresentation?: Readonly<{
        owner: PreparedTerminalHostOwner;
        preference: TerminalHostPreference;
        sessionName: string;
        workingDirectory: string;
        startupDeadline(): number;
        startupPollIntervalMs?: number;
        bindHost(handle: TerminalHostHandle): Promise<void>;
        waitForRetirement(handle: TerminalHostHandle, signal: AbortSignal): Promise<boolean>;
    }>;
    resolveManagedServiceAccess?(input: Readonly<{
        sessionId: string;
        /** Absent: the one server this Session owns, whose address no Session metadata names. */
        targetBaseUrl?: string;
        environmentKey: string;
        signal?: AbortSignal;
    }>): Promise<ProviderCliAttachManagedServiceAccess | null>;
}>;

export type HostProviderCliAttachSurface = AttachSurface & Readonly<{
    attachManaged(request: HostProviderCliAttachRequest): ReturnType<AttachSurface['attach']>;
    prepareInvocation(request: HostProviderCliAttachPreparationRequest): Promise<HostProviderCliAttachPreparation>;
}>;

export type HostProviderCliAttachPreparationRequest = Omit<HostProviderCliAttachRequest, 'onAttached' | 'hostPresentation' | 'streamPresentation' | 'terminalClient'>;
export type HostProviderCliAttachPreparation =
    | Extract<Awaited<ReturnType<AttachSurface['attach']>>, { ok: false }>
    | Readonly<{ ok: true; value: Readonly<{
        invocation: ReturnType<typeof resolveWindowsCommandInvocation>;
        childEnv: NodeJS.ProcessEnv;
        managedServiceAccess: ProviderCliAttachManagedServiceAccess | undefined;
        /** Declared Session settings and exact managed-service destinations allowed across launch placement. */
        launchEnvironmentKeys: readonly string[];
    }> }>;

export function isHostProviderCliAttachSurface(surface: unknown): surface is HostProviderCliAttachSurface {
    return typeof surface === 'object' && surface !== null
        && 'attachManaged' in surface && typeof surface.attachManaged === 'function'
        && 'prepareInvocation' in surface && typeof surface.prepareInvocation === 'function';
}

/** Existing public Attach delegates managed observations to the controller, never writes its state. */
export async function attachObservedNativeClient(params: Readonly<{
    surface: HostProviderCliAttachSurface;
    request: Parameters<AttachSurface['attach']>[0];
    providerSessionId: string;
    herdr: NonNullable<SessionProviderCliAttachPrepareRequestV1['terminalClient']>['herdr'];
    observe: (request: SessionProviderCliAttachPrepareRequestV1) => Promise<unknown>;
}>): Promise<Awaited<ReturnType<AttachSurface['attach']>>> {
    const observe = async (terminalClient?: SessionProviderCliAttachPrepareRequestV1['terminalClient']) => {
        const parsed = SessionProviderCliAttachPrepareResultV1Schema.safeParse(await params.observe({
            providerSessionId: params.providerSessionId, ...(terminalClient ? { terminalClient } : {}),
        }));
        if (!parsed.success || !parsed.data.ok || parsed.data.providerSessionId !== params.providerSessionId) {
            throw new Error('Managed native terminal observation was not admitted');
        }
    };
    await observe();
    return await params.surface.attachManaged({ ...params.request, onAttached: async () => {},
        terminalClient: {
            onStarted: async launcher => await observe({ attached: true, herdr: params.herdr, launcher }),
            onExited: async launcher => await observe({ attached: false, herdr: params.herdr, launcher }),
        },
    });
}

type ProviderCliAttachLaunch = Pick<AgentCliLaunchSpec, 'command' | 'args'>;

async function readProviderCliVersion(params: Readonly<{
    launch: ProviderCliAttachLaunch;
    args: readonly string[];
    env: NodeJS.ProcessEnv;
    nativeLaunchAuthority?: HostAgentNativeLaunchAuthority;
    signal?: AbortSignal;
    cwd?: string;
}>): Promise<string | null> {
    const authorized = params.nativeLaunchAuthority ? await params.nativeLaunchAuthority.authorize({
        command: params.launch.command, args: [...params.launch.args, ...params.args], cwd: params.cwd ?? process.cwd(),
        env: Object.fromEntries(Object.entries(params.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
    }, params.signal) : undefined;
    try {
        const result = await execFileWithDeadline(
            authorized?.command ?? params.launch.command,
            authorized?.args ?? [...params.launch.args, ...params.args],
            {
                env: authorized ? withHostProcessOwnerEnvironment(authorized.env, authorized.processOwnerTag) : params.env,
                cwd: authorized?.launcherCwd ?? authorized?.cwd,
                ...(authorized?.stdinPreamble ? { inputBytes: authorized.stdinPreamble } : {}),
                timeout: 5_000,
                windowsHide: true,
                ...(params.signal ? { signal: params.signal } : {}),
            },
        );
        const stdout = typeof result.stdout === 'string'
            ? result.stdout
            : result.stdout.toString('utf8');
        const normalized = stdout.trim();
        return normalized.length > 0 ? normalized : null;
    } catch {
        return null;
    } finally { await authorized?.release(); }
}

export type ProviderCliAttachTargetResult<TTarget extends object> =
    | Readonly<{ ok: true; value: TTarget }>
    | Readonly<{ ok: false; reason: string }>;

export type ProviderCliAttachTargetResolver<TTarget extends object> = (params: Readonly<{
    metadata: AttachSessionMetadataV1;
    fallbackServerBaseUrl?: string | null;
}>) => ProviderCliAttachTargetResult<TTarget>;

export async function probeLocalSocket(
    path: string,
    timeoutMs: number,
    dependencies: Readonly<{
        platform?: NodeJS.Platform;
        statPath?: typeof stat;
    }> = {},
): Promise<boolean> {
    if ((dependencies.platform ?? process.platform) === 'win32') {
        try {
            await (dependencies.statPath ?? stat)(path);
            return true;
        } catch {
            return false;
        }
    }
    return await new Promise<boolean>((resolve) => {
        const socket = createConnection(path);
        let settled = false;
        const finish = (reachable: boolean) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            socket.destroy();
            resolve(reachable);
        };
        const timeout = setTimeout(() => finish(false), timeoutMs);
        timeout.unref?.();
        socket.once('connect', () => finish(true));
        socket.once('error', () => finish(false));
    });
}

function isLocalAttachRequest(request: AttachAvailabilityRequestV1): boolean {
    if (request.hasLocalAttachmentInfo === true) return true;
    if (
        request.currentMachineId
        && request.sessionMachineId
        && request.currentMachineId === request.sessionMachineId
    ) {
        return true;
    }
    return false;
}

async function readFallbackServerBaseUrl(params: Readonly<{
    sessionId: string;
    readFallbackServerBaseUrl?: (
        input: Readonly<{ sessionId: string }>,
    ) => Promise<string | null>;
}>): Promise<string | null> {
    if (!params.readFallbackServerBaseUrl) return null;
    try {
        const value = await params.readFallbackServerBaseUrl({ sessionId: params.sessionId });
        return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
    } catch {
        return null;
    }
}

async function resolveTargetWithFallback<TTarget extends object>(params: Readonly<{
    metadata: AttachSessionMetadataV1;
    sessionId: string;
    resolver: ProviderCliAttachTargetResolver<TTarget>;
    readFallbackServerBaseUrl?: (
        input: Readonly<{ sessionId: string }>,
    ) => Promise<string | null>;
}>): Promise<ProviderCliAttachTargetResult<TTarget>> {
    const fallbackServerBaseUrl = await readFallbackServerBaseUrl({
        sessionId: params.sessionId,
        readFallbackServerBaseUrl: params.readFallbackServerBaseUrl,
    });
    return params.resolver({
        metadata: params.metadata,
        fallbackServerBaseUrl,
    });
}

async function settleProviderAttachCleanup(
    sessionId: string,
    step: string,
    cleanup: () => void | Promise<void>,
): Promise<void> {
    try {
        await cleanup();
    } catch {
        try {
            logger.infoFile('[provider-attach] Native attach cleanup failed', {
                error: 'provider_attach_cleanup_failed', sessionId, step,
            });
        } catch { /* Diagnostics cannot replace the attach outcome. */ }
    }
}

export function createProviderCliAttachSurface<TTarget extends object>(params: Readonly<{
    agentId: CatalogAgentLookupId;
    resolveTarget: ProviderCliAttachTargetResolver<TTarget>;
    createArgs: (target: TTarget, host: ProviderCliAttachHostFacts) => readonly string[];
    resolveReachability?: (
        target: TTarget,
        host: ProviderCliAttachHostFacts,
    ) => AgentProviderCliAttachReachabilityV1 | null;
    cliVersionArgs?: readonly string[];
    nonSecretLaunchEnvironmentKeys?: readonly string[];
    resolveCliVersion?: (input: Readonly<{
        launch: ProviderCliAttachLaunch;
        args: readonly string[];
        env: NodeJS.ProcessEnv;
        nativeLaunchAuthority?: HostAgentNativeLaunchAuthority;
        signal?: AbortSignal;
        cwd?: string;
    }>) => Promise<string | null>;
    readFallbackServerBaseUrl?: (
        input: Readonly<{ sessionId: string }>,
    ) => Promise<string | null>;
    managedServiceTargetBaseUrl?: (target: TTarget) => string | null;
    managedServiceCredentialEnvironmentKey?: string;
    managedServiceCredentialEnvironmentAliases?: readonly string[];
    resolveManagedServiceAccess?: (input: Readonly<{
        sessionId: string;
        targetBaseUrl: string;
    }>) => Promise<ProviderCliAttachManagedServiceAccess | null>;
    resolveLaunchSpec?: (
        env?: NodeJS.ProcessEnv,
    ) => ProviderCliAttachLaunch | Promise<ProviderCliAttachLaunch>;
    /** The Agent's program tool. An open Session resolves it itself: with separate users, this process can't. */
    readCommandToolId?: () => Promise<string>;
    resolveCommandInvocation?: (params: Readonly<{
        command: string;
        args: readonly string[];
        env?: NodeJS.ProcessEnv;
    }>) => CommandInvocation;
    spawnProcess?: TerminalSpawnProcess;
    fetchFn?: typeof fetch;
    probeSocket?: (path: string, timeoutMs: number) => Promise<boolean>;
    env?: NodeJS.ProcessEnv;
    reachabilityTimeoutMs?: number;
}>): HostProviderCliAttachSurface {
    const resolveReachability = params.resolveReachability;
    const resolveInvocation = params.resolveCommandInvocation ?? resolveWindowsCommandInvocation;
    const resolveLaunch = async (env: NodeJS.ProcessEnv, nativeLaunchAuthority?: HostAgentNativeLaunchAuthority,
        signal?: AbortSignal): Promise<ProviderCliAttachLaunch> => {
        if (nativeLaunchAuthority && params.readCommandToolId) {
            const resolved = await nativeLaunchAuthority.resolveSystemTool({ toolId: await params.readCommandToolId(),
                purpose: `Attach ${params.agentId} CLI session`, ...(signal ? { signal } : {}) });
            return { command: resolved.command, args: resolved.args ?? [] };
        }
        return await (params.resolveLaunchSpec ?? ((processEnv) =>
            requireAgentCliLaunchSpec(params.agentId, { processEnv })))(env);
    };
    const resolveHostFacts = async (
        env: NodeJS.ProcessEnv,
        selectedLaunch?: ProviderCliAttachLaunch,
        nativeLaunchAuthority?: HostAgentNativeLaunchAuthority,
        signal?: AbortSignal,
        cwd?: string,
    ): Promise<ProviderCliAttachHostFacts> => {
        if (!params.cliVersionArgs) return Object.freeze({ cliVersion: null });
        const launch = selectedLaunch ?? await resolveLaunch(env, nativeLaunchAuthority, signal);
        return Object.freeze({
            cliVersion: await (params.resolveCliVersion ?? readProviderCliVersion)({
                launch,
                args: params.cliVersionArgs,
                env,
                ...(nativeLaunchAuthority ? { nativeLaunchAuthority } : {}),
                ...(signal ? { signal } : {}),
                ...(cwd ? { cwd } : {}),
            }),
        });
    };
    const resolveExactManagedServiceAccess = async (
        sessionId: string,
        target: TTarget,
        hostRequest?: HostProviderCliAttachPreparationRequest,
    ): Promise<ProviderCliAttachManagedServiceAccess | null | undefined> => {
        const targetBaseUrl = params.managedServiceTargetBaseUrl?.(target);
        if (!targetBaseUrl) return undefined;
        try {
            const access = hostRequest?.resolveManagedServiceAccess
                ? params.managedServiceCredentialEnvironmentKey
                    ? await hostRequest.resolveManagedServiceAccess({
                        sessionId, targetBaseUrl,
                        environmentKey: params.managedServiceCredentialEnvironmentKey,
                        ...(hostRequest.signal ? { signal: hostRequest.signal } : {}),
                    })
                    : null
                : await params.resolveManagedServiceAccess?.({ sessionId, targetBaseUrl });
            if (!access || access.isCurrent?.() === false) return null;
            return new URL(access.baseUrl).toString()
                === new URL(targetBaseUrl).toString()
                ? access
                : null;
        } catch {
            return null;
        }
    };
    const evaluateAvailability: NonNullable<AttachSurface['evaluateAvailability']> = async (request) => {
            const target = await resolveTargetWithFallback({
                metadata: request.metadata,
                sessionId: request.sessionId,
                resolver: params.resolveTarget,
                readFallbackServerBaseUrl: isLocalAttachRequest(request)
                    ? params.readFallbackServerBaseUrl
                    : undefined,
            });
            if (!target.ok) {
                return {
                    available: false,
                    reasonCode: 'missing_metadata',
                    safeMessage: target.reason,
                };
            }
            if (request.depth === 'live') {
                if (!resolveReachability) {
                    return {
                        available: false,
                        reasonCode: 'unsupported',
                        safeMessage: 'Provider attach reachability is unavailable.',
                    };
                }
                let hostFacts: ProviderCliAttachHostFacts;
                try {
                    hostFacts = await resolveHostFacts(params.env ?? sessionProcessEnvironment());
                } catch (error) {
                    const missingProgram = error instanceof AgentCliNotFoundError
                        || (isPluginError(error) && (
                            error.code === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING
                            || error.code === 'plugin_exec_system_tool_unavailable'
                        ));
                    if (!missingProgram) throw error;
                    return { available: false, reasonCode: 'agent_unavailable', safeMessage: error.message };
                }
                const reachability = resolveReachability(target.value, hostFacts);
                if (!reachability) {
                    return {
                        available: false,
                        reasonCode: 'missing_metadata',
                        safeMessage: 'Provider attach reachability metadata is invalid.',
                    };
                }

                const timeoutMs = params.reachabilityTimeoutMs ?? 1_500;
                const reachable = reachability.kind === 'localSocket'
                    ? await (params.probeSocket ?? probeLocalSocket)(reachability.path, timeoutMs)
                    : await (async () => {
                        const controller = new AbortController();
                        const timeout = setTimeout(() => controller.abort(), timeoutMs);
                        timeout.unref?.();
                        try {
                            const access = await resolveExactManagedServiceAccess(
                                request.sessionId,
                                target.value,
                            );
                            if (access === null) return false;
                            if (access) {
                                const targetUrl = new URL(reachability.url);
                                const accessUrl = new URL(access.baseUrl);
                                if (targetUrl.origin !== accessUrl.origin) return false;
                                return (await access.request({
                                    pathAndQuery: `${targetUrl.pathname}${targetUrl.search}`,
                                    signal: controller.signal,
                                })).ok;
                            }
                            return Boolean((await (params.fetchFn ?? fetch)(reachability.url, {
                                method: 'GET',
                                signal: controller.signal,
                            }).catch(() => null))?.ok);
                        } finally {
                            clearTimeout(timeout);
                        }
                    })();
                if (!reachable) {
                    return {
                        available: false,
                        reasonCode: 'agent_unavailable',
                        retryable: true,
                        safeMessage: 'Provider attach target is unreachable.',
                    };
                }
            }
            return { available: true };
    };
    const prepareInvocation = async (request: HostProviderCliAttachPreparationRequest): Promise<HostProviderCliAttachPreparation> => {
            const { metadata, sessionId, signal, launchInputs } = request;
            signal?.throwIfAborted();
            if (launchInputs && !request.nativeLaunchAuthority) {
                return { ok: false, code: 'attach_failed', message: 'Provider attach launch authority is unavailable.' };
            }
            await request.nativeLaunchAuthority?.admit(signal);
            const environmentKey = params.managedServiceCredentialEnvironmentKey;
            const target = await resolveTargetWithFallback({
                metadata,
                sessionId,
                resolver: params.resolveTarget,
                readFallbackServerBaseUrl: request.resolveManagedServiceAccess && environmentKey
                    ? async () => (await request.resolveManagedServiceAccess!({
                        sessionId, environmentKey, ...(signal ? { signal } : {}),
                    }))?.baseUrl ?? null
                    : params.readFallbackServerBaseUrl,
            });
            if (!target.ok) {
                return {
                    ok: false,
                    code: 'attach_failed',
                    message: target.reason,
                };
            }

            const env = params.env ?? sessionProcessEnvironment();
            const managedServiceAccess = await resolveExactManagedServiceAccess(
                sessionId,
                target.value,
                request,
            );
            if (managedServiceAccess === null) {
                return {
                    ok: false,
                    code: 'attach_failed',
                    message: 'Provider attach managed-service access is unavailable.',
                };
            }
            const sessionEnvironment = params.nonSecretLaunchEnvironmentKeys
                ? request.readSessionLaunchEnvironment?.(params.nonSecretLaunchEnvironmentKeys) ?? {}
                : {};
            const preparedEnvironment = launchInputs?.environment;
            const explicitEnvironment = preparedEnvironment
                ? { ...stripUnsetEnvironmentVariables(sessionEnvironment, preparedEnvironment.unset), ...preparedEnvironment.values }
                : sessionEnvironment;
            const childEnv = finalizeSessionChildEnvironment({
                environment: mergeProcessEnv({
                    baseEnv: preparedEnvironment ? stripUnsetEnvironmentVariables(env, preparedEnvironment.unset) : env,
                    explicitEnv: explicitEnvironment,
                }),
                stackProcessKind: null,
            });
            const credentialEnvironmentKey =
                params.managedServiceCredentialEnvironmentKey;
            const credentialEnvironmentDestinations = credentialEnvironmentKey
                ? [
                    credentialEnvironmentKey,
                    ...(params.managedServiceCredentialEnvironmentAliases ?? []),
                ]
                : [];
            if (managedServiceAccess && credentialEnvironmentKey) {
                for (const environmentKey of credentialEnvironmentDestinations) {
                    delete childEnv[environmentKey];
                }
                const materializedCredential =
                    managedServiceAccess.childEnvironment[credentialEnvironmentKey];
                if (typeof materializedCredential === 'string') {
                    for (const environmentKey of credentialEnvironmentDestinations) {
                        childEnv[environmentKey] = materializedCredential;
                    }
                }
            }
            const launch = await resolveLaunch(childEnv, request.nativeLaunchAuthority, signal);
            await request.nativeLaunchAuthority?.admit(signal);
            const invocation = resolveInvocation({
                command: launch.command,
                args: [
                    ...launch.args,
                    ...params.createArgs(target.value, await resolveHostFacts(childEnv, launch, request.nativeLaunchAuthority, signal, request.workingDirectory)),
                ],
                env: childEnv,
            });
            signal?.throwIfAborted();
            if (managedServiceAccess?.isCurrent?.() === false) {
                return { ok: false, code: 'attach_failed', message: 'Provider attach managed-service access is unavailable.' };
            }
            return { ok: true, value: { invocation, childEnv, managedServiceAccess,
                launchEnvironmentKeys: [
                    ...Object.keys(explicitEnvironment).filter(key => Object.hasOwn(childEnv, key)),
                    ...(managedServiceAccess
                        ? credentialEnvironmentDestinations.filter(key => childEnv[key] !== undefined) : []),
                ],
            } };
    };
    const attach = async (request: Parameters<AttachSurface['attach']>[0] | HostProviderCliAttachRequest): Promise<Awaited<ReturnType<AttachSurface['attach']>>> => {
            const { metadata, sessionId, signal } = request;
            const onAttached = 'onAttached' in request ? request.onAttached : undefined;
            const terminalClient = 'onAttached' in request ? request.terminalClient : undefined;
            const hostPresentation = 'onAttached' in request ? request.hostPresentation : undefined;
            const nativeLaunchAuthority = 'nativeLaunchAuthority' in request ? request.nativeLaunchAuthority : undefined;
            const workingDirectory = 'workingDirectory' in request ? request.workingDirectory : undefined;
            const streamPresentation = 'onAttached' in request && request.streamPresentation;
            const startupDeadline = hostPresentation?.startupDeadline();
            if (signal?.aborted) return { ok: true, value: { exitCode: 0 } };
            let prepared: HostProviderCliAttachPreparation;
            try { prepared = await prepareInvocation(request); }
            catch (error) {
                if (signal?.aborted) return { ok: true, value: { exitCode: 0 } };
                throw error;
            }
            if (!prepared.ok) return prepared;
            const { invocation, childEnv, managedServiceAccess, launchEnvironmentKeys } = prepared.value;
            const launchInputs = 'launchInputs' in request ? request.launchInputs : undefined;
            const cwd = workingDirectory ?? hostPresentation?.workingDirectory ?? process.cwd();
            if (streamPresentation) childEnv.TERM ??= 'xterm-256color';
            const nativeLaunch = nativeLaunchAuthority
                ? await nativeLaunchAuthority.authorize({ command: invocation.command, args: [...invocation.args],
                    ...(launchInputs?.environment ? { unsetEnvKeys: launchInputs.environment.unset } : {}),
                    ...(launchInputs?.requiredFiles ? { requiredFiles: launchInputs.requiredFiles } : {}),
                    cwd, launchEnvironmentKeys, env: Object.fromEntries(Object.entries(childEnv).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) },
                    signal, launchInputs ? { materializeAgentEnvironment: true } : undefined)
                : undefined;
            if (streamPresentation) {
                if (!nativeLaunch || !onAttached) throw new Error('Provider presentation requires the Session launch owner');
                try {
                    if (managedServiceAccess?.isCurrent?.() === false) {
                        return { ok: false, code: 'attach_failed', message: 'Provider attach managed-service access is unavailable.' };
                    }
                    const exitCode = await runAgentTerminalPresentation({
                        sessionId, workingDirectory: cwd, launch: nativeLaunch, signal, onAttached,
                    });
                    return { ok: true, value: { exitCode } };
                } finally {
                    await settleProviderAttachCleanup(sessionId, 'release_launch', () => nativeLaunch.release());
                }
            }
            if (hostPresentation) {
                const localAbort = new AbortController();
                const retiredAbort = new AbortController();
                const ownerSignal = AbortSignal.any([localAbort.signal, ...(signal ? [signal] : [])]);
                const startupSignal = AbortSignal.any([ownerSignal, retiredAbort.signal]);
                let created: Awaited<ReturnType<PreparedTerminalHostOwner['createPreparedHost']>> | null = null;
                let physicallyRetired = false;
                let nativeCustodyTransferred = false;
                let phase = 'prepare_native';
                try {
                    created = await hostPresentation.owner.createPreparedHost({
                        preference: hostPresentation.preference, sessionName: hostPresentation.sessionName,
                        workingDirectory: nativeLaunch?.cwd ?? hostPresentation.workingDirectory,
                        spawnArgv: nativeLaunch ? [nativeLaunch.command, ...nativeLaunch.args] : [invocation.command, ...invocation.args],
                        spawnEnv: nativeLaunch ? withHostProcessOwnerEnvironment(nativeLaunch.env, nativeLaunch.processOwnerTag)
                            : Object.fromEntries(Object.entries(childEnv).filter(
                            (entry): entry is [string, string] => typeof entry[1] === 'string',
                        )),
                        windowsVerbatimArguments: invocation.windowsVerbatimArguments,
                        signal: ownerSignal,
                        ...(nativeLaunch ? { finalizeNativeLaunch: async () => {
                            await nativeLaunchAuthority?.admit(ownerSignal);
                            nativeCustodyTransferred = true;
                            return nativeLaunch;
                        } } : {}),
                        beforeSpawn: () => {
                            if (managedServiceAccess?.isCurrent?.() === false) throw new Error('Provider managed-service access was withdrawn');
                        },
                    });
                    phase = 'bind_host';
                    await hostPresentation.bindHost(created.handle);
                    const retirement = hostPresentation.waitForRetirement(created.handle, ownerSignal).then(retired => {
                        physicallyRetired = retired;
                        if (retired) retiredAbort.abort();
                        return retired;
                    });
                    void retirement.catch(() => undefined);
                    phase = 'await_native_spawn';
                    const status = await created.launch.awaitNativeSpawnResult!(
                        startupDeadline!, hostPresentation.startupPollIntervalMs, startupSignal,
                    );
                    if (physicallyRetired || ownerSignal.aborted) return { ok: true, value: { exitCode: 0 } };
                    if (status !== 'spawned') throw new Error('Native presentation startup was not confirmed');
                    phase = 'publish_attached';
                    await onAttached?.();
                    // Actual native startup owns the live presentation. Private cleanup
                    // failure is already observable at the artifact owner and is nonfatal.
                    await created.launch.discard().catch(() => undefined);
                    phase = 'wait_for_retirement';
                    await retirement;
                    return { ok: true, value: { exitCode: 0 } };
                } catch (error) {
                    logger.infoFile('[provider-attach] Hosted native presentation unavailable', {
                        error: 'managed_provider_attach_startup_failed', sessionId, phase,
                    });
                    if (signal?.aborted) return { ok: true, value: { exitCode: 0 } };
                    if (isPluginError(error) && error.code === 'PLUGIN_TERMINAL_HOST_UNAVAILABLE') throw error;
                    return { ok: false, code: 'attach_failed', message: 'Hosted native presentation startup failed.' };
                } finally {
                    // Cancel pending receipt/lifecycle work before awaiting exact disposal.
                    localAbort.abort();
                    if (created) {
                        const { handle } = created;
                        await settleProviderAttachCleanup(sessionId, 'dispose_host', () => hostPresentation.owner.dispose(handle,
                            physicallyRetired ? { kind: 'preserve_host', reason: 'runtime_recovery' }
                                : { kind: 'destroy_owned_host', reason: 'session_closed' }));
                    }
                    if (!nativeCustodyTransferred && nativeLaunch) {
                        await settleProviderAttachCleanup(sessionId, 'release_launch', () => nativeLaunch.release());
                    }
                }
            }
            let child: Awaited<ReturnType<typeof launchBorrowedTerminalProcess>>;
            try {
                child = await launchBorrowedTerminalProcess({
                    spawnArgv: nativeLaunch ? [nativeLaunch.command, ...nativeLaunch.args] : [invocation.command, ...invocation.args],
                    workingDirectory: nativeLaunch?.cwd ?? workingDirectory ?? process.cwd(),
                    spawnEnv: nativeLaunch ? withHostProcessOwnerEnvironment(nativeLaunch.env, nativeLaunch.processOwnerTag)
                        : Object.fromEntries(Object.entries(childEnv).filter(
                        (entry): entry is [string, string] => typeof entry[1] === 'string',
                    )),
                    envPassthroughKeys: [],
                    windowsVerbatimArguments: invocation.windowsVerbatimArguments,
                    beforeSpawn: async () => {
                        await nativeLaunchAuthority?.admit(signal);
                        if (managedServiceAccess?.isCurrent?.() === false) {
                            throw new Error('Provider managed-service access was withdrawn');
                        }
                    },
                    ...(params.spawnProcess ? { spawnProcess: params.spawnProcess } : {}),
                    ...(signal ? { signal } : {}),
                });
            } catch {
                if (nativeLaunch) await settleProviderAttachCleanup(sessionId, 'release_launch', () => nativeLaunch.release());
                return signal?.aborted
                    ? { ok: true, value: { exitCode: 0 } }
                    : { ok: false, code: 'attach_failed', message: 'Provider native attach startup failed.' };
            }

            let startupFailed = false;
            let clientAdmitted = false;
            let exitCode: number;
            let physicallySettled = false;
            try { exitCode = await new Promise<number>((resolve, reject) => {
                let stopTimer: NodeJS.Timeout | null = null;
                let startupPublication: Promise<void> | null = null;
                let finished = false;
                const finish = (code: number): void => {
                    if (finished) return;
                    finished = true;
                    if (stopTimer) {
                        clearTimeout(stopTimer);
                        stopTimer = null;
                    }
                    signal?.removeEventListener('abort', stop);
                    void Promise.resolve(startupPublication).then(async () => {
                        const { launcherIdentity } = child;
                        if (clientAdmitted && launcherIdentity && terminalClient) {
                            await settleProviderAttachCleanup(sessionId, 'publish_detach', () => terminalClient.onExited(launcherIdentity));
                        }
                        resolve(code);
                    }).catch(reject);
                };
                const stop = (): void => {
                    void child.signal('SIGINT').catch(() => {
                        logger.infoFile('[provider-attach] Failed to signal foreground attach process', {
                            error: 'provider_attach_cleanup_signal_failed', sessionId, signal: 'SIGINT',
                        });
                        // The exit/error event remains the authoritative settlement.
                    });
                    stopTimer = setTimeout(() => {
                        if (finished) return;
                        void child.signal('SIGKILL').catch(() => {
                            logger.infoFile('[provider-attach] Failed to signal foreground attach process', {
                                error: 'provider_attach_cleanup_signal_failed', sessionId, signal: 'SIGKILL',
                            });
                            // The exit/error event remains the authoritative settlement.
                        });
                    }, PROVIDER_ATTACH_STOP_GRACE_MS);
                    stopTimer.unref?.();
                };
                if (onAttached || terminalClient) {
                    startupPublication = Promise.resolve().then(async () => {
                        if (signal?.aborted) throw new Error('Managed attach startup cancelled');
                        if (terminalClient) {
                            if (!child.launcherIdentity) throw new Error('Native launcher custody is unavailable');
                            await terminalClient.onStarted(child.launcherIdentity);
                            clientAdmitted = true;
                        }
                        await onAttached?.();
                    }).catch(() => {
                        startupFailed = true;
                        if (!finished) stop();
                    });
                }
                void child.whenExited.then(
                    ({ code }) => finish(typeof code === 'number' ? code : 1),
                    (error: unknown) => {
                        finished = true;
                        if (stopTimer) clearTimeout(stopTimer);
                        signal?.removeEventListener('abort', stop);
                        reject(error);
                    },
                );
                signal?.addEventListener('abort', stop, { once: true });
                if (signal?.aborted) stop();
            }); physicallySettled = true; }
            catch (error) {
                await settleProviderAttachCleanup(sessionId, 'terminate_launcher', async () => {
                    await child.terminate();
                    physicallySettled = true;
                });
                throw error;
            } finally {
                // An ambiguous physical stop must retain the exact native
                // launch's material rather than pretending retirement.
                if (physicallySettled && nativeLaunch) await settleProviderAttachCleanup(sessionId, 'release_launch', () => nativeLaunch.release());
            }
            return startupFailed
                ? { ok: false, code: 'attach_failed', message: 'Managed provider attach startup failed.' }
                : { ok: true, value: { exitCode } };
    };
    return { evaluateAvailability, attach, attachManaged: attach, prepareInvocation };
}
