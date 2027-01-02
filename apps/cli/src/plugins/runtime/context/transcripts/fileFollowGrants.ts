import { randomUUID } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod/mini';

import { canonicalAbsolutePathsEqual, isCanonicalAbsolutePathInsideRoot } from '@/utils/path/expandHomeDirPath';
import type { FilesystemEffectChannel } from '@/rpc/handlers/fileSystem/filesystemEffectChannel';
import type { FilesystemEffectConfiguration } from '@/rpc/handlers/fileSystem/filesystemEffectOperation';
import type { AgentTranscriptFileFollowHandle, AgentTranscriptFileFollowService } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentTranscriptFileFollowInput } from '@happier-dev/plugin-sdk/agents/runtime';
import type { PluginExecutionScopeV1 } from '@happier-dev/protocol';

import { createJsonlFollowController } from '@/api/session/fileBackedTranscripts/jsonl';
import type { JsonlFollowerMetricEvent, JsonlFollowerSource } from '@/api/session/fileBackedTranscripts/jsonl';
import { logger } from '@/ui/logger';

import { PluginContextServiceError } from '../errors';
import { normalizePluginFileFollowPolicy } from './fileFollowPolicy';

export type TranscriptFileFollowPathGrantReason =
    | 'providerTranscriptSource'
    | 'externalSessionTranscript'
    | 'testFixture';

export type TranscriptFileFollowPathGrantEvidence =
    | Readonly<{ kind: 'sessionStartTranscriptPath'; providerSessionId?: string }>
    | Readonly<{ kind: 'authenticatedStatuslineTranscriptPath'; providerSessionId?: string }>
    | Readonly<{ kind: 'retainedSessionHookTranscriptPath'; providerSessionId: string; expectedPrimaryPath: string }>
    | Readonly<{ kind: 'acpProviderSessionJournal'; providerSessionId: string }>
    | Readonly<{ kind: 'hostMaterializedTranscriptPath'; sourceId?: string }>
    | Readonly<{ kind: 'testOnly' }>;

export type TranscriptFileFollowPathGrantScope = Readonly<{
    pluginId: string;
    runtimeId: string;
    scope?: PluginExecutionScopeV1 | null;
}>;

export type TranscriptFileFollowPathGrantInput = TranscriptFileFollowPathGrantScope & Readonly<{
    path: string;
    reason: TranscriptFileFollowPathGrantReason;
    evidence: TranscriptFileFollowPathGrantEvidence;
    expiresAtMs?: number;
}>;

export type TranscriptFileFollowPathGrantAuthorizeRequest = TranscriptFileFollowPathGrantScope & Readonly<{
    path: string;
}>;

export type TranscriptFileFollowPathGrantResolution = Readonly<{
    path: string;
    expiresAtMs?: number;
}>;

export type TranscriptFileFollowPathGrantHandle = Readonly<{
    id: string;
    revoke(): Promise<void>;
}>;

export type TranscriptFileFollowPathGrantRegistry = Readonly<{
    grant(input: TranscriptFileFollowPathGrantInput): Promise<TranscriptFileFollowPathGrantHandle>;
    grantOwnedPrompt(scope: TranscriptFileFollowPathGrantScope, member: MemberTranscriptFilesystem,
        input: OwnedPromptFollowInput): Promise<AgentTranscriptFileFollowHandle>;
    grantOwnedFileFollow(scope: TranscriptFileFollowPathGrantScope, member: MemberTranscriptFilesystemWithNativeHome,
        input: AgentTranscriptFileFollowInput): Promise<AgentTranscriptFileFollowHandle>;
    readOwnedFile(scope: TranscriptFileFollowPathGrantScope, member: MemberTranscriptFilesystemWithNativeHome,
        input: OwnedFileReadInput): Promise<void>;
    resolveFollowPath(
        request: TranscriptFileFollowPathGrantAuthorizeRequest,
    ): Promise<TranscriptFileFollowPathGrantResolution | null>;
    canFollowPath(request: TranscriptFileFollowPathGrantAuthorizeRequest): Promise<boolean>;
    revokeScope(scope: TranscriptFileFollowPathGrantScope): Promise<void>;
}>;

type ScopedGrant = Readonly<{
    id: string;
    pluginId: string;
    runtimeId: string;
    scopeKey: string | null;
}>;

type StoredTranscriptFileFollowPathGrant = ScopedGrant & Readonly<{
    realPath: string;
    pendingPath: string | null;
    reason: TranscriptFileFollowPathGrantReason;
    evidence: TranscriptFileFollowPathGrantEvidence;
    expiresAtMs: number | null;
}>;

type OwnedPromptFollowInput = Parameters<NonNullable<AgentTranscriptFileFollowService['followOwnedPrompt']>>[0];
export type MemberTranscriptFilesystem = Readonly<{
    home: string;
    open(configuration: FilesystemEffectConfiguration, signal: AbortSignal): Promise<FilesystemEffectChannel>;
}>;
export type MemberTranscriptFilesystemWithNativeHome = MemberTranscriptFilesystem & Readonly<{ nativeHome: string }>;

type OwnedFileReadInput = Readonly<{
    path: string;
    signal: AbortSignal;
    onLine(line: string): boolean | void;
}>;

const memberTranscriptSnapshotSchema = z.strictObject({
    path: z.string(),
    fileIdentity: z.nullable(z.string()),
    sizeBytes: z.number().check(z.int(), z.nonnegative()),
    contentBase64: z.string(),
});

function reportMemberJournalCleanupFailure(stage: string, error: unknown): void {
    const errorCode = error && typeof error === 'object' && typeof Reflect.get(error, 'code') === 'string'
        ? Reflect.get(error, 'code') as string : undefined;
    logger.warn('[MemberJournal] cleanup failed', {
        stage,
        errorClass: error instanceof Error ? error.name : typeof error,
        ...(errorCode ? { errorCode } : {}),
    });
}

function matchesTranscriptCompanionPath(
    grant: StoredTranscriptFileFollowPathGrant,
    realPath: string,
): boolean {
    if (grant.reason !== 'providerTranscriptSource'
        || (grant.evidence.kind !== 'sessionStartTranscriptPath'
            && grant.evidence.kind !== 'authenticatedStatuslineTranscriptPath')) return false;
    const providerSessionId = grant.evidence.providerSessionId;
    return Boolean(providerSessionId && basename(grant.realPath) === `${providerSessionId}.jsonl`
        && isTranscriptFileFollowPathInsideRoot(realPath, join(dirname(grant.realPath), providerSessionId)));
}

export function createTranscriptFileFollowPathGrantRegistry(): TranscriptFileFollowPathGrantRegistry {
    const grantsById = new Map<string, StoredTranscriptFileFollowPathGrant | (ScopedGrant & Readonly<{ close(): Promise<void> }>)>();

    async function revoke(id: string): Promise<void> {
        grantsById.delete(id);
    }

    async function resolveFollowPath(
        request: TranscriptFileFollowPathGrantAuthorizeRequest,
    ): Promise<TranscriptFileFollowPathGrantResolution | null> {
        const scope = normalizeTranscriptFileFollowGrantScope(request);
        const normalizedPath = normalizeTranscriptFileFollowAbsolutePath(request.path);
        if (!normalizedPath) {
            return null;
        }
        const realPath = await resolveTranscriptFileFollowRealPath(normalizedPath);
        const pendingPath = realPath ? null : await resolvePendingTranscriptPath(normalizedPath);
        const admittedPath = realPath ?? pendingPath;
        if (!admittedPath) return null;
        const now = Date.now();
        for (const grant of grantsById.values()) {
            if ('close' in grant) continue;
            if (grant.expiresAtMs !== null && grant.expiresAtMs <= now) {
                grantsById.delete(grant.id);
                continue;
            }
            if (grant.pluginId !== scope.pluginId
                || grant.runtimeId !== scope.runtimeId
                || grant.scopeKey !== scope.scopeKey) continue;

            const matchesTranscript = grant.realPath === realPath
                || (grant.pendingPath === normalizedPath && grant.realPath === pendingPath);
            const matchesCompanion = request.scope?.kind === 'session' && realPath !== null
                && matchesTranscriptCompanionPath(grant, realPath);
            if (matchesTranscript || matchesCompanion) {
                return Object.freeze({
                    path: admittedPath,
                    ...(grant.expiresAtMs !== null ? { expiresAtMs: grant.expiresAtMs } : {}),
                });
            }
        }
        return null;
    }

    async function openOwnedFile(
        scopeInput: TranscriptFileFollowPathGrantScope,
        member: MemberTranscriptFilesystemWithNativeHome,
        path: string,
        signal: AbortSignal,
    ) {
        const scope = normalizeTranscriptFileFollowGrantScope(scopeInput);
        const nativeHome = normalizeTranscriptFileFollowAbsolutePath(member.nativeHome);
        const normalizedPath = normalizeTranscriptFileFollowAbsolutePath(path);
        if (!scopeInput.scope || !nativeHome || !normalizedPath
            || !isTranscriptFileFollowPathInsideRoot(normalizedPath, nativeHome)
            || !isTranscriptFileFollowPathInsideRoot(nativeHome, member.home)) {
            throw new PluginContextServiceError(
                'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_GRANT_INVALID',
                'Native member file access requires an admitted scope and a path inside its exact native home',
            );
        }
        signal.throwIfAborted();
        const channel = await member.open({
            workingDirectory: nativeHome,
            accessPolicy: { kind: 'restrictedRoots', roots: [nativeHome] },
            memberTranscript: { home: nativeHome, path: normalizedPath },
        }, signal);
        const id = `transcript-file-follow-grant:${randomUUID()}`;
        let closed = false;
        const close = async () => {
            if (closed) return;
            closed = true;
            grantsById.delete(id);
            await channel.dispose();
        };
        grantsById.set(id, { id, ...scope, close });
        try {
            const baseline = memberTranscriptSnapshotSchema.parse(await channel.request({ kind: 'transcript.baseline' }));
            signal.throwIfAborted();
            return {
                id,
                scope,
                baseline,
                read: async (offset: number, fileIdentity: string | null) =>
                    memberTranscriptSnapshotSchema.parse(await channel.request({
                        kind: 'transcript.read', offset, fileIdentity,
                    })),
                close,
            };
        } catch (error) {
            try {
                await close();
            } catch (cleanupError) {
                reportMemberJournalCleanupFailure('open', cleanupError);
            }
            throw error;
        }
    }

    return Object.freeze({
        async grantOwnedFileFollow(scopeInput, member, input): Promise<AgentTranscriptFileFollowHandle> {
            if (input.startAt !== 'beginning' && input.startAt !== 'end') {
                throw new PluginContextServiceError(
                    'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_START_INVALID',
                    'ctx.transcripts.fileFollow.follow startAt must be beginning or end',
                );
            }
            const owned = await openOwnedFile(scopeInput, member, input.path, input.signal ?? new AbortController().signal);
            let sourcePath = owned.baseline.path;
            let sequence = 0;
            let closed = false;
            let allowFinalDrainDelivery = false;
            let closePromise: Promise<void> | null = null;
            const source: JsonlFollowerSource = {
                async baseline() {
                    sourcePath = owned.baseline.path;
                    return owned.baseline;
                },
                read: owned.read,
            };
            const controller = createJsonlFollowController({
                filePath: sourcePath,
                source,
                startAtEnd: input.startAt === 'end',
                policy: normalizePluginFileFollowPolicy(input.policy, undefined),
                onLine: async (line) => {
                    if (closed && !allowFinalDrainDelivery) return;
                    await input.onLine({ line, sourcePath, sequence: ++sequence });
                },
                onError: (error) => {
                    Promise.resolve(input.onError?.(error)).catch(() => undefined);
                },
                metrics: {
                    onEvent(event: JsonlFollowerMetricEvent) {
                        if (event.type === 'file_reset') {
                            Promise.resolve(input.onReset?.({ reason: event.reason })).catch(() => undefined);
                        }
                    },
                },
            });
            const close = async (options?: Parameters<AgentTranscriptFileFollowHandle['close']>[0]) => {
                if (closed) return await (closePromise ?? Promise.resolve());
                closed = true;
                input.signal?.removeEventListener('abort', abortListener);
                closePromise = (async () => {
                    let operationError: unknown;
                    allowFinalDrainDelivery = options?.finalDrain === true;
                    try {
                        await controller.dispose({ finalDrain: allowFinalDrainDelivery });
                    } catch (error) {
                        operationError = error;
                    } finally {
                        allowFinalDrainDelivery = false;
                    }
                    try {
                        await owned.close();
                    } catch (cleanupError) {
                        if (operationError !== undefined) {
                            reportMemberJournalCleanupFailure('close', cleanupError);
                        } else {
                            throw cleanupError;
                        }
                    }
                    if (operationError !== undefined) throw operationError;
                })();
                await closePromise;
            };
            const abortListener = () => { void close().catch(() => undefined); };
            grantsById.set(owned.id, { id: owned.id, ...owned.scope, close: () => close() });
            input.signal?.addEventListener('abort', abortListener, { once: true });
            try {
                await controller.attach();
                return Object.freeze({ id: owned.id, drainNow: () => controller.drainNow(), close });
            } catch (error) {
                try {
                    await close();
                } catch (cleanupError) {
                    reportMemberJournalCleanupFailure('start', cleanupError);
                }
                throw error;
            }
        },
        async readOwnedFile(scopeInput, member, input): Promise<void> {
            const owned = await openOwnedFile(scopeInput, member, input.path, input.signal);
            let operationError: unknown;
            try {
                await (async () => {
                    const targetEnd = owned.baseline.sizeBytes;
                    const identity = owned.baseline.fileIdentity;
                    if (!identity) return;
                    let offset = 0;
                    const decoder = new StringDecoder('utf8');
                    let trailing = '';
                    while (offset < targetEnd) {
                        input.signal.throwIfAborted();
                        const page = await owned.read(offset, identity);
                        if (page.fileIdentity !== identity || page.sizeBytes < targetEnd) {
                            throw new Error('Member journal changed during snapshot read');
                        }
                        const bytes = Buffer.from(page.contentBase64, 'base64').subarray(0, targetEnd - offset);
                        if (bytes.length === 0) throw new Error('Member journal snapshot read made no progress');
                        offset += bytes.length;
                        const lines = (trailing + decoder.write(bytes)).split('\n');
                        trailing = lines.pop() ?? '';
                        for (const line of lines) {
                            if (input.onLine(line) === false) return;
                        }
                    }
                    const finalLine = trailing + decoder.end();
                    if (finalLine) input.onLine(finalLine);
                })();
            } catch (error) {
                operationError = error;
            }
            try {
                await owned.close();
            } catch (cleanupError) {
                if (operationError !== undefined) {
                    reportMemberJournalCleanupFailure('snapshot', cleanupError);
                } else {
                    reportMemberJournalCleanupFailure('snapshot_success', cleanupError);
                }
            }
            if (operationError !== undefined) throw operationError;
        },
        async grantOwnedPrompt(scopeInput, member, input): Promise<AgentTranscriptFileFollowHandle> {
            const scope = normalizeTranscriptFileFollowGrantScope(scopeInput);
            if (scopeInput.scope?.kind !== 'session' || !normalizeTranscriptFileFollowAbsolutePath(input.path)) {
                throw new PluginContextServiceError(
                    'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_GRANT_INVALID',
                    'Native transcript proof requires an absolute path and a Session scope',
                );
            }
            input.signal.throwIfAborted();
            const channel = await member.open({
                workingDirectory: member.home,
                accessPolicy: { kind: 'restrictedRoots', roots: [member.home] },
                memberTranscript: { home: member.home, path: input.path.trim() },
            }, input.signal);
            const id = `transcript-file-follow-grant:${randomUUID()}`;
            const close = async () => {
                grantsById.delete(id);
                await channel.dispose();
            };
            grantsById.set(id, { id, ...scope, close });
            try {
                const baseline = memberTranscriptSnapshotSchema.parse(await channel.request({ kind: 'transcript.baseline' }));
                input.signal.throwIfAborted();
                let drain: Promise<void> | undefined;
                return { id, close, drainNow() {
                    return drain ??= (async () => {
                        let offset = baseline.sizeBytes;
                        let fileIdentity = baseline.fileIdentity;
                        let discardPartialRow = offset > 0 && Buffer.from(baseline.contentBase64, 'base64')[0] !== 10;
                        const decoder = new StringDecoder('utf8');
                        let trailing = '';
                        let sequence = 0;
                        let end: number | undefined;
                        while (grantsById.has(id)) {
                            const page = memberTranscriptSnapshotSchema.parse(await channel.request({
                                kind: 'transcript.read', offset, fileIdentity,
                            }));
                            if (!grantsById.has(id)) return;
                            if (fileIdentity && page.fileIdentity !== fileIdentity) {
                                await input.onReset?.({ reason: page.fileIdentity ? 'replaced' : 'missing' });
                                return;
                            }
                            if (page.sizeBytes < offset) {
                                await input.onReset?.({ reason: 'truncated' });
                                return;
                            }
                            fileIdentity = page.fileIdentity;
                            end ??= page.sizeBytes;
                            const bytes = Buffer.from(page.contentBase64, 'base64').subarray(0, end - offset);
                            if (bytes.length === 0) return;
                            offset += bytes.length;
                            const lines = (trailing + decoder.write(bytes)).split('\n');
                            trailing = lines.pop() ?? '';
                            for (const line of lines) {
                                if (!grantsById.has(id)) return;
                                if (discardPartialRow) {
                                    discardPartialRow = false;
                                    continue;
                                }
                                await input.onLine({ line, sourcePath: baseline.path, sequence: ++sequence });
                            }
                            if (offset === end) return;
                        }
                    })();
                } };
            } catch (error) {
                await close().catch(() => undefined);
                throw error;
            }
        },
        async grant(input): Promise<TranscriptFileFollowPathGrantHandle> {
            const scope = normalizeTranscriptFileFollowGrantScope(input);
            const normalizedPath = normalizeTranscriptFileFollowAbsolutePath(input.path);
            if (!normalizedPath) {
                throw new PluginContextServiceError(
                    'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_GRANT_INVALID',
                    'Transcript file-follow grants require an absolute transcript path',
                );
            }
            let realPath = await resolveTranscriptFileFollowRealPath(normalizedPath);
            let pendingPath: string | null = null;
            if (!realPath && (input.evidence.kind === 'sessionStartTranscriptPath'
                || input.evidence.kind === 'authenticatedStatuslineTranscriptPath'
                || input.evidence.kind === 'acpProviderSessionJournal')) {
                pendingPath = normalizedPath;
                realPath = await resolvePendingTranscriptPath(normalizedPath);
            }
            if (!realPath) {
                throw new PluginContextServiceError(
                    'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_GRANT_INVALID',
                    'Transcript file-follow grant path could not be resolved',
                );
            }
            if (input.evidence.kind === 'retainedSessionHookTranscriptPath'
                && !canonicalAbsolutePathsEqual(realPath, input.evidence.expectedPrimaryPath)) {
                throw new PluginContextServiceError(
                    'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_GRANT_INVALID',
                    'Retained hook path does not match the primary transcript',
                );
            }
            const expiresAtMs = normalizeGrantExpiresAtMs(input.expiresAtMs);
            const id = `transcript-file-follow-grant:${randomUUID()}`;
            grantsById.set(id, Object.freeze({
                id,
                ...scope,
                realPath,
                pendingPath,
                reason: input.reason,
                evidence: input.evidence,
                expiresAtMs,
            }));
            return Object.freeze({
                id,
                revoke: () => revoke(id),
            });
        },
        resolveFollowPath,
        async canFollowPath(request): Promise<boolean> {
            return await resolveFollowPath(request) !== null;
        },
        async revokeScope(scopeInput): Promise<void> {
            const scope = normalizeTranscriptFileFollowGrantScope(scopeInput);
            const hasExecutionScopeFilter = scopeInput.scope !== undefined && scopeInput.scope !== null;
            for (const grant of grantsById.values()) {
                if (
                    grant.pluginId === scope.pluginId
                    && grant.runtimeId === scope.runtimeId
                    && (!hasExecutionScopeFilter || grant.scopeKey === scope.scopeKey)
                ) {
                    if ('close' in grant) await grant.close();
                    else grantsById.delete(grant.id);
                }
            }
        },
    });
}

async function resolvePendingTranscriptPath(path: string): Promise<string | null> {
    try {
        await lstat(path);
        return null;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
    }
    const missingSegments = [basename(path)];
    let ancestor = dirname(path);
    while (true) {
        const realAncestor = await resolveTranscriptFileFollowRealPath(ancestor);
        if (realAncestor) return join(realAncestor, ...missingSegments);
        try {
            await lstat(ancestor);
            return null;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
        }
        const parent = dirname(ancestor);
        if (parent === ancestor) return null;
        missingSegments.unshift(basename(ancestor));
        ancestor = parent;
    }
}

export function normalizeTranscriptFileFollowAbsolutePath(path: string): string | null {
    const trimmed = path.trim();
    if (!trimmed || /[\0\r\n]/.test(trimmed) || !isAbsolute(trimmed)) {
        return null;
    }
    return resolve(trimmed);
}

export function isTranscriptFileFollowPathInsideRoot(path: string, root: string): boolean {
    return isCanonicalAbsolutePathInsideRoot(root, path);
}

export async function resolveTranscriptFileFollowRealPath(path: string): Promise<string | null> {
    try {
        return await realpath(path);
    } catch {
        return null;
    }
}

function normalizeTranscriptFileFollowGrantScope(
    input: TranscriptFileFollowPathGrantScope,
): Readonly<{ pluginId: string; runtimeId: string; scopeKey: string | null }> {
    const pluginId = input.pluginId.trim();
    const runtimeId = input.runtimeId.trim();
    const scopeKey = normalizeExecutionScopeKey(input.scope);
    if (!pluginId || !runtimeId) {
        throw new PluginContextServiceError(
            'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_GRANT_INVALID',
            'Transcript file-follow grants require plugin and runtime scope',
        );
    }
    return Object.freeze({ pluginId, runtimeId, scopeKey });
}

function normalizeExecutionScopeKey(scope: PluginExecutionScopeV1 | null | undefined): string | null {
    if (!scope) return null;
    return scope.kind === 'session'
        ? `session:${scope.sessionId}`
        : `execution_run:${scope.executionRunId}`;
}

function normalizeGrantExpiresAtMs(value: number | undefined): number | null {
    if (value === undefined) {
        return null;
    }
    if (!Number.isFinite(value) || value <= 0) {
        throw new PluginContextServiceError(
            'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_GRANT_INVALID',
            'Transcript file-follow grant expiry must be a positive timestamp',
        );
    }
    return Math.trunc(value);
}
