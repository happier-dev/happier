import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';

import type { AgentSessionHostServices } from '@happier-dev/plugin-sdk/agents/runtime';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import { SESSION_PROVIDER_TRANSCRIPT_EVENT_ID_V1, SessionProviderTranscriptEventPayloadV1Schema } from '@happier-dev/protocol/plugins/events/session';
import type { PluginExecutionScopeV1 } from '@happier-dev/protocol';

import { configuration } from '@/configuration';
import { resolveReleaseRingScopedBasename } from '@/cli/runtime/publicReleaseChannel';
import { resolveCliRuntimeAssetPath } from '@/packagedRuntime/assets/resolveCliRuntimeAssetPath';
import { buildMissingJavaScriptRuntimeMessage } from '@/packagedRuntime/js/buildMissingJavaScriptRuntimeMessage';
import { resolveJavaScriptRuntimeExecutable } from '@/packagedRuntime/js/resolveJavaScriptRuntimeExecutable';
import { logger } from '@/ui/logger';
import { isBun } from '@/utils/runtime';
import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';
import { isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import { registerTranscriptSecret } from '@/api/session/client/transport/transcriptSecretRedaction';
import type { TranscriptFileFollowPathGrantEvidence } from '../../context/transcripts/fileFollowGrants';

import {
    startSessionHookServer,
    type PermissionHookPayload,
    type SessionHookPayload,
    type StatuslineHookPayload,
} from './server';

type AgentSessionHooksService = AgentSessionHostServices['sessionHooks'];
type HostSessionHookLifecycle =
    | Readonly<{ kind: 'runner' }>
    | Readonly<{ kind: 'session'; sessionId: string }>;
type HostSessionHookServerStartRequest = Parameters<AgentSessionHooksService['startServer']>[0] & Readonly<{ takeTerminalNotice?: () => string | null }> & (
    | Readonly<{
        providerId: string;
        sessionId: string;
        lifecycle?: HostSessionHookLifecycle;
        scope?: never;
    }>
    | Readonly<{
        providerId: string;
        scope: Extract<PluginExecutionScopeV1, { kind: 'execution_run' }>;
        sessionId?: never;
        lifecycle?: never;
    }>
);
type HostSessionHookPluginDirCreateRequest =
    Parameters<AgentSessionHooksService['createPluginDir']>[0]
    & (
        | Readonly<{
            providerId: string;
            lifecycle?: HostSessionHookLifecycle;
            scope?: never;
        }>
        | Readonly<{
            providerId: string;
            scope: Extract<PluginExecutionScopeV1, { kind: 'execution_run' }>;
            lifecycle?: never;
        }>
    );
type HostSessionProviderTranscriptPublishRequest =
    Parameters<AgentSessionHooksService['publishProviderTranscript']>[0]
    & Readonly<{
        providerId: string;
        sessionId: string;
    }>;

type HostSessionHookObservationRequest = Parameters<AgentSessionHooksService['observeSessionHook']>[0] & (
    | Readonly<{ providerId: string; sessionId: string; scope?: never }>
    | Readonly<{ providerId: string; scope: Extract<PluginExecutionScopeV1, { kind: 'execution_run' }>; sessionId?: never }>
);

export type HostSessionHooksOwner = Readonly<{
    observeSessionHook(request: HostSessionHookObservationRequest): Promise<void>;
    startServer(
        request: HostSessionHookServerStartRequest,
    ): ReturnType<AgentSessionHooksService['startServer']>;
    resolveForwarderAssets(): ReturnType<AgentSessionHooksService['resolveForwarderAssets']>;
    createPluginDir(
        request: HostSessionHookPluginDirCreateRequest,
    ): ReturnType<AgentSessionHooksService['createPluginDir']>;
    disposePluginDir(pluginDir: string): ReturnType<AgentSessionHooksService['disposePluginDir']>;
    publishProviderTranscript(
        request: HostSessionProviderTranscriptPublishRequest,
    ): ReturnType<AgentSessionHooksService['publishProviderTranscript']>;
}>;

export type CreateSessionHooksServiceParams = Readonly<{
    happyHomeDir: string;
    addDisposable?: (disposable: { dispose(): Promise<void> | void }) => unknown;
    publishHostEvent?: (name: string, payload?: unknown) => Promise<void>;
    grantTranscriptFileFollowPath?: (request: SessionHookTranscriptFileFollowGrantRequest) => Promise<void>;
    hasCapability: (capability: string) => boolean;
}>;

export type SessionHookTranscriptFileFollowGrantRequest = Readonly<{
    providerId: string;
    scope: PluginExecutionScopeV1;
    providerSessionId: string;
    eventName: string;
    transcriptPath: string;
    evidence: TranscriptFileFollowPathGrantEvidence;
    providerPayload: SessionHookPayload;
}>;

let pluginDirSequence = 0;
let secretDirSequence = 0;
const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const SESSION_HOOKS_CAPABILITY = 'sessionHooks';

/**
 * `ctx.sessionHooks` denials reach plugin authors directly, so they ARE canonical
 * PluginErrors. Never assign `name` here - `isPluginError` recognizes the contract
 * by name+data, not by class identity.
 */
export class PluginSessionHooksError extends PluginError {
    constructor(message: string) {
        super({ code: 'PLUGIN_SESSION_HOOKS_CAPABILITY_REQUIRED', message });
    }
}

function sanitizePathSegment(value: string, fallback: string): string {
    return value.trim().replace(/[^a-zA-Z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '') || fallback;
}

function sanitizeProviderId(providerId: string): string {
    return sanitizePathSegment(providerId, 'provider');
}

function shortStableDigest(...values: string[]): string {
    const digest = createHash('sha256')
        .update(values.join('\0'))
        .digest('hex')
        .slice(0, 16);
    return digest;
}

function resolveHookSessionsRoot(happyHomeDir: string): string {
    return join(
        happyHomeDir,
        resolveReleaseRingScopedBasename('session-hooks', configuration.publicReleaseRing),
    );
}

function resolveHookSessionScopeRoot(happyHomeDir: string, sessionId: string): string {
    return join(
        resolveHookSessionsRoot(happyHomeDir),
        `session-${sanitizePathSegment(sessionId, 'session')}-${shortStableDigest(sessionId)}`,
    );
}

function resolveHookSessionRoot(params: Readonly<{
    happyHomeDir: string;
    providerId: string;
    sessionId: string;
}>): string {
    return join(
        resolveHookSessionScopeRoot(params.happyHomeDir, params.sessionId),
        `${sanitizeProviderId(params.providerId)}-session-${sanitizePathSegment(params.sessionId, 'session')}-${shortStableDigest(params.providerId)}`,
    );
}

function resolveHookResourceLifecycle(request: Readonly<{
    lifecycle?: HostSessionHookLifecycle;
    lifetime?: 'invocation';
}>): HostSessionHookLifecycle | undefined {
    if (request.lifetime !== undefined && request.lifetime !== 'invocation') {
        throw new PluginError({ code: 'plugin_session_hook_lifetime_invalid', message: 'The hook resource lifetime is unsupported.' });
    }
    return request.lifetime === 'invocation' ? { kind: 'runner' } : request.lifecycle;
}

function resolveHookPluginDirPath(params: Readonly<{
    happyHomeDir: string;
    pluginsRoot: string;
    request: HostSessionHookPluginDirCreateRequest;
}>): string {
    const providerSegment = sanitizeProviderId(params.request.providerId);
    const lifecycle = resolveHookResourceLifecycle(params.request);
    if (lifecycle?.kind === 'session') {
        return join(resolveHookSessionRoot({
            happyHomeDir: params.happyHomeDir,
            providerId: params.request.providerId,
            sessionId: lifecycle.sessionId,
        }), 'plugin');
    }
    return join(params.pluginsRoot, `${providerSegment}-${process.pid}-${pluginDirSequence++}`);
}

function shouldRetainHookPluginDir(request: HostSessionHookPluginDirCreateRequest): boolean {
    return resolveHookResourceLifecycle(request)?.kind === 'session';
}

function resolveNodeExecutable(): string {
    const nodeExecutable = resolveJavaScriptRuntimeExecutable({ isBunRuntime: isBun() });
    if (!nodeExecutable) {
        throw new ReferenceError(buildMissingJavaScriptRuntimeMessage('session hook forwarder'));
    }
    return nodeExecutable;
}

function resolveHookPluginsRoot(happyHomeDir: string): string {
    return join(
        happyHomeDir,
        'tmp',
        resolveReleaseRingScopedBasename('hook-plugins', configuration.publicReleaseRing),
    );
}

function resolveHookSecretsRoot(happyHomeDir: string): string {
    return join(
        happyHomeDir,
        'tmp',
        resolveReleaseRingScopedBasename('hook-secrets', configuration.publicReleaseRing),
    );
}

function resolvePluginFilePath(pluginDir: string, relativePath: string): string {
    const normalized = normalize(relativePath);
    if (
        !normalized
        || isAbsolute(normalized)
        || normalized === '..'
        || normalized.startsWith(`..${sep}`)
        || normalized.includes(`${sep}..${sep}`)
    ) {
        throw new Error(`Invalid session hook plugin file path: ${relativePath}`);
    }
    return join(pluginDir, normalized);
}

function toFileContents(file: HostSessionHookPluginDirCreateRequest['files'][number]): string {
    if (typeof file.contents === 'string') return file.contents;
    return `${JSON.stringify(file.json, null, 2)}\n`;
}

function readString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function readSessionHookEventName(data: SessionHookPayload): string {
    return readString(data.hook_event_name) ?? readString(data.hookEventName) ?? 'SessionStart';
}

function readSessionHookTranscriptPath(data: SessionHookPayload): string | null {
    return readString(data.transcript_path) ?? readString(data.transcriptPath);
}

async function applyPrivateMode(path: string, mode: number): Promise<void> {
    if (process.platform === 'win32') return;
    await chmod(path, mode);
}

async function createPrivateDirectory(dirPath: string): Promise<void> {
    await mkdir(dirPath, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
    await applyPrivateMode(dirPath, PRIVATE_DIRECTORY_MODE);
}

async function createPrivateDirectoryTree(rootDir: string, targetDir: string): Promise<void> {
    await createPrivateDirectory(rootDir);
    if (!isCanonicalAbsolutePathInsideRoot(rootDir, targetDir)) {
        throw new Error('Session hook private directory escaped its owned root');
    }
    const relativePath = relative(rootDir, targetDir);
    let currentDir = rootDir;
    for (const segment of relativePath.split(sep).filter(Boolean)) {
        currentDir = join(currentDir, segment);
        await createPrivateDirectory(currentDir);
    }
}

async function writePrivateFile(filePath: string, contents: string): Promise<void> {
    await writeFile(filePath, contents, { encoding: 'utf8', mode: PRIVATE_FILE_MODE });
    await applyPrivateMode(filePath, PRIVATE_FILE_MODE);
}

function assertSessionHooksCapability(params: CreateSessionHooksServiceParams): void {
    if (!params.hasCapability(SESSION_HOOKS_CAPABILITY)) {
        throw new PluginSessionHooksError(
            `ctx.sessionHooks requires the manifest-derived '${SESSION_HOOKS_CAPABILITY}' runtime capability`,
        );
    }
}

async function grantSessionHookTranscriptPath(params: Readonly<{
    service: CreateSessionHooksServiceParams;
    request: HostSessionHookObservationRequest;
    providerSessionId: string;
    data: SessionHookPayload;
    transcript: Readonly<{ eventName: string | null; path: string | null }>;
    admissions: Map<string, Promise<void>>;
    expectedPrimaryPath?: string;
}>): Promise<string | null> {
    const { eventName, path: transcriptPath } = params.transcript;
    if (!eventName || !transcriptPath) return null;
    const expectedPrimaryPath = params.expectedPrimaryPath;
    if (expectedPrimaryPath ? eventName !== 'UserPromptSubmit' : eventName !== 'SessionStart' && eventName !== 'Statusline') return null;
    const grant = params.service.grantTranscriptFileFollowPath;
    if (!grant) return expectedPrimaryPath ? null : transcriptPath;
    const scope = params.request.scope !== undefined
        ? params.request.scope
        : Object.freeze({ kind: 'session' as const, sessionId: params.request.sessionId });
    const providerSessionId = params.providerSessionId;
    const evidence: TranscriptFileFollowPathGrantEvidence = expectedPrimaryPath
        ? { kind: 'retainedSessionHookTranscriptPath', providerSessionId, expectedPrimaryPath }
        : { kind: eventName === 'SessionStart' ? 'sessionStartTranscriptPath' : 'authenticatedStatuslineTranscriptPath', providerSessionId };
    // A retained hook proves an existing exact file only. A later startup or
    // statusline observation keeps its own pending-file and companion authority.
    const key = JSON.stringify([params.request.providerId, scope, providerSessionId, transcriptPath, expectedPrimaryPath]);
    // Bind the checked physical coordinate, not a mutable alias from the hook.
    const admittedPath = expectedPrimaryPath ?? transcriptPath;
    const existing = params.admissions.get(key);
    if (existing) {
        await existing;
        return admittedPath;
    }
    const admission = grant({
        providerId: params.request.providerId,
        scope,
        providerSessionId: params.providerSessionId,
        eventName,
        transcriptPath,
        evidence,
        providerPayload: params.data,
    });
    // Admission belongs to this native binding, including a settled refusal.
    params.admissions.set(key, admission);
    await admission;
    return admittedPath;
}

async function createHookSecretFiles(params: Readonly<{
    happyHomeDir: string;
    providerId: string;
    lifecycle?: HostSessionHookServerStartRequest['lifecycle'];
}>): Promise<Readonly<{
    secretDir: string | null;
    retained: boolean;
    sessionHookSecret: string;
    permissionHookSecret: string;
    sessionHookSecretFile: string;
    permissionHookSecretFile: string;
}>> {
    // This service is the only secret owner: every hook server gets both secrets, so no route can
    // run unauthenticated on a loopback port that every local process and OS user can reach.
    const sessionHookSecret = randomBytes(32).toString('base64url');
    const permissionHookSecret = randomBytes(32).toString('base64url');

    const retained = params.lifecycle?.kind === 'session';
    const secretsRoot = retained
        ? resolveHookSessionRoot({
            happyHomeDir: params.happyHomeDir,
            providerId: params.providerId,
            sessionId: params.lifecycle.sessionId,
        })
        : resolveHookSecretsRoot(params.happyHomeDir);
    const providerSegment = sanitizeProviderId(params.providerId);
    const secretDir = retained
        ? join(secretsRoot, 'secrets')
        : join(secretsRoot, `${providerSegment}-${process.pid}-${secretDirSequence++}`);
    await createPrivateDirectoryTree(secretsRoot, secretDir);

    const out = {
        secretDir, retained,
        sessionHookSecretFile: join(secretDir, 'session.secret'),
        permissionHookSecretFile: join(secretDir, 'permission.secret'),
        sessionHookSecret, permissionHookSecret,
    };
    const resolveStableSecret = async (filePath: string, proposed: string): Promise<string> => {
        if (retained) {
            const existing = await readFile(filePath, 'utf8').catch(() => null);
            if (existing?.trim()) return existing.trim();
        }
        await writePrivateFile(filePath, proposed);
        return proposed;
    };
    try {
        out.sessionHookSecret = await resolveStableSecret(out.sessionHookSecretFile, sessionHookSecret);
        out.permissionHookSecret = await resolveStableSecret(out.permissionHookSecretFile, permissionHookSecret);
    } catch (error) {
        if (!retained) await rm(secretDir, { recursive: true, force: true });
        throw error;
    }
    return out;
}

async function readSessionHookEndpointPort(sessionRoot: string): Promise<number | null> {
    try {
        const parsed = JSON.parse(await readFile(join(sessionRoot, 'endpoint.json'), 'utf8')) as Record<string, unknown>;
        const port = parsed.port;
        return parsed.v === 1
            && typeof port === 'number'
            && Number.isInteger(port)
            && port > 0
            && port <= 65_535
            ? port
            : null;
    } catch {
        return null;
    }
}

async function writeSessionHookEndpointPort(sessionRoot: string, port: number): Promise<void> {
    await writeJsonAtomic(join(sessionRoot, 'endpoint.json'), { v: 1, port });
}

function createOnceDisposable(dispose: () => Promise<void>): { dispose(): Promise<void> } {
    let disposed = false;
    return {
        async dispose() {
            if (disposed) return;
            disposed = true;
            await dispose();
        },
    };
}

async function disposeHookPluginDir(pluginDir: string): Promise<void> {
    await rm(pluginDir, { recursive: true, force: true });
}

export async function disposeSessionHookArtifactsForSession(params: Readonly<{
    happyHomeDir: string;
    sessionId: string;
}>): Promise<void> {
    await rm(resolveHookSessionScopeRoot(params.happyHomeDir, params.sessionId), {
        recursive: true,
        force: true,
    });
}

export function createSessionHooksService(
    params: CreateSessionHooksServiceParams,
): HostSessionHooksOwner {
    const activePluginDirs = new Set<string>();
    const disposedPluginDirs = new Set<string>();
    const retainedPluginDirs = new Set<string>();
    const transcriptAdmissions = new Map<string, Promise<void>>();
    const pluginsRoot = resolveHookPluginsRoot(params.happyHomeDir);
    const sessionHooksRoot = resolveHookSessionsRoot(params.happyHomeDir);

    async function observeSessionHook(request: HostSessionHookObservationRequest): Promise<void> {
        await grantSessionHookTranscriptPath({ service: params, request,
            providerSessionId: request.providerSessionId, data: request.payload, admissions: transcriptAdmissions,
            transcript: { eventName: readSessionHookEventName(request.payload), path: readSessionHookTranscriptPath(request.payload) },
        });
    }

    async function disposeRegisteredHookPluginDir(pluginDir: string): Promise<void> {
        const resolvedPluginDir = resolve(pluginDir);
        if (disposedPluginDirs.has(resolvedPluginDir)) return;
        if (
            (!isCanonicalAbsolutePathInsideRoot(pluginsRoot, resolvedPluginDir)
                && !isCanonicalAbsolutePathInsideRoot(sessionHooksRoot, resolvedPluginDir))
            || !activePluginDirs.has(resolvedPluginDir)
        ) {
            throw new Error(`Session hook plugin dir is not owned by this service: ${pluginDir}`);
        }
        if (retainedPluginDirs.has(resolvedPluginDir)) {
            activePluginDirs.delete(resolvedPluginDir);
            disposedPluginDirs.add(resolvedPluginDir);
            return;
        }
        await disposeHookPluginDir(resolvedPluginDir);
        activePluginDirs.delete(resolvedPluginDir);
        disposedPluginDirs.add(resolvedPluginDir);
    }

    return Object.freeze({
        observeSessionHook,
        async startServer(request: HostSessionHookServerStartRequest) {
            assertSessionHooksCapability(params);
            if (request.lifecycle?.kind === 'session' && request.lifecycle.sessionId !== request.sessionId) {
                throw new Error('Session hook lifecycle sessionId must match the hook server sessionId');
            }
            const lifecycle = resolveHookResourceLifecycle(request);
            const secretFiles = await createHookSecretFiles({
                happyHomeDir: params.happyHomeDir,
                providerId: request.providerId,
                lifecycle,
            });
            // 127.0.0.1 has no peer proof: the Agent's hook config names these secret files, so
            // the transcript writer redacts the live secrets while this server runs.
            const unregisterTranscriptSecrets = [secretFiles.sessionHookSecret, secretFiles.permissionHookSecret]
                .map(secret => registerTranscriptSecret(secret));
            const releaseTranscriptSecrets = () => { for (const unregister of unregisterTranscriptSecrets) unregister(); };
            const sessionRoot = lifecycle?.kind === 'session'
                ? resolveHookSessionRoot({
                    happyHomeDir: params.happyHomeDir,
                    providerId: request.providerId,
                    sessionId: lifecycle.sessionId,
                })
                : null;
            const requestedPort = sessionRoot ? await readSessionHookEndpointPort(sessionRoot) : null;
            const serverState: {
                current: Awaited<ReturnType<typeof startSessionHookServer>> | null;
            } = { current: null };
            try {
            const serverOptions = {
                    ...('scope' in request
                        ? {}
                        : { session: { providerId: request.providerId, sessionId: request.sessionId } }),
                    onSessionHook: request.onSessionHook
                        ? async (providerSessionId: string, data: SessionHookPayload) => {
                            // Capture the admission inputs before exposing the payload to the Agent.
                            const observation = {
                                service: params, request: { ...request, providerSessionId, payload: data },
                                providerSessionId, data, admissions: transcriptAdmissions,
                                transcript: { eventName: readSessionHookEventName(data), path: readSessionHookTranscriptPath(data) },
                            };
                            try {
                                // Command observations reach this owner only after the HTTP secret
                                // check (always configured).
                                await grantSessionHookTranscriptPath(observation);
                            } catch {
                                logger.debug('[sessionHookServer] Session hook transcript grant failed');
                            }
                            await request.onSessionHook?.(providerSessionId, data, {
                                admitRetainedTranscriptPath: async expectedPrimaryPath => {
                                    if (!expectedPrimaryPath) return null;
                                    try {
                                        return await grantSessionHookTranscriptPath({ ...observation, expectedPrimaryPath });
                                    } catch (error) {
                                        if (isPluginError(error) && error.code === 'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_GRANT_INVALID') return null;
                                        throw error;
                                    }
                                },
                            });
                        }
                        : undefined,
                    onPermissionHook: request.onPermissionHook
                        ? async (data: PermissionHookPayload, options?: Readonly<{ signal?: AbortSignal }>) => await request.onPermissionHook?.(data, options)
                        : undefined,
                    onStatuslineUpdate: request.onStatuslineUpdate
                        ? async (data: StatuslineHookPayload) => {
                            const providerSessionId = readString(data.session_id);
                            if (providerSessionId) {
                                try {
                                    await observeSessionHook({ ...request, providerSessionId,
                                        payload: { ...data, hook_event_name: 'Statusline' } });
                                } catch {
                                    logger.debug('[sessionHookServer] Statusline transcript grant failed');
                                }
                            }
                            await request.onStatuslineUpdate?.(data);
                        }
                        : undefined,
                    defaultPermissionHookResponse: request.defaultPermissionHookResponse
                        ? (data: PermissionHookPayload) => request.defaultPermissionHookResponse?.(data)
                        : undefined,
                    takeTerminalNotice: request.takeTerminalNotice,
                    sessionHookSecret: secretFiles.sessionHookSecret,
                    permissionHookSecret: secretFiles.permissionHookSecret,
                    permissionRequestTimeoutMs: request.permissionRequestTimeoutMs,
                    permissionRequestTimeoutMsForTool: request.permissionRequestTimeoutMsForTool,
                    publishHostEvent: params.publishHostEvent,
                    ...(requestedPort ? { requestedPort } : {}),
                } as const;
                serverState.current =
                    await startSessionHookServer(serverOptions);
                if (sessionRoot && requestedPort === null) {
                    await writeSessionHookEndpointPort(sessionRoot, serverState.current.port);
                }
            } catch (error) {
                releaseTranscriptSecrets();
                if (serverState.current) {
                    serverState.current.stop();
                    await serverState.current.closed;
                }
                if (secretFiles.secretDir && !secretFiles.retained) {
                    await rm(secretFiles.secretDir, { recursive: true, force: true });
                }
                throw error;
            }
            const server = serverState.current;
            if (!server) {
                releaseTranscriptSecrets();
                throw new Error('Session hook server failed to initialize');
            }
            const cleanup = createOnceDisposable(async () => {
                releaseTranscriptSecrets();
                server.stop();
                await server.closed;
                if (secretFiles.secretDir && !secretFiles.retained) {
                    await rm(secretFiles.secretDir, { recursive: true, force: true });
                }
            });
            params.addDisposable?.(cleanup);
            return {
                ...server,
                sessionHookSecretFile: secretFiles.sessionHookSecretFile,
                permissionHookSecretFile: secretFiles.permissionHookSecretFile,
                dispose: cleanup.dispose,
            };
        },
        async resolveForwarderAssets() {
            assertSessionHooksCapability(params);
            return {
                nodeExecutable: resolveNodeExecutable(),
                sessionForwarderScript: resolveCliRuntimeAssetPath('scripts', 'session_hook_forwarder.cjs'),
                permissionForwarderScript: resolveCliRuntimeAssetPath('scripts', 'permission_hook_forwarder.cjs'),
                statuslineForwarderScript: resolveCliRuntimeAssetPath('scripts', 'statusline_forwarder.cjs'),
            };
        },
        async createPluginDir(request: HostSessionHookPluginDirCreateRequest) {
            assertSessionHooksCapability(params);
            const pluginDir = resolveHookPluginDirPath({
                happyHomeDir: params.happyHomeDir,
                pluginsRoot,
                request,
            });
            const resolvedPluginDir = resolve(pluginDir);
            const retainPluginDir = shouldRetainHookPluginDir(request);
            const replacementSuffix = `${process.pid}-${Date.now()}-${pluginDirSequence++}`;
            const writeRoot = retainPluginDir ? `${pluginDir}.staging-${replacementSuffix}` : pluginDir;
            const backupRoot = `${pluginDir}.backup-${replacementSuffix}`;
            const filesToWrite = request.files.map((file) => ({
                file,
                filePath: resolvePluginFilePath(writeRoot, file.path),
            }));

            try {
                for (const { file, filePath } of filesToWrite) {
                    await createPrivateDirectoryTree(
                        retainPluginDir ? sessionHooksRoot : pluginsRoot,
                        dirname(filePath),
                    );
                    await writePrivateFile(filePath, toFileContents(file));
                }
                if (retainPluginDir) {
                    let movedPrevious = false;
                    try {
                        await rename(pluginDir, backupRoot);
                        movedPrevious = true;
                    } catch (error) {
                        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
                    }
                    try {
                        await rename(writeRoot, pluginDir);
                    } catch (error) {
                        if (movedPrevious) {
                            await rename(backupRoot, pluginDir).catch(() => {});
                        }
                        throw error;
                    }
                    if (movedPrevious) {
                        await rm(backupRoot, { recursive: true, force: true });
                    }
                }
            } catch (error) {
                if (retainPluginDir) {
                    await rm(writeRoot, { recursive: true, force: true });
                    await rm(backupRoot, { recursive: true, force: true });
                } else {
                    await disposeHookPluginDir(resolvedPluginDir);
                }
                throw error;
            }

            disposedPluginDirs.delete(resolvedPluginDir);
            if (retainPluginDir) {
                retainedPluginDirs.add(resolvedPluginDir);
            } else {
                retainedPluginDirs.delete(resolvedPluginDir);
            }
            activePluginDirs.add(resolvedPluginDir);
            params.addDisposable?.(createOnceDisposable(async () => await disposeRegisteredHookPluginDir(resolvedPluginDir)));

            return pluginDir;
        },
        async disposePluginDir(pluginDir: string) {
            assertSessionHooksCapability(params);
            await disposeRegisteredHookPluginDir(pluginDir);
        },
        async publishProviderTranscript(request: HostSessionProviderTranscriptPublishRequest) {
            assertSessionHooksCapability(params);
            const { publishHostEvent } = params;
            if (!publishHostEvent) return;
            const payload = SessionProviderTranscriptEventPayloadV1Schema.parse(request);
            await publishHostEvent(SESSION_PROVIDER_TRANSCRIPT_EVENT_ID_V1, payload);
        },
    });
}
