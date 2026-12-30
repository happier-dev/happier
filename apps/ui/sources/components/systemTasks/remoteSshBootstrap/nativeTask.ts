import { parseSshTarget } from '@happier-dev/protocol/ssh/sshTarget';
import { SystemTaskJsonValueSchema } from '@happier-dev/protocol/system/tasks/spec';
import { normalizePublicReleaseRingId, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import {
    buildRemoteBootstrapCommand,
    buildDedicatedDaemonInvocationCommand,
    createOpenSshHappierJsonExecutor,
    createRemoteSshBootstrapMachineTaskKind,
    executeRemoteSelfDownloadFirstPartyInstallPlan,
    installRemoteCli,
    installManagedGuestCliViaRemoteDownload,
    deliverManagedNativeArchive,
    normalizeRemoteReleaseArch,
    normalizeRemoteReleaseOs,
    parseRemoteBootstrapMachineParamsAsync,
    readManagedGuestCliInstallIdentity,
    resolveRemoteSelfDownloadFirstPartyInstallPlan,
    resolveSshBootstrapHostKeyPin,
    SystemTaskExecutionError,
    type DedicatedDaemonBootstrapExec,
    type RemoteCliInstallation,
    type RemoteSelfDownloadFirstPartyInstallPlan,
    normalizeRemoteBootstrapCliJsonResult,
} from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';

import type { NativeSshModule } from '@happier-dev/ssh-native';

import { approveRemoteMachinePairing } from '@/auth/enrollment/approveRemoteMachinePairing';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { safeBashSingleQuote } from '@happier-dev/cli-common/ssh/shellQuote';
import { encodeBase64 } from '@/encryption/base64';
import { isLoopbackHostname } from '@/sync/domains/server/url/serverUrlClassification';
import { randomUUID } from '@/platform/randomUUID';
import { withHomeCertificateFetch } from '@/sync/http/withHomeCertificateFetch';
import { runtimeFetch } from '@/utils/system/runtimeFetch';
import {
    NATIVE_SSH_BOOTSTRAP_TASK_KIND,
    type NativeSshTaskCredentials,
} from '../bridges/native';
import { buildNativeSystemTaskEvent } from '../bridges/events';
import { createNativeRemoteSshCommandRunner, type NativeRemoteSshCommandRunner } from './nativeCommandRunner';
export { readNativeSshBootstrapDedupeKey } from './nativeTaskIdentity';

type RemoteSshBootstrapMachineOptions = Parameters<typeof createRemoteSshBootstrapMachineTaskKind>[0];

export type NativeRemoteSshBootstrapEventSink = Readonly<{
    event: (payload: unknown) => void;
}>;

export type RunNativeRemoteSshBootstrapTaskParams = Readonly<{
    taskId: string;
    spec: Readonly<{
        kind: string;
        params: unknown;
    }>;
    nativeModule?: NativeSshModule | null;
    /** Captured Account credentials for ordinary approval at the original Home target. */
    approvalCredentials?: AuthCredentials;
    signal?: AbortSignal;
    events?: NativeRemoteSshBootstrapEventSink;
    commandRunner?: NativeRemoteSshCommandRunner;
    reviewedChild?: RemoteSshBootstrapMachineOptions['reviewedChild'];
    prepareDedicatedBootstrap?: NonNullable<Parameters<typeof installRemoteCli>[0]['bootstrap']>['prepareManagedBootstrap'];
    assertManagedEnrollmentCurrent?: RemoteSshBootstrapMachineOptions['assertManagedEnrollmentCurrent'];
    onEnrollmentDeadline?: RemoteSshBootstrapMachineOptions['onEnrollmentDeadline'];
    resumeMachineId?: RemoteSshBootstrapMachineOptions['resumeMachineId'];
    onInstalled?: () => Promise<void>;
    resolveInstallPlan?: (params: Readonly<{
        channel: PublicReleaseRingId;
        os: 'linux' | 'darwin';
        arch: 'x64' | 'arm64';
        remoteHomeDir?: string;
    }>) => Promise<RemoteSelfDownloadFirstPartyInstallPlan>;
    approveLocalAuthRequest?: (params: Readonly<{
        publicKey: string;
        homeServerIdentityId: string;
        pairing?: unknown;
        supportsTokenOnly?: boolean;
        endpointUrl: string;
    }>) => Promise<void>;
    prompt?: (payload: Readonly<{
        kind: string;
        stepId?: string;
        message: string;
        data?: unknown;
    }>) => Promise<unknown>;
}>;

function readRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : {};
}

function buildNativeSafeRecipeParams(value: unknown): unknown {
    const params = readRecord(value);
    const ssh = readRecord(params.ssh);
    if (ssh.auth !== 'keyfile' || typeof ssh.identityPrivateKey !== 'string' || !ssh.identityPrivateKey.trim()) {
        return value;
    }
    return {
        ...params,
        ssh: {
            ...ssh,
            auth: 'agent',
        },
    };
}

async function installRemoteCliViaNativeSelfDownload(params: Readonly<{
    channel?: string;
    signal?: AbortSignal;
    runTextCommand: (command: string, options?: Readonly<{ execTimeoutMs?: number; input?: string }>) => Promise<Readonly<{
        status: number;
        stdout: string;
        stderr: string;
    }>>;
    resolveInstallPlan?: RunNativeRemoteSshBootstrapTaskParams['resolveInstallPlan'];
} & RemoteCliInstallation>): Promise<Readonly<{ binaryPath: string }>> {
    const preflight = await params.runTextCommand([
        "printf '{\"platform\":\"%s\",\"arch\":\"%s\"}\\n'",
        '"$(uname -s | tr \'[:upper:]\' \'[:lower:]\')"',
        '"$(uname -m | tr \'[:upper:]\' \'[:lower:]\')"',
    ].join(' '));
    if (preflight.status !== 0) {
        throw new SystemTaskExecutionError(
            'native_ssh_remote_preflight_failed',
            preflight.stderr.trim() || 'Native SSH bootstrap could not resolve the remote platform.',
        );
    }
    const target = readRecord(JSON.parse(preflight.stdout.trim() || '{}'));
    const os = normalizeRemoteReleaseOs(target.platform);
    const arch = normalizeRemoteReleaseArch(target.arch);
    const channel = normalizePublicReleaseRingId(params.channel) || 'stable';
    const { homeUrl } = params;
    if (homeUrl) {
        const installed = await withHomeCertificateFetch(homeUrl, params.signal, async homeFetchImpl => {
            const guestCli = await readManagedGuestCliInstallIdentity({
                homeUrl, requireHomePayload: params.requireHomePayload, guestCli: params.guestCli,
                signal: params.signal, homeFetchImpl, fetchImpl: runtimeFetch,
            });
            if (!guestCli) return undefined;
            return await installManagedGuestCliViaRemoteDownload({
                homeUrl, channel, os, arch, remoteHomeDir: params.remoteHomeDir, guestCli,
                signal: params.signal, ...(homeFetchImpl ? { homeFetchImpl } : {}), fetchImpl: runtimeFetch,
                transferArchive: ({ path, chunks }) => {
                    const exec: DedicatedDaemonBootstrapExec = request => params.runTextCommand(params.daemonUsername
                        ? buildDedicatedDaemonInvocationCommand(request.command, channel) : request.command,
                        { input: request.input });
                    return deliverManagedNativeArchive({ chunks, guestPath: path, resource: {}, signal: params.signal }, {
                        exec,
                        putFile: async ({ path, bytes, signal }) => {
                            signal?.throwIfAborted();
                            const result = await exec({ command: `umask 077; base64 -d > ${safeBashSingleQuote(path)}`, input: encodeBase64(bytes) });
                            if (result.status !== 0) throw new SystemTaskExecutionError('remote_command_failed', 'Native SSH payload transfer failed.');
                        },
                    });
                },
                runRemoteText: command => params.runTextCommand(params.daemonUsername
                    ? buildDedicatedDaemonInvocationCommand(command, channel) : command),
            });
        });
        if (installed) return installed;
    }
    const plan = params.resolveInstallPlan
        ? await params.resolveInstallPlan({ channel, os, arch, ...(params.remoteHomeDir ? { remoteHomeDir: params.remoteHomeDir } : {}) })
        : await resolveRemoteSelfDownloadFirstPartyInstallPlan({
            componentId: 'happier-cli',
            channel,
            os,
            arch,
            runRemoteText: command => params.runTextCommand(command),
            ...(params.remoteHomeDir ? { remoteHomeDir: params.remoteHomeDir } : {}),
        });
    const installResult = await executeRemoteSelfDownloadFirstPartyInstallPlan({
        componentId: 'happier-cli', channel, plan, keepNewer: true,
        ...(params.remoteHomeDir ? { remoteHomeDir: params.remoteHomeDir } : {}),
        runRemoteText: (command) => params.runTextCommand(
            params.daemonUsername ? buildDedicatedDaemonInvocationCommand(command, channel) : command,
            { execTimeoutMs: 600_000 },
        ),
    });
    if (installResult.status !== 0) {
        throw new SystemTaskExecutionError(
            'native_ssh_remote_cli_install_failed',
            installResult.stderr.trim() || 'Native SSH bootstrap remote self-download install failed.',
        );
    }
    return { binaryPath: plan.binaryPath };
}

export async function readNativeSshTaskCredentials(spec: Readonly<{
    kind: string;
    params: unknown;
}>): Promise<NativeSshTaskCredentials> {
    if (spec.kind !== NATIVE_SSH_BOOTSTRAP_TASK_KIND) {
        throw new Error('native_ssh_task_not_allowed');
    }
    await parseRemoteBootstrapMachineParamsAsync(spec.params);
    const params = readRecord(spec.params);
    const ssh = readRecord(params.ssh);
    const parsedTarget = parseSshTarget(String(ssh.target ?? ''));
    const host = parsedTarget.host.trim();
    const username = parsedTarget.username.trim();
    const port = typeof ssh.port === 'number' && Number.isInteger(ssh.port) && ssh.port > 0
        ? ssh.port
        : 22;
    if (!host || !username) {
        throw new Error('native_ssh_missing_credentials');
    }

    const authMode = ssh.auth;
    const password = typeof ssh.password === 'string' ? ssh.password : undefined;
    const privateKeyPem = typeof ssh.identityPrivateKey === 'string' ? ssh.identityPrivateKey : undefined;
    if (authMode === 'password' && !password) {
        throw new Error('native_ssh_missing_credentials');
    }
    if (authMode === 'keyfile' && !privateKeyPem) {
        throw new Error('native_ssh_missing_credentials');
    }
    if (authMode !== 'password' && authMode !== 'keyfile') {
        throw new Error('native_ssh_missing_credentials');
    }
    return {
        host,
        port,
        username,
        auth: {
            username,
            ...(authMode === 'password' && password ? { password } : {}),
            ...(authMode === 'keyfile' && privateKeyPem ? { privateKeyPem } : {}),
        },
    };
}

export async function runNativeRemoteSshBootstrapTask(
    params: RunNativeRemoteSshBootstrapTaskParams,
): Promise<unknown> {
    const credentials = await readNativeSshTaskCredentials(params.spec);
    params.events?.event(buildNativeSystemTaskEvent({
        taskId: params.taskId,
        tsMs: Date.now(),
        input: {
            type: 'started',
            stepId: 'native.ssh.bootstrap.prepare',
            message: 'Preparing native SSH bootstrap.',
        },
    }));
    if (params.signal?.aborted) {
        throw new Error('native_ssh_task_cancelled');
    }
    if (!params.nativeModule) {
        throw new Error('native_ssh_engine_unavailable');
    }
    const parsed = await parseRemoteBootstrapMachineParamsAsync(params.spec.params);
    const commandRunner = params.commandRunner ?? createNativeRemoteSshCommandRunner();
    let hostKeyDecision: Parameters<NativeRemoteSshCommandRunner['runTextCommand']>[0]['hostKeyDecision'];
    const exec: DedicatedDaemonBootstrapExec = async (request) => await commandRunner.runTextCommand({
        nativeModule: params.nativeModule!,
        credentials,
        hostKeyDecision,
        command: request.command,
        signal: request.signal ?? params.signal,
        requestIdPrefix: params.taskId,
        ...(request.timeoutMs ? { execTimeoutMs: request.timeoutMs } : {}),
        ...(request.input !== undefined ? { input: request.input } : {}),
        ...(request.onStdoutChunk ? { onStdoutChunk: request.onStdoutChunk } : {}),
    });
    const taskKind = createRemoteSshBootstrapMachineTaskKind({
        reviewedChild: params.reviewedChild,
        assertManagedEnrollmentCurrent: params.assertManagedEnrollmentCurrent,
        onEnrollmentDeadline: params.onEnrollmentDeadline,
        resumeMachineId: params.resumeMachineId,
        resolveHostTrust: async ({ ssh }) => {
            const fingerprintSha256 = resolveSshBootstrapHostKeyPin(ssh);
            hostKeyDecision = fingerprintSha256 ? { decision: 'accept-once', fingerprintSha256 } : undefined;
            return { status: 'trusted' };
        },
        installRemoteCli: async ({ parsed: installTarget, signal, context }) => {
            await installRemoteCli({
                channel: installTarget.channel ?? 'stable', signal,
                transport: {
                    exec,
                    install: placement => installRemoteCliViaNativeSelfDownload({
                        channel: installTarget.channel,
                        signal,
                        ...placement,
                        runTextCommand: (command, options) => exec({ command, signal, timeoutMs: options?.execTimeoutMs, input: options?.input }),
                        resolveInstallPlan: params.resolveInstallPlan,
                    }),
                },
                bootstrap: { parsed: installTarget, context, createPromptId: randomUUID,
                    prepareManagedBootstrap: params.prepareDedicatedBootstrap },
            });
            await params.onInstalled?.();
        },
        createRemoteEnrollmentExecutor: ({ parsed: enrollmentTarget, auth, knownHostsMode, signal }) => (
            createOpenSshHappierJsonExecutor({
                ssh: enrollmentTarget.ssh,
                auth,
                knownHostsMode,
                channel: enrollmentTarget.channel === 'dev' ? 'publicdev' : enrollmentTarget.channel,
                enrollmentIdentity: enrollmentTarget.enrollmentIdentity,
                runRemoteText: async ({ remoteCommand, timeoutMs, onStdoutChunk, input, signal: commandSignal }) => (
                    await exec({
                        command: remoteCommand,
                        signal: commandSignal ?? signal ?? params.signal,
                        timeoutMs,
                        ...(input !== undefined ? { input } : {}),
                        ...(onStdoutChunk ? { onStdoutChunk } : {}),
                    })
                ),
            })
        ),
        approveLocalAuthRequest: async ({ publicKey, homeServerIdentityId, pairing, supportsTokenOnly, parsed: approvalTarget }) => {
            if (params.approveLocalAuthRequest) {
                await params.approveLocalAuthRequest({
                    publicKey,
                    homeServerIdentityId,
                    ...(pairing !== undefined ? { pairing } : {}),
                    ...(supportsTokenOnly === true ? { supportsTokenOnly: true } : {}),
                    endpointUrl: approvalTarget.relay.relayUrl,
                });
                return;
            }
            await approveRemoteMachinePairing({
                publicKey,
                homeServerIdentityId,
                ...(pairing !== undefined ? { pairing } : {}),
                ...(supportsTokenOnly === true ? { supportsTokenOnly: true } : {}),
                // The native entry point owns the original strict target. Keep
                // that identity-bearing projection intact even when the shared
                // recipe derives a relay-adjusted approval view.
                parsed,
                credentials: params.approvalCredentials,
            });
        },
        runRemoteCommand: async ({ label, data, timeoutMs }) => {
            const localServerUrl = typeof data?.localServerUrl === 'string' ? data.localServerUrl.trim() : '';
            const output = await commandRunner.runJsonCommand({
                nativeModule: params.nativeModule!,
                credentials,
                hostKeyDecision,
                command: buildRemoteBootstrapCommand({
                    label,
                    channel: parsed.channel,
                    serverUrl: parsed.relay.relayUrl,
                    localServerUrl: localServerUrl || undefined,
                    webappUrl: isLoopbackUrl(parsed.relay.webappUrl) ? undefined : parsed.relay.webappUrl,
                    daemonServiceMode: parsed.serviceMode,
                    enrollmentIdentity: parsed.enrollmentIdentity,
                    data: label === 'relay.runtime.install'
                        ? {
                            relayRuntimeMode: parsed.relayRuntime?.mode ?? 'user',
                            relayRuntimeEnv: parsed.relayRuntime?.env,
                        }
                        : undefined,
                }),
                signal: params.signal,
                requestIdPrefix: params.taskId,
                ...(label === 'relay.runtime.install' ? { execTimeoutMs: 600_000 }
                    : timeoutMs != null ? { execTimeoutMs: timeoutMs } : {}),
            });
            return normalizeNativeRemoteCommandResult(output, label);
        },
    });

    return await taskKind.run({
        taskId: params.taskId,
        params: SystemTaskJsonValueSchema.parse(buildNativeSafeRecipeParams(params.spec.params)),
        signal: params.signal ?? new AbortController().signal,
        emit: (event) => {
            params.events?.event(buildNativeSystemTaskEvent({
                taskId: params.taskId,
                tsMs: Date.now(),
                input: event,
            }));
        },
        prompt: async (prompt) => {
            params.events?.event(buildNativeSystemTaskEvent({
                taskId: params.taskId,
                tsMs: Date.now(),
                input: {
                    type: 'prompt',
                    stepId: prompt.stepId,
                    message: prompt.message,
                    data: {
                        kind: prompt.kind,
                        ...(typeof prompt.data === 'object' && prompt.data !== null && !Array.isArray(prompt.data)
                            ? prompt.data
                            : {}),
                    },
                },
            }));
            if (!params.prompt) {
                throw new SystemTaskExecutionError('native_ssh_prompt_unhandled', 'Native SSH bootstrap prompt was not handled.');
            }
            return await params.prompt(prompt);
        },
    });
}

function normalizeNativeRemoteCommandResult(output: unknown, label: string): Readonly<{
    ok: boolean;
    data: Record<string, unknown>;
}> {
    const record = readRecord(output);
    if (typeof record.ok === 'boolean') {
        if (label === 'auth.status' && record.ok === false) {
            return normalizeRemoteBootstrapCliJsonResult(record, true);
        }
        return {
            ok: record.ok,
            data: readRecord(record.data),
        };
    }
    return {
        ok: true,
        data: record,
    };
}

function isLoopbackUrl(value: unknown): boolean {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) {
        return false;
    }
    try {
        return isLoopbackHostname(new URL(text).hostname);
    } catch {
        return false;
    }
}
