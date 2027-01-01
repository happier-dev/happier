import { SessionExplicitStopV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import * as z from 'zod/mini';
import { UsageTimingBoundsV1Schema } from '@happier-dev/protocol/usage/usageWorkEvidence';
import { ApprovalProfileIdV1Schema } from '@happier-dev/protocol/actions/approvalProfiles';
import { readFile, readdir, unlink } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { configuration } from '@/configuration';
import { isTerminalSessionTurnMutationAction } from '@/api/session/sessionTurnStatusSnapshot';
import { SessionRoleEditSchema, type SessionRoleEdit } from '@happier-dev/protocol/prompts/roles/sessionRoleEditV1';
import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';
import { getSessionStateFieldDescriptor } from '@happier-dev/agents/session/state/fieldRegistry';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { hasSessionStateFieldMetadataBinding } from '@happier-dev/agents/session/state/metadataWriters';
import { SessionRoleIdV1Schema, StoredSessionRoleConfigurationV1Schema } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { SessionMessageRoleSchema } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { SessionRunnerRuntimeStateV1Schema } from '@happier-dev/protocol/sessions/control/sessionRunnerRuntimeV1';
import { SessionStateAcpConfigOptionValueSchema } from '@happier-dev/protocol/sessions/state/valueSchemas/acpConfigOption';
import { AcpSessionModeOverrideV1Schema as SessionStateAcpSessionModeValueSchema } from '@happier-dev/protocol/sessions/metadata/overrides';
import { SessionStateFieldDeliveryClassSchema, SessionStateFieldIdSchema } from '@happier-dev/protocol/sessions/state/fieldRegistrySchema';
import { SessionStateModelValueSchema } from '@happier-dev/protocol/sessions/state/valueSchemas/model';
import { SessionStatePermissionModeValueSchema } from '@happier-dev/protocol/sessions/state/valueSchemas/permissionMode';
import { SessionStateProviderSessionIdValueSchema } from '@happier-dev/protocol/sessions/state/valueSchemas/providerSessionId';
import { RuntimeDescriptorV1Schema as SessionStateRuntimeDescriptorValueSchema } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import { SessionStateTitleValueSchema } from '@happier-dev/protocol/sessions/state/valueSchemas/title';
import { SessionStateUsageLimitRecoveryValueSchema } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { SessionTurnProgressV1Schema } from '@happier-dev/protocol/sessions/state/valueSchemas/turnProgress';
import { AdmittedSessionGoalEditV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { SessionWorkStateV1Schema as SessionStateWorkStateValueSchema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { SessionStoredMessageContentSchema, StrictSessionStoredMessageContentEnvelopeSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { SessionTranscriptObservationProvenanceV1Schema, SessionTranscriptSurfaceItemReferenceInputV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { ExactSessionTurnEndMutationV1Schema, isExactSessionTurnEndMutationV1, SessionTurnMutationV1Schema } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import type { SessionTurnMutationV1 } from '@happier-dev/protocol';
import { SessionRuntimeActivitySnapshotSchema } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import { AdmittedSessionContextIntentV1Schema, SessionPromptStackV1Schema, migrateRetainedSessionWorkContextV1 } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import { StoredSessionVoicePreferenceV1Schema } from '@happier-dev/protocol/sessions/instructions/sessionVoicePreferenceV1Schema';

import type {
    QueuedSessionClientDurableMutation,
    PersistedTranscriptMessageAppendMutationV1,
    PersistedVoiceAgentTranscriptTurnMutationV1,
    RegisteredSessionStateFieldMutationV1,
    SessionClientDurableMutationAttemptV1,
    SessionClientDurableMutationAttemptReason,
    SessionClientDurableMutationDependency,
    SessionClientDurableMutationPause,
    SessionEndMutationV1,
} from './sessionClientDurableMutationTypes';
import {
    resolveDaemonObservedExitMutationId,
    resolveLegacyDaemonObservedExitMutationId,
    resolveRuntimeActivitySnapshotMutationId,
    resolveTranscriptMessageAppendMutationId,
    resolveVoiceAgentTranscriptTurnMutationId,
} from './sessionClientDurableMutationTypes';
import {
    isAuthoritativeSessionClientDurableMutation,
    isAuthoritativeSessionClientDurableMutationKind,
} from './sessionClientDurableMutationDurabilityPolicy';

type SessionClientDurableMutationOutboxFileV1 = Readonly<{
    v: 1;
    mutations: readonly QueuedSessionClientDurableMutation[];
}>;

export type SessionClientDurableMutationJournalCustody = 'runtime' | 'daemon';

export type SessionClientDurableMutationJournalPaths = Readonly<{
    queuePath: string;
    deadLetterPath: string;
}>;

type PersistedRecoveredHistory = Readonly<{
    rows: readonly QueuedSessionClientDurableMutation[];
    positions: ReadonlyMap<string, number>;
}>;

export type SessionClientDurableMutationPersistenceContext = Readonly<{
    env?: NodeJS.ProcessEnv;
    custody: SessionClientDurableMutationJournalCustody;
    sessionId: string;
    paths: SessionClientDurableMutationJournalPaths;
    recoveredHistory: { persisted?: PersistedRecoveredHistory };
    parseQueuedMutation(value: unknown, expectedSessionId: string, stored?: boolean): ParseQueuedResult;
}>;

export type SessionClientDurableMutationDeadLetterEntry = Readonly<{
    v: 1;
    kind: QueuedSessionClientDurableMutation['kind'] | 'outbox_file' | 'unknown';
    sessionId: string;
    mutationId?: string;
    reason: string;
    attempts?: number;
    createdAt?: number;
    firstFailedAt?: number;
    lastAttempt?: SessionClientDurableMutationAttemptV1;
    deadLetteredAt: number;
    diagnostic?: Record<string, unknown>;
    payloadSummary?: Record<string, unknown>;
    queuedMutation?: QueuedSessionClientDurableMutation;
    recoveryAttemptedAt?: number;
}>;

type SessionClientDurableMutationDeadLetterIdentitySource = Readonly<{
    kind: SessionClientDurableMutationDeadLetterEntry['kind'];
    sessionId: string;
    mutationId?: string;
}>;

type SessionClientDurableMutationDeadLetterFileV1 = Readonly<{
    v: 1;
    entries: readonly SessionClientDurableMutationDeadLetterEntry[];
}>;

function createLazySchema<T>(build: () => T): () => T {
    let cached: T | undefined;
    return () => (cached ??= build());
}

const getStoredSessionTurnMutationV1Schema = createLazySchema(() => createStoredReadSchema(SessionTurnMutationV1Schema));
const getStoredUsageTimingBoundsV1Schema = createLazySchema(() => createStoredReadSchema(UsageTimingBoundsV1Schema));
const getStoredSessionTranscriptObservationProvenanceV1Schema = createLazySchema(() => createStoredReadSchema(SessionTranscriptObservationProvenanceV1Schema));
const getStoredSessionTranscriptSurfaceItemReferenceInputV1Schema = createLazySchema(() => createStoredReadSchema(SessionTranscriptSurfaceItemReferenceInputV1Schema));
const getStoredSessionPromptStackV1Schema = createLazySchema(() => createStoredReadSchema(SessionPromptStackV1Schema));
const getStoredAdmittedSessionContextIntentV1Schema = createLazySchema(() => createStoredReadSchema(AdmittedSessionContextIntentV1Schema));
const getStoredSessionStateRuntimeDescriptorValueSchema = createLazySchema(() => createStoredReadSchema(SessionStateRuntimeDescriptorValueSchema));
const getStoredSessionStateModelValueSchema = createLazySchema(() => createStoredReadSchema(SessionStateModelValueSchema));
const getStoredSessionStatePermissionModeValueSchema = createLazySchema(() => createStoredReadSchema(SessionStatePermissionModeValueSchema));
const getStoredSessionStateAcpSessionModeValueSchema = createLazySchema(() => createStoredReadSchema(SessionStateAcpSessionModeValueSchema));
const getStoredSessionStateAcpConfigOptionValueSchema = createLazySchema(() => createStoredReadSchema(SessionStateAcpConfigOptionValueSchema));
const getStoredSessionStateWorkStateValueSchema = createLazySchema(() => createStoredReadSchema(SessionStateWorkStateValueSchema));
const getStoredSessionRuntimeActivitySnapshotSchema = createLazySchema(() => createStoredReadSchema(SessionRuntimeActivitySnapshotSchema));
const getStoredSessionStateUsageLimitRecoveryValueSchema = createLazySchema(() => createStoredReadSchema(SessionStateUsageLimitRecoveryValueSchema));
const getStoredSessionRunnerRuntimeStateV1Schema = createLazySchema(() => createStoredReadSchema(SessionRunnerRuntimeStateV1Schema));
const getStoredExactSessionTurnEndMutationV1Schema = createLazySchema(() => createStoredReadSchema(ExactSessionTurnEndMutationV1Schema));
const getNullableApprovalProfileIdV1Schema = createLazySchema(() => z.nullable(ApprovalProfileIdV1Schema));
const getNullableStoredSessionVoicePreferenceV1Schema = createLazySchema(() => z.nullable(StoredSessionVoicePreferenceV1Schema));
const getAgentStateRequestSettlementPayloadSchema = createLazySchema(() => z.strictObject({
    v: z.literal(1),
    source: z.literal('agent_state_request_settlement'),
    sessionId: z.string(),
    mutationId: z.string().check(z.minLength(1)),
    content: z.union([
        z.strictObject({ t: z.literal('device_local_v1'), c: z.string().check(z.minLength(1)) }),
        z.strictObject({ t: z.literal('encrypted'), c: z.string().check(z.minLength(1)) }),
        z.strictObject({ t: z.literal('installation_encrypted_v1'), c: z.string().check(z.minLength(1)) }),
    ]),
}));

const DEFAULT_DEAD_LETTER_MAX_ENTRIES = 1_000;
const MAX_DEAD_LETTER_MAX_ENTRIES = 10_000;
const DEFAULT_REFERENCED_PREREQUISITE_MAX_ENTRIES = 10_000;
const MAX_REFERENCED_PREREQUISITE_MAX_ENTRIES = 50_000;

export function resolveSessionClientDurableMutationDeadLetterIdentity(
    entry: SessionClientDurableMutationDeadLetterIdentitySource,
): string | null {
    if (typeof entry.mutationId !== 'string' || entry.mutationId.length === 0) return null;
    return JSON.stringify([entry.sessionId, entry.kind, entry.mutationId]);
}

export function isRecoverableSessionClientDurableMutationDeadLetter(
    entry: SessionClientDurableMutationDeadLetterEntry,
): boolean {
    return entry.reason === 'retry_exhausted'
        && isAuthoritativeSessionClientDurableMutationKind(entry.kind)
        && typeof entry.recoveryAttemptedAt !== 'number';
}

function encodeSessionIdForDurableMutationJournalFileName(sessionId: string): string {
    if (sessionId.length === 0) {
        throw new Error('Session id cannot be empty in a durable mutation journal filename');
    }
    try {
        let encoded = '';
        for (const character of sessionId) {
            encoded += /[A-Z.!'()*]/u.test(character)
                ? `%${character.charCodeAt(0).toString(16).toUpperCase()}`
                : encodeURIComponent(character);
        }
        return encoded;
    } catch {
        throw new Error('Session id cannot be encoded losslessly in a durable mutation journal filename');
    }
}

function decodeCanonicalSessionIdFromDurableMutationJournalFileName(encodedSessionId: string): string | null {
    if (encodedSessionId.length === 0) return null;
    try {
        const sessionId = decodeURIComponent(encodedSessionId);
        return encodeSessionIdForDurableMutationJournalFileName(sessionId) === encodedSessionId
            ? sessionId
            : null;
    } catch {
        return null;
    }
}

export function resolveSessionClientDurableMutationOutboxPath(sessionId: string): string {
    return resolveSessionClientDurableMutationJournalPaths({
        activeServerDir: configuration.activeServerDir,
        sessionId,
        custody: 'runtime',
    }).queuePath;
}

export function resolveSessionClientDurableMutationDeadLetterPath(sessionId: string): string {
    return resolveSessionClientDurableMutationJournalPaths({
        activeServerDir: configuration.activeServerDir,
        sessionId,
        custody: 'runtime',
    }).deadLetterPath;
}

export function resolveSessionClientDurableMutationJournalPaths(params: Readonly<{
    activeServerDir: string;
    sessionId: string;
    custody: SessionClientDurableMutationJournalCustody;
}>): SessionClientDurableMutationJournalPaths {
    const encodedSessionId = encodeSessionIdForDurableMutationJournalFileName(params.sessionId);
    const baseName = params.custody === 'daemon'
        ? `session-${encodedSessionId}.daemon`
        : `session-${encodedSessionId}`;
    return {
        queuePath: join(params.activeServerDir, 'session-mutations', `${baseName}.json`),
        deadLetterPath: join(params.activeServerDir, 'session-mutations', `${baseName}.dead-letter.json`),
    };
}

export async function discoverDaemonSessionClientDurableMutationJournalSessionIds(
    activeServerDir: string,
): Promise<string[]> {
    const journalDir = join(activeServerDir, 'session-mutations');
    let entries: Dirent<string>[];
    try {
        entries = await readdir(journalDir, { withFileTypes: true });
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
        throw error;
    }

    const prefix = 'session-';
    const suffixes = ['.daemon.dead-letter.json', '.daemon.json'] as const;
    const sessionIds = new Set<string>();
    for (const entry of entries) {
        if (!entry.isFile() || !entry.name.startsWith(prefix)) continue;
        const suffix = suffixes.find((candidate) => entry.name.endsWith(candidate));
        if (!suffix) continue;
        const encodedSessionId = entry.name.slice(prefix.length, -suffix.length);
        const sessionId = decodeCanonicalSessionIdFromDurableMutationJournalFileName(encodedSessionId);
        if (sessionId !== null) sessionIds.add(sessionId);
    }
    return [...sessionIds].sort();
}

export function createSessionClientDurableMutationPersistenceContext(params: Readonly<{
    env?: NodeJS.ProcessEnv;
    activeServerDir: string;
    sessionId: string;
    custody: SessionClientDurableMutationJournalCustody;
    parseQueuedMutation(value: unknown, expectedSessionId: string, stored?: boolean): ParseQueuedResult;
}>): SessionClientDurableMutationPersistenceContext {
    return {
        env: params.env ?? sessionProcessEnvironment(),
        custody: params.custody,
        sessionId: params.sessionId,
        paths: resolveSessionClientDurableMutationJournalPaths(params),
        recoveredHistory: {},
        parseQueuedMutation: params.parseQueuedMutation,
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readBoundedIntEnv(name: string, fallback: number, env: NodeJS.ProcessEnv): number {
    const parsed = Number.parseInt(String(env[name] ?? '').trim(), 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? Math.trunc(parsed) : fallback;
}

function resolveDeadLetterMaxEntries(env: NodeJS.ProcessEnv = sessionProcessEnvironment()): number {
    return Math.min(
        MAX_DEAD_LETTER_MAX_ENTRIES,
        Math.max(
            1,
            readBoundedIntEnv(
                'HAPPIER_SESSION_MUTATION_OUTBOX_DEAD_LETTER_MAX_ENTRIES',
                DEFAULT_DEAD_LETTER_MAX_ENTRIES,
                env,
            ),
        ),
    );
}

export function resolveSessionClientDurableMutationReferencedPrerequisiteMaxEntries(env: NodeJS.ProcessEnv = sessionProcessEnvironment()): number {
    return Math.min(
        MAX_REFERENCED_PREREQUISITE_MAX_ENTRIES,
        Math.max(
            1,
            readBoundedIntEnv(
                'HAPPIER_SESSION_MUTATION_OUTBOX_REFERENCED_PREREQUISITE_MAX_ENTRIES',
                DEFAULT_REFERENCED_PREREQUISITE_MAX_ENTRIES,
                env,
            ),
        ),
    );
}

function summarizePayload(value: unknown): Record<string, unknown> | undefined {
    if (!isRecord(value)) return undefined;
    const summary: Record<string, unknown> = {
        keys: Object.keys(value).sort(),
    };
    for (const key of ['sessionId', 'mutationId', 'action', 'source', 'localId'] as const) {
        if (typeof value[key] === 'string') summary[key] = value[key];
    }
    return summary;
}

function addDependencyMutationIds(
    value: unknown,
    add: (mutationId: string) => void,
): void {
    if (!Array.isArray(value)) return;
    for (const item of value) {
        if (!isRecord(item) || typeof item.mutationId !== 'string' || item.mutationId.trim().length === 0) continue;
        add(item.mutationId);
    }
}

async function readSessionMutationFile(filePath: string): Promise<string | null> {
    try {
        return await readFile(filePath, 'utf8');
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
        throw error;
    }
}

function resolveRecoveredHistoryJournalPath(queuePath: string): string {
    return join(dirname(queuePath), 'recovered-history', basename(queuePath));
}

function isRecoveredHistoryMutation(mutation: QueuedSessionClientDurableMutation): boolean {
    return mutation.kind === 'transcript_message_append'
        && mutation.payload.provenance?.source === 'history';
}

async function loadReferencedPrerequisiteMutationIds(
    sessionId: string,
    context?: SessionClientDurableMutationPersistenceContext,
): Promise<Readonly<{ mutationIds: ReadonlySet<string>; overflowCount: number }>> {
    const maxEntries = resolveSessionClientDurableMutationReferencedPrerequisiteMaxEntries(context?.env);
    const mutationIds = new Set<string>();
    let overflowCount = 0;
    const add = (mutationId: string): void => {
        if (mutationIds.has(mutationId)) return;
        if (mutationIds.size >= maxEntries) {
            overflowCount += 1;
            return;
        }
        mutationIds.add(mutationId);
    };
    const queuePath = context?.paths.queuePath ?? resolveSessionClientDurableMutationOutboxPath(sessionId);
    const paths = context?.custody === 'daemon' ? [queuePath] : [queuePath, resolveRecoveredHistoryJournalPath(queuePath)];
    for (const path of paths) {
        const fileContents = await readSessionMutationFile(path);
        if (fileContents === null) continue;
        try {
            const parsed = JSON.parse(fileContents) as unknown;
            if (!isRecord(parsed) || parsed.v !== 1 || !Array.isArray(parsed.mutations)) continue;
            for (const rawMutation of parsed.mutations) {
                if (!isRecord(rawMutation)) continue;
                addDependencyMutationIds(rawMutation.dependsOn, add);
                if (isRecord(rawMutation.payload)) addDependencyMutationIds(rawMutation.payload.dependsOn, add);
            }
        } catch {
            // The journal loader owns reporting unreadable rows.
        }
    }
    return { mutationIds, overflowCount };
}

function retainDeadLettersForQueuedPrerequisites(params: Readonly<{
    entries: readonly SessionClientDurableMutationDeadLetterEntry[];
    referencedPrerequisiteMutationIds: ReadonlySet<string>;
    ordinaryCap: number;
    referencedOverflowCount: number;
}>): Readonly<{
    entries: readonly SessionClientDurableMutationDeadLetterEntry[];
    cappedDeadLetterCount: number;
    referencedRetainedEntryCount: number;
    prunedEntryCount: number;
    referencedPrerequisiteOverflowCount: number;
}> {
    const isReferenced = (entry: SessionClientDurableMutationDeadLetterEntry): boolean => (
        typeof entry.mutationId === 'string'
        && params.referencedPrerequisiteMutationIds.has(entry.mutationId)
    );
    const unreferencedEntries = params.entries.filter((entry) => !isReferenced(entry));
    const retainedUnreferencedEntries = new Set(unreferencedEntries.slice(-params.ordinaryCap));
    const retainedEntries = params.entries.filter((entry) => (
        isReferenced(entry) || retainedUnreferencedEntries.has(entry)
    ));
    const referencedRetainedEntryCount = retainedEntries.filter(isReferenced).length;
    return {
        entries: retainedEntries,
        cappedDeadLetterCount: Math.max(0, unreferencedEntries.length - retainedUnreferencedEntries.size),
        referencedRetainedEntryCount,
        prunedEntryCount: Math.max(0, params.entries.length - retainedEntries.length),
        referencedPrerequisiteOverflowCount: params.referencedOverflowCount,
    };
}

function createDeadLetterEntry(params: Readonly<{
    sessionId: string;
    kind: SessionClientDurableMutationDeadLetterEntry['kind'];
    reason: string;
    mutationId?: string;
    attempts?: number;
    createdAt?: number;
    firstFailedAt?: number;
    lastAttempt?: SessionClientDurableMutationAttemptV1;
    diagnostic?: Record<string, unknown>;
    payload?: unknown;
    queuedMutation?: QueuedSessionClientDurableMutation;
    recoveryAttemptedAt?: number;
}>): SessionClientDurableMutationDeadLetterEntry {
    return {
        v: 1,
        kind: params.kind,
        sessionId: params.sessionId,
        ...(params.mutationId ? { mutationId: params.mutationId } : {}),
        reason: params.reason,
        ...(typeof params.attempts === 'number' ? { attempts: params.attempts } : {}),
        ...(typeof params.createdAt === 'number' ? { createdAt: params.createdAt } : {}),
        ...(typeof params.firstFailedAt === 'number' ? { firstFailedAt: params.firstFailedAt } : {}),
        ...(params.lastAttempt ? { lastAttempt: params.lastAttempt } : {}),
        deadLetteredAt: Date.now(),
        ...(params.diagnostic ? { diagnostic: params.diagnostic } : {}),
        ...(params.payload !== undefined ? { payloadSummary: summarizePayload(params.payload) } : {}),
        ...(params.queuedMutation ? { queuedMutation: params.queuedMutation } : {}),
        ...(typeof params.recoveryAttemptedAt === 'number'
            ? { recoveryAttemptedAt: params.recoveryAttemptedAt }
            : {}),
    };
}

function resolveQueuedMutationKind(value: unknown): SessionClientDurableMutationDeadLetterEntry['kind'] {
    if (
        value === 'daemon_session_stop_hold'
        || value === 'agent_state_request_settlement'
        || value === 'session_turn_mutation'
        || value === 'session_end'
        || value === 'transcript_message_append'
        || value === 'voice_agent_transcript_turn'
        || value === 'registered_session_state_field'
    ) {
        return value;
    }
    return 'unknown';
}

function parseSessionEndPayload(value: unknown): SessionEndMutationV1 | null {
    if (!isRecord(value)) return null;
    if (
        value.v !== 1
        || value.source !== 'session_end'
        || typeof value.sessionId !== 'string'
        || typeof value.mutationId !== 'string'
        || typeof value.observedAt !== 'number'
    ) {
        return null;
    }
    return value as SessionEndMutationV1;
}

function parseSessionTurnMutationPayload(value: unknown, stored: boolean): SessionTurnMutationV1 | null {
    const parsed = (stored ? getStoredSessionTurnMutationV1Schema() : SessionTurnMutationV1Schema).safeParse(value);
    return parsed.success ? parsed.data : null;
}

function parseTranscriptMessageAppendPayload(value: unknown, stored: boolean): PersistedTranscriptMessageAppendMutationV1 | null {
    if (!isRecord(value)) return null;
    if (
        value.v !== 1
        || value.source !== 'transcript_message_append'
        || typeof value.sessionId !== 'string'
        || typeof value.mutationId !== 'string'
        || typeof value.localId !== 'string'
        || value.localId.trim().length === 0
        || typeof value.createdAt !== 'number'
        || !Number.isFinite(value.createdAt)
        || value.createdAt < 0
        || typeof value.updatedAt !== 'number'
        || !Number.isFinite(value.updatedAt)
        || value.updatedAt < 0
        || value.updatedAt < value.createdAt
        || (value.sidechainId !== undefined && value.sidechainId !== null && typeof value.sidechainId !== 'string')
        || (value.sessionEventType !== undefined && value.sessionEventType !== 'ready')
    ) {
        return null;
    }
    const messageRole = value.messageRole === undefined ? undefined : SessionMessageRoleSchema.safeParse(value.messageRole);
    if (messageRole && !messageRole.success) {
        return null;
    }
    const usageTimingV1 = value.usageTimingV1 === undefined || value.usageTimingV1 === null
        ? undefined : (stored ? getStoredUsageTimingBoundsV1Schema() : UsageTimingBoundsV1Schema).safeParse(value.usageTimingV1);
    if (usageTimingV1 && !usageTimingV1.success) return null;
    const provenance = value.provenance === undefined ? undefined
        : (stored ? getStoredSessionTranscriptObservationProvenanceV1Schema() : SessionTranscriptObservationProvenanceV1Schema).safeParse(value.provenance);
    if (provenance && !provenance.success) {
        return null;
    }
    const surfaceItemReference = value.surfaceItemReference === undefined ? undefined
        : (stored ? getStoredSessionTranscriptSurfaceItemReferenceInputV1Schema() : SessionTranscriptSurfaceItemReferenceInputV1Schema).safeParse(value.surfaceItemReference);
    if (surfaceItemReference && !surfaceItemReference.success) {
        return null;
    }
    const toolOutputPart = value.toolOutputPart === undefined ? undefined
        : StrictSessionStoredMessageContentEnvelopeSchema.safeParse(value.toolOutputPart);
    if (toolOutputPart && !toolOutputPart.success) return null;
    if (value.approvalRequestArtifactId !== undefined
        && (typeof value.approvalRequestArtifactId !== 'string' || !value.approvalRequestArtifactId.trim())) return null;
    const content = typeof value.content === 'string' ? undefined : SessionStoredMessageContentSchema.safeParse(value.content);
    if (content && !content.success) {
        return null;
    }
    if (value.mutationId !== resolveTranscriptMessageAppendMutationId({
        sessionId: value.sessionId,
        localId: value.localId,
    })) {
        return null;
    }
    if (!stored) {
        return { ...value, ...(surfaceItemReference?.success ? { surfaceItemReference: surfaceItemReference.data } : {}) } as unknown as PersistedTranscriptMessageAppendMutationV1;
    }
    const projected = {
        v: 1 as const,
        source: 'transcript_message_append' as const,
        sessionId: value.sessionId,
        mutationId: value.mutationId,
        localId: value.localId,
        createdAt: value.createdAt,
        updatedAt: value.updatedAt,
        content: typeof value.content === 'string' ? value.content : content!.data,
        ...(value.usageTimingV1 === null ? { usageTimingV1: null }
            : usageTimingV1?.success ? { usageTimingV1: usageTimingV1.data } : {}),
        ...(messageRole?.success ? { messageRole: messageRole.data } : {}),
        ...(typeof value.sidechainId === 'string' || value.sidechainId === null ? { sidechainId: value.sidechainId } : {}),
        ...(value.sessionEventType === 'ready' ? { sessionEventType: 'ready' as const } : {}),
        ...(surfaceItemReference?.success ? { surfaceItemReference: surfaceItemReference.data } : {}),
        ...(toolOutputPart?.success ? { toolOutputPart: toolOutputPart.data } : {}),
        ...(typeof value.approvalRequestArtifactId === 'string' ? { approvalRequestArtifactId: value.approvalRequestArtifactId } : {}),
    };
    return provenance?.success ? { ...projected, provenance: provenance.data } : projected;
}

function parseVoiceAgentTranscriptTurnPayload(value: unknown, stored: boolean): PersistedVoiceAgentTranscriptTurnMutationV1 | null {
    if (!isRecord(value)) return null;
    const user = parseTranscriptMessageAppendPayload(value.user, stored);
    const assistant = parseTranscriptMessageAppendPayload(value.assistant, stored);
    if (
        value.v !== 1
        || value.source !== 'voice_agent_transcript_turn'
        || typeof value.sessionId !== 'string'
        || value.sessionId.trim().length === 0
        || typeof value.turnId !== 'string'
        || value.turnId.trim().length === 0
        || typeof value.mutationId !== 'string'
        || typeof value.observedAt !== 'number'
        || !Number.isFinite(value.observedAt)
        || value.observedAt < 0
        || !user
        || !assistant
        || user.sessionId !== value.sessionId
        || assistant.sessionId !== value.sessionId
        || user.messageRole !== 'user'
        || assistant.messageRole !== 'agent'
        || user.localId === assistant.localId
        || value.mutationId !== resolveVoiceAgentTranscriptTurnMutationId({
            sessionId: value.sessionId,
            turnId: value.turnId,
        })
    ) {
        return null;
    }
    return {
        v: 1,
        sessionId: value.sessionId,
        mutationId: value.mutationId,
        source: 'voice_agent_transcript_turn',
        turnId: value.turnId,
        user,
        assistant,
        observedAt: Math.trunc(value.observedAt),
    };
}

function parseMutationDependencies(value: unknown): readonly SessionClientDurableMutationDependency[] | null {
    if (value === undefined) return [];
    if (!Array.isArray(value)) return null;
    const dependencies: SessionClientDurableMutationDependency[] = [];
    for (const item of value) {
        if (
            !isRecord(item)
            || typeof item.mutationId !== 'string'
            || item.mutationId.trim().length === 0
            || (
                item.relationship !== 'same_turn_prerequisite'
                && item.relationship !== 'session_lifecycle_prerequisite'
            )
        ) {
            return null;
        }
        dependencies.push({
            mutationId: item.mutationId,
            relationship: item.relationship,
        });
    }
    return dependencies;
}

function parseMutationPause(value: unknown): SessionClientDurableMutationPause | null | undefined {
    if (value === undefined) return undefined;
    if (!isRecord(value)) return null;
    if (
        value.reason !== 'session_auth_recovery'
        && value.reason !== 'runtime_auth_recovery'
        && value.reason !== 'setup_recovery'
        && value.reason !== 'user_paused_recovery'
    ) {
        return null;
    }
    if (
        typeof value.pausedAt !== 'number'
        || !Number.isFinite(value.pausedAt)
        || value.pausedAt < 0
        || (value.resumeAtMs !== undefined && (
            typeof value.resumeAtMs !== 'number'
            || !Number.isFinite(value.resumeAtMs)
            || value.resumeAtMs < 0
        ))
    ) {
        return null;
    }
    const pause: SessionClientDurableMutationPause = {
        reason: value.reason,
        pausedAt: Math.trunc(value.pausedAt),
        ...(typeof value.resumeAtMs === 'number' ? { resumeAtMs: Math.trunc(value.resumeAtMs) } : {}),
    };
    return pause;
}

function parseRegisteredSessionStateFieldPayload(value: unknown, stored: boolean): RegisteredSessionStateFieldMutationV1 | null {
    if (!isRecord(value)) return null;
    const fieldId = SessionStateFieldIdSchema.safeParse(value.fieldId);
    const deliveryClass = SessionStateFieldDeliveryClassSchema.safeParse(value.deliveryClass);
    const dependencies = parseMutationDependencies(value.dependsOn);
    if (
        value.v !== 1
        || typeof value.sessionId !== 'string'
        || value.sessionId.trim().length === 0
        || typeof value.mutationId !== 'string'
        || value.mutationId.trim().length === 0
        || !fieldId.success
        || !deliveryClass.success
        || (
            value.source !== 'runtime'
            && value.source !== 'ui'
            && value.source !== 'daemon'
            && value.source !== 'server_reconcile'
            && value.source !== 'compat'
        )
        || typeof value.observedAt !== 'number'
        || !Number.isFinite(value.observedAt)
        || value.observedAt < 0
        || dependencies === null
        || !isRecord(value.op)
        || ((fieldId.success && (fieldId.data === 'intent.context' || fieldId.data === 'intent.memoryEnabled' || fieldId.data === 'intent.voicePreference' || fieldId.data === 'intent.approvalProfileId'))
            && (!Number.isSafeInteger(value.expectedMetadataRevision) || typeof value.expectedMetadataRevision !== 'number' || value.expectedMetadataRevision < 0))
    ) {
        return null;
    }
    if (getSessionStateFieldDescriptor(fieldId.data).deliveryClass !== deliveryClass.data) {
        return null;
    }

    let op: RegisteredSessionStateFieldMutationV1['op'] | null = null;
    let sessionRoleEdit: SessionRoleEdit | undefined;
    if (value.sessionRoleEdit !== undefined) {
        if (fieldId.data !== 'intent.sessionRoles' || value.op.kind !== 'set') return null;
        const parsed = SessionRoleEditSchema.safeParse(value.sessionRoleEdit);
        if (!parsed.success || parsed.data.input.sessionId !== value.sessionId) return null;
        sessionRoleEdit = parsed.data;
    }
    let retainedSessionContextEntry: RegisteredSessionStateFieldMutationV1['retainedSessionContextEntry'];
    if (value.retainedSessionContextEntry !== undefined) {
        if (fieldId.data !== 'intent.sessionRoles' || value.op.kind !== 'set') return null;
        const parsed = (stored ? getStoredSessionPromptStackV1Schema() : SessionPromptStackV1Schema).safeParse([value.retainedSessionContextEntry]);
        if (!parsed.success) return null;
        const entry = parsed.data[0]!;
        if (entry.id !== 'session.legacy-role-memory' || entry.ref.kind !== 'doc' || entry.placement !== 'system_append') return null;
        retainedSessionContextEntry = entry;
    }
    if (value.op.kind === 'clear') {
        if (value.op.previousFingerprint !== undefined && typeof value.op.previousFingerprint !== 'string') {
            return null;
        }
        op = {
            kind: 'clear',
            ...(typeof value.op.previousFingerprint === 'string'
                ? { previousFingerprint: value.op.previousFingerprint }
                : {}),
        };
    } else if (value.op.kind === 'set') {
        if (value.op.valueFingerprint !== undefined && typeof value.op.valueFingerprint !== 'string') {
            return null;
        }
        if (value.op.previousFingerprint !== undefined
            && ((fieldId.data !== 'runtime.usageLimitRecovery' && fieldId.data !== 'runtime.workState') || value.source !== 'daemon'
                || typeof value.op.previousFingerprint !== 'string')) return null;
        let goalEdit: Extract<RegisteredSessionStateFieldMutationV1['op'], { kind: 'set' }>['goalEdit'];
        if (value.op.goalEdit !== undefined) {
            if (fieldId.data !== 'runtime.workState' || value.source !== 'daemon') return null;
            const parsed = AdmittedSessionGoalEditV1Schema.safeParse(value.op.goalEdit);
            if (!parsed.success) return null;
            goalEdit = parsed.data;
        }
        let storedValue = value.op.value;
        if (fieldId.data === 'intent.sessionRoles') {
            try {
                // Translate only retained journals. Current Role inputs remain strict and pointer-free.
                const migrated = migrateRetainedSessionWorkContextV1({ sessionRolesV1: storedValue });
                const legacyEntry = SessionPromptStackV1Schema.parse(migrated.promptStack ?? [])[0];
                if (legacyEntry && retainedSessionContextEntry
                    && JSON.stringify(legacyEntry.ref) !== JSON.stringify(retainedSessionContextEntry.ref)) return null;
                retainedSessionContextEntry ??= legacyEntry;
                storedValue = migrated.sessionRolesV1;
            } catch { return null; }
        }
        const parsedValue = parseRegisteredSessionStateFieldValue(fieldId.data, storedValue, stored);
        if (!parsedValue.ok) return null;
        op = {
            kind: 'set',
            value: parsedValue.value,
            ...(goalEdit === undefined ? {} : { goalEdit }),
            ...(typeof value.op.valueFingerprint === 'string'
                ? { valueFingerprint: value.op.valueFingerprint }
                : {}),
            ...(typeof value.op.previousFingerprint === 'string'
                ? { previousFingerprint: value.op.previousFingerprint }
                : {}),
        };
    }
    if (!op) return null;

    return {
        v: 1,
        sessionId: value.sessionId,
        mutationId: value.mutationId,
        fieldId: fieldId.data,
        deliveryClass: deliveryClass.data,
        op,
        source: value.source,
        observedAt: Math.trunc(value.observedAt),
        ...(typeof value.expectedMetadataRevision === 'number' ? { expectedMetadataRevision: value.expectedMetadataRevision } : {}),
        ...(dependencies.length > 0 ? { dependsOn: dependencies } : {}),
        ...(retainedSessionContextEntry ? { retainedSessionContextEntry } : {}),
        ...(sessionRoleEdit ? { sessionRoleEdit } : {}),
    };
}

function parseRegisteredSessionStateFieldValue(
    fieldId: RegisteredSessionStateFieldMutationV1['fieldId'],
    value: unknown,
    stored: boolean,
): Readonly<{ ok: true; value: unknown }> | Readonly<{ ok: false }> {
    if (fieldId === 'intent.context') {
        const parsed = (stored ? getStoredAdmittedSessionContextIntentV1Schema() : AdmittedSessionContextIntentV1Schema).safeParse(value);
        return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
    }
    if (fieldId === 'intent.memoryEnabled') return typeof value === 'boolean' ? { ok: true, value } : { ok: false };
    if (fieldId === 'intent.approvalProfileId') {
        const parsed = getNullableApprovalProfileIdV1Schema().safeParse(value);
        return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
    }
    if (fieldId === 'intent.voicePreference') {
        const parsed = getNullableStoredSessionVoicePreferenceV1Schema().safeParse(value);
        return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
    }
    if (fieldId === 'identity.runtimeDescriptor') {
        const parsed = (stored ? getStoredSessionStateRuntimeDescriptorValueSchema() : SessionStateRuntimeDescriptorValueSchema).safeParse(value);
        return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
    }
    if (fieldId === 'identity.providerSessionId') {
        return parseProviderSessionIdWriteValue(value);
    }
    if (fieldId === 'intent.model') {
        const parsed = (stored ? getStoredSessionStateModelValueSchema() : SessionStateModelValueSchema).safeParse(value);
        return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
    }
    if (fieldId === 'intent.role') {
        const parsed = SessionRoleIdV1Schema.safeParse(value);
        return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
    }
    if (fieldId === 'intent.sessionRoles') {
        const parsed = StoredSessionRoleConfigurationV1Schema.safeParse(value);
        return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
    }
    if (fieldId === 'intent.permissionMode') {
        const parsed = (stored ? getStoredSessionStatePermissionModeValueSchema() : SessionStatePermissionModeValueSchema).safeParse(value);
        return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
    }
    if (fieldId === 'intent.acpSessionMode') {
        const parsed = (stored ? getStoredSessionStateAcpSessionModeValueSchema() : SessionStateAcpSessionModeValueSchema).safeParse(value);
        return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
    }
    if (fieldId === 'intent.acpConfigOption') {
        const parsed = (stored ? getStoredSessionStateAcpConfigOptionValueSchema() : SessionStateAcpConfigOptionValueSchema).safeParse(value);
        return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
    }
    if (fieldId === 'display.title') {
        return parseDisplayTitleWriteValue(value);
    }
    if (fieldId === 'runtime.workState') {
        const parsed = (stored ? getStoredSessionStateWorkStateValueSchema() : SessionStateWorkStateValueSchema).safeParse(value);
        return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
    }
    if (fieldId === 'runtime.turnProgress') {
        const parsed = SessionTurnProgressV1Schema.safeParse(value);
        return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
    }
    if (fieldId === 'runtime.activity') {
        const parsed = (stored ? getStoredSessionRuntimeActivitySnapshotSchema() : SessionRuntimeActivitySnapshotSchema).safeParse(value);
        return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
    }
    if (fieldId === 'runtime.usageLimitRecovery') {
        const parsed = (stored ? getStoredSessionStateUsageLimitRecoveryValueSchema() : SessionStateUsageLimitRecoveryValueSchema).safeParse(value);
        return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
    }
    if (fieldId === 'runtime.sessionRunner') {
        const parsed = (stored ? getStoredSessionRunnerRuntimeStateV1Schema() : SessionRunnerRuntimeStateV1Schema).safeParse(value);
        return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
    }
    if (hasSessionStateFieldMetadataBinding(fieldId)) {
        return { ok: true, value };
    }
    return { ok: false };
}

function parseProviderSessionIdWriteValue(
    value: unknown,
): Readonly<{ ok: true; value: unknown }> | Readonly<{ ok: false }> {
    const parsedValue = SessionStateProviderSessionIdValueSchema.safeParse(value);
    if (parsedValue.success) return { ok: true, value: parsedValue.data };
    if (!isRecord(value)) return { ok: false };

    const metadataKey = typeof value.metadataKey === 'string' && value.metadataKey.trim().length > 0
        ? value.metadataKey.trim()
        : null;
    if (!metadataKey) return { ok: false };
    if (value.value !== null && !SessionStateProviderSessionIdValueSchema.safeParse(value.value).success) {
        return { ok: false };
    }
    // This re-projection is the narrowest choke point on the durable path: it
    // rebuilds the envelope key by key, so the Agent's native session-log path
    // has to be carried explicitly or it is silently dropped and the id survives
    // a restart with no pointer at the conversation it names.
    const rawNativeSessionLogPath = value.nativeSessionLogPath;
    if (rawNativeSessionLogPath != null && typeof rawNativeSessionLogPath !== 'string') {
        return { ok: false };
    }
    const nativeSessionLogPath = typeof rawNativeSessionLogPath === 'string'
        ? rawNativeSessionLogPath.trim()
        : '';
    return {
        ok: true,
        value: {
            metadataKey,
            value: value.value,
            ...(nativeSessionLogPath ? { nativeSessionLogPath } : {}),
        },
    };
}

function parseDisplayTitleWriteValue(
    value: unknown,
): Readonly<{ ok: true; value: unknown }> | Readonly<{ ok: false }> {
    const parsedTitle = SessionStateTitleValueSchema.safeParse(value);
    if (parsedTitle.success) return { ok: true, value: parsedTitle.data };
    if (!isRecord(value)) return { ok: false };

    const title = SessionStateTitleValueSchema.safeParse(value.title);
    if (!title.success) return { ok: false };

    const parsed: {
        title: string;
        updatedAt?: number;
        staleBehavior?: 'drop' | 'bump-if-value-changed';
        preserveExistingValue?: boolean;
    } = {
        title: title.data,
    };
    if (value.updatedAt !== undefined) {
        if (typeof value.updatedAt !== 'number' || !Number.isFinite(value.updatedAt)) return { ok: false };
        parsed.updatedAt = value.updatedAt;
    }
    if (value.staleBehavior !== undefined) {
        if (value.staleBehavior !== 'drop' && value.staleBehavior !== 'bump-if-value-changed') return { ok: false };
        parsed.staleBehavior = value.staleBehavior;
    }
    if (value.preserveExistingValue !== undefined) {
        if (typeof value.preserveExistingValue !== 'boolean') return { ok: false };
        parsed.preserveExistingValue = value.preserveExistingValue;
    }
    return { ok: true, value: parsed };
}

export type ParseQueuedResult = Readonly<{
    mutations: readonly QueuedSessionClientDurableMutation[];
    deadLetters: readonly SessionClientDurableMutationDeadLetterEntry[];
}>;

type ParsedSessionClientDurableMutationAttemptAccounting =
    | Readonly<{ firstFailedAt?: undefined; lastAttempt?: undefined }>
    | Readonly<{
        firstFailedAt: number;
        lastAttempt: SessionClientDurableMutationAttemptV1;
    }>;

function isSessionClientDurableMutationAttemptReason(
    value: unknown,
): value is SessionClientDurableMutationAttemptReason {
    return value === 'delivery_not_confirmed'
        || value === 'delivery_error'
        || value === 'session_turn_mutation_rejected'
        || value === 'metadata_tuple_conflict'
        || value === 'metadata_field_refused'
        || value === 'turn_progress_policy_refused'
        || value === 'transcript_message_provenance_missing_or_invalid'
        || value === 'transcript_message_invalid_observation'
        || value === 'invalid_agent_state_request_settlement';
}

function parseSessionClientDurableMutationAttemptAccounting(
    value: Record<string, unknown>,
    attempts: number,
): Readonly<{ ok: true; value: ParsedSessionClientDurableMutationAttemptAccounting }>
    | Readonly<{ ok: false }> {
    const hasFirstFailedAt = Object.prototype.hasOwnProperty.call(value, 'firstFailedAt');
    const hasLastAttempt = Object.prototype.hasOwnProperty.call(value, 'lastAttempt');
    if (!hasFirstFailedAt && !hasLastAttempt) return { ok: true, value: {} };
    if (hasFirstFailedAt !== hasLastAttempt || attempts === 0) return { ok: false };

    if (
        typeof value.firstFailedAt !== 'number'
        || !Number.isFinite(value.firstFailedAt)
        || value.firstFailedAt < 0
        || !isRecord(value.lastAttempt)
        || value.lastAttempt.v !== 1
        || !isSessionClientDurableMutationAttemptReason(value.lastAttempt.reason)
        || typeof value.lastAttempt.attemptedAt !== 'number'
        || !Number.isFinite(value.lastAttempt.attemptedAt)
        || value.lastAttempt.attemptedAt < 0
    ) return { ok: false };
    const firstFailedAt = Math.trunc(value.firstFailedAt);
    const lastAttempt: SessionClientDurableMutationAttemptV1 = {
        v: 1,
        reason: value.lastAttempt.reason,
        attemptedAt: Math.trunc(value.lastAttempt.attemptedAt),
    };
    return {
        ok: true,
        value: { firstFailedAt, lastAttempt },
    };
}

function parseQueuedSessionClientDurableMutation(value: unknown, sessionId: string, stored = false): ParseQueuedResult {
    if (!isRecord(value)) {
        return {
            mutations: [],
            deadLetters: [createDeadLetterEntry({
                sessionId,
                kind: 'unknown',
                reason: 'invalid_queued_mutation_record',
                payload: value,
            })],
        };
    }
    const createdAt = typeof value.createdAt === 'number' && Number.isFinite(value.createdAt) ? Math.trunc(value.createdAt) : Date.now();
    const attempts = typeof value.attempts === 'number' && Number.isFinite(value.attempts) ? Math.max(0, Math.trunc(value.attempts)) : 0;
    const nextAttemptAt = typeof value.nextAttemptAt === 'number' && Number.isFinite(value.nextAttemptAt) ? Math.max(0, Math.trunc(value.nextAttemptAt)) : 0;
    const hasAdmissionOrder = Object.prototype.hasOwnProperty.call(value, 'admissionOrder');
    const admissionOrder = typeof value.admissionOrder === 'number'
        && Number.isSafeInteger(value.admissionOrder)
        && value.admissionOrder > 0
        ? value.admissionOrder
        : null;
    const mutationId = typeof value.mutationId === 'string' ? value.mutationId : undefined;
    const dependsOn = parseMutationDependencies(value.dependsOn);
    const paused = parseMutationPause(value.paused);
    const attemptAccounting = parseSessionClientDurableMutationAttemptAccounting(value, attempts);
    if (!attemptAccounting.ok) {
        return {
            mutations: [],
            deadLetters: [createDeadLetterEntry({
                sessionId,
                kind: resolveQueuedMutationKind(value.kind),
                reason: 'invalid_mutation_attempt_metadata',
                mutationId,
                attempts,
                createdAt,
                payload: value,
            })],
        };
    }
    if (dependsOn === null) {
        return {
            mutations: [],
            deadLetters: [createDeadLetterEntry({
                sessionId,
                kind: resolveQueuedMutationKind(value.kind),
                reason: 'invalid_mutation_dependencies',
                mutationId,
                attempts,
                createdAt,
                payload: value,
            })],
        };
    }
    if (paused === null) {
        return {
            mutations: [],
            deadLetters: [createDeadLetterEntry({
                sessionId,
                kind: resolveQueuedMutationKind(value.kind),
                reason: 'invalid_mutation_pause',
                mutationId,
                attempts,
                createdAt,
                payload: value,
            })],
        };
    }

    if (value.kind === 'daemon_session_stop_hold') {
        const payload = isRecord(value.payload) ? value.payload : null;
        const hold = SessionExplicitStopV1Schema.safeParse(payload?.hold);
        if (!hold.success || hold.data.managerSessionId !== undefined || hold.data.requestId !== mutationId
            || payload?.sessionId !== sessionId || typeof payload.accountId !== 'string' || !payload.accountId
            || typeof payload.machineId !== 'string' || !payload.machineId || dependsOn.length || paused) {
            return { mutations: [], deadLetters: [createDeadLetterEntry({ sessionId, kind: value.kind,
                reason: 'invalid_daemon_custody_mutation', mutationId, attempts, createdAt, payload })] };
        }
        return { mutations: [{ kind: value.kind, mutationId: hold.data.requestId,
            payload: { sessionId, accountId: payload.accountId, machineId: payload.machineId, hold: hold.data },
            createdAt, attempts, nextAttemptAt, ...attemptAccounting.value }], deadLetters: [] };
    }

    if (value.kind === 'agent_state_request_settlement') {
        const payload = getAgentStateRequestSettlementPayloadSchema().safeParse(value.payload);
        if (!payload.success || payload.data.sessionId !== sessionId || payload.data.mutationId !== mutationId) return {
            mutations: [], deadLetters: [createDeadLetterEntry({ sessionId,
                kind: 'agent_state_request_settlement', reason: 'invalid_agent_state_request_settlement',
                mutationId, attempts, createdAt, payload: value.payload })],
        };
        return { mutations: [{ kind: 'agent_state_request_settlement', mutationId: payload.data.mutationId,
            payload: payload.data, createdAt, attempts, nextAttemptAt, ...attemptAccounting.value,
            ...(dependsOn ? { dependsOn } : {}), ...(paused ? { paused } : {}) }], deadLetters: [] };
    }

    if (value.kind === 'session_end') {
        const payload = parseSessionEndPayload(value.payload);
        if (!payload) {
            return {
                mutations: [],
                deadLetters: [createDeadLetterEntry({
                    sessionId,
                    kind: 'session_end',
                    reason: 'invalid_session_end_payload',
                    mutationId,
                    attempts,
                    createdAt,
                    payload: value.payload,
                })],
            };
        }
        return { mutations: [{
            kind: 'session_end',
            mutationId: payload.mutationId,
            payload,
            createdAt,
            attempts,
            nextAttemptAt,
            ...attemptAccounting.value,
            ...(dependsOn.length > 0 ? { dependsOn } : {}),
            ...(paused ? { paused } : {}),
        }], deadLetters: [] };
    }

    if (value.kind === 'session_turn_mutation') {
        const payload = parseSessionTurnMutationPayload(value.payload, stored);
        if (!payload) {
            return {
                mutations: [],
                deadLetters: [createDeadLetterEntry({
                    sessionId,
                    kind: 'session_turn_mutation',
                    reason: 'invalid_session_turn_payload',
                    mutationId,
                    attempts,
                    createdAt,
                    payload: value.payload,
                })],
            };
        }
        return { mutations: [{
            kind: 'session_turn_mutation',
            mutationId: payload.mutationId,
            payload,
            createdAt,
            attempts,
            nextAttemptAt,
            ...attemptAccounting.value,
            ...(dependsOn.length > 0 ? { dependsOn } : {}),
            ...(paused ? { paused } : {}),
        }], deadLetters: [] };
    }

    if (value.kind === 'transcript_message_append') {
        const payload = parseTranscriptMessageAppendPayload(value.payload, stored);
        if (!payload || mutationId !== payload.mutationId) {
            return {
                mutations: [],
                deadLetters: [createDeadLetterEntry({
                    sessionId,
                    kind: 'transcript_message_append',
                    reason: 'invalid_transcript_message_append_payload',
                    mutationId,
                    attempts,
                    createdAt,
                    payload: value.payload,
                })],
            };
        }
        return { mutations: [{
            kind: 'transcript_message_append',
            mutationId: payload.mutationId,
            payload,
            createdAt,
            attempts,
            nextAttemptAt,
            ...attemptAccounting.value,
            ...(dependsOn.length > 0 ? { dependsOn } : {}),
            ...(paused ? { paused } : {}),
        }], deadLetters: [] };
    }

    if (value.kind === 'voice_agent_transcript_turn') {
        const payload = parseVoiceAgentTranscriptTurnPayload(value.payload, stored);
        if (!payload || mutationId !== payload.mutationId) {
            return {
                mutations: [],
                deadLetters: [createDeadLetterEntry({
                    sessionId,
                    kind: 'voice_agent_transcript_turn',
                    reason: 'invalid_voice_agent_transcript_turn_payload',
                    mutationId,
                    attempts,
                    createdAt,
                    payload: value.payload,
                })],
            };
        }
        return { mutations: [{
            kind: 'voice_agent_transcript_turn',
            mutationId: payload.mutationId,
            payload,
            createdAt,
            attempts,
            nextAttemptAt,
            ...attemptAccounting.value,
            ...(dependsOn.length > 0 ? { dependsOn } : {}),
            ...(paused ? { paused } : {}),
        }], deadLetters: [] };
    }

    if (value.kind === 'registered_session_state_field') {
        const payload = parseRegisteredSessionStateFieldPayload(value.payload, stored);
        if (hasAdmissionOrder && admissionOrder === null) {
            return {
                mutations: [],
                deadLetters: [createDeadLetterEntry({
                    sessionId,
                    kind: 'registered_session_state_field',
                    reason: 'invalid_registered_session_state_field_admission_order',
                    mutationId,
                    attempts,
                    createdAt,
                    payload: value,
                })],
            };
        }
        if (!payload || mutationId !== payload.mutationId) {
            return {
                mutations: [],
                deadLetters: [createDeadLetterEntry({
                    sessionId,
                    kind: 'registered_session_state_field',
                    reason: 'invalid_registered_session_state_field_payload',
                    mutationId,
                    attempts,
                    createdAt,
                    payload: value.payload,
                })],
            };
        }
        const canonicalMutationId = payload.fieldId === 'runtime.activity'
            ? resolveRuntimeActivitySnapshotMutationId(payload.sessionId)
            : payload.mutationId;
        const canonicalPayload = canonicalMutationId === payload.mutationId
            ? payload
            : { ...payload, mutationId: canonicalMutationId };
        return { mutations: [{
            kind: 'registered_session_state_field',
            mutationId: canonicalMutationId,
            payload: canonicalPayload,
            ...(admissionOrder !== null ? { admissionOrder } : {}),
            createdAt,
            attempts,
            nextAttemptAt,
            ...attemptAccounting.value,
            ...(dependsOn.length > 0 ? { dependsOn } : {}),
            ...(paused ? { paused } : {}),
        }], deadLetters: [] };
    }

    return {
        mutations: [],
        deadLetters: [createDeadLetterEntry({
            sessionId,
            kind: 'unknown',
            reason: 'unknown_queued_mutation_kind',
            mutationId,
            attempts,
            createdAt,
            payload: value,
        })],
    };
}

/**
 * Parsed runtime-custody admission. Runtime custody owns ordinary turn work,
 * semantic session end, transcript work, voice transcript work, and non-daemon
 * registered fields. Exact terminal-turn mutations and daemon usage recovery
 * are quarantined.
 */
export function parseRuntimeSessionClientDurableMutation(
    value: unknown,
    expectedSessionId: string,
    stored = false,
): ParseQueuedResult {
    const parsed = parseQueuedSessionClientDurableMutation(value, expectedSessionId, stored);
    const mutation = parsed.mutations[0];
    if (!mutation) return parsed;
    const belongsToExpectedSession = mutation.payload.sessionId === expectedSessionId;
    const admitted = belongsToExpectedSession && (
        (mutation.kind === 'session_turn_mutation'
            && mutation.payload.action !== 'end_session'
            && (mutation.payload.action !== 'fail' || !isExactSessionTurnEndMutationV1(mutation.payload)))
        || mutation.kind === 'agent_state_request_settlement'
        || mutation.kind === 'session_end'
        || mutation.kind === 'transcript_message_append'
        || mutation.kind === 'voice_agent_transcript_turn'
        || (
            mutation.kind === 'registered_session_state_field'
            && mutation.payload.source !== 'daemon'
            && mutation.payload.fieldId !== 'runtime.usageLimitRecovery'
        )
    );
    if (admitted) return parsed;

    const record = isRecord(value) ? value : null;
    return {
        mutations: [],
        deadLetters: [createDeadLetterEntry({
            sessionId: expectedSessionId,
            kind: mutation.kind,
            reason: 'invalid_runtime_custody_mutation',
            mutationId: typeof record?.mutationId === 'string' ? record.mutationId : mutation.mutationId,
            attempts: mutation.attempts,
            createdAt: mutation.createdAt,
            ...(typeof mutation.firstFailedAt === 'number' ? { firstFailedAt: mutation.firstFailedAt } : {}),
            ...(mutation.lastAttempt ? { lastAttempt: mutation.lastAttempt } : {}),
            payload: record?.payload ?? value,
        })],
    };
}

type RuntimeTurnJournalKey = Readonly<{
    activeServerDir: string;
    sessionId: string;
    turnId: string;
}>;

/** Read only: the host owns this journal and its delivery. */
async function findUnconfirmedRuntimeTurnMutation(
    params: RuntimeTurnJournalKey,
    matchesAction: (action: SessionTurnMutationV1['action']) => boolean,
): Promise<SessionTurnMutationV1 | null> {
    const contents = await readSessionMutationFile(resolveSessionClientDurableMutationJournalPaths({
        activeServerDir: params.activeServerDir, sessionId: params.sessionId, custody: 'runtime',
    }).queuePath);
    if (contents === null) return null;
    let file: unknown;
    try {
        file = JSON.parse(contents);
    } catch {
        // The journal loader owns reporting unreadable rows.
        return null;
    }
    if (!isRecord(file) || file.v !== 1 || !Array.isArray(file.mutations)) return null;
    for (const row of file.mutations) {
        const mutation = parseRuntimeSessionClientDurableMutation(row, params.sessionId, true).mutations[0];
        if (mutation?.kind === 'session_turn_mutation' && 'turnId' in mutation.payload
            && mutation.payload.turnId === params.turnId && matchesAction(mutation.payload.action)) return mutation.payload;
    }
    return null;
}

/** The start of this turn that a Session host saved and Home has not confirmed yet. */
export function readUnconfirmedRuntimeTurnBegin(params: RuntimeTurnJournalKey): Promise<SessionTurnMutationV1 | null> {
    return findUnconfirmedRuntimeTurnMutation(params, action => action === 'begin');
}

/** Whether the adopting host's journal already owns this turn's terminal outcome. */
export async function hasUnconfirmedRuntimeTurnOutcome(params: RuntimeTurnJournalKey): Promise<boolean> {
    return (await findUnconfirmedRuntimeTurnMutation(params, isTerminalSessionTurnMutationAction)) !== null;
}

/**
 * Parsed daemon-custody admission. Daemon custody accepts only host-authored
 * exact-turn settlement with the start it ends, usage-limit recovery, and canonical transcript rows.
 */
export function parseDaemonSessionClientDurableMutation(
    value: unknown,
    expectedSessionId: string,
    stored = false,
): ParseQueuedResult {
    const parsed = parseQueuedSessionClientDurableMutation(value, expectedSessionId, stored);
    const mutation = parsed.mutations[0];
    if (!mutation) return parsed;
    const rawPayload = isRecord(value) && isRecord(value.payload) ? value.payload : null;
    const exactTurnEnd = mutation.kind === 'session_turn_mutation'
        ? (stored ? getStoredExactSessionTurnEndMutationV1Schema() : ExactSessionTurnEndMutationV1Schema).safeParse(rawPayload)
        : null;
    if (
        mutation.kind === 'session_turn_mutation'
        && exactTurnEnd?.success
        && exactTurnEnd.data.sessionId === expectedSessionId
        && mutation.mutationId === exactTurnEnd.data.mutationId
        && exactTurnEnd.data.mutationId === resolveLegacyDaemonObservedExitMutationId(exactTurnEnd.data)
        && mutation.dependsOn === undefined
        && mutation.paused === undefined
    ) {
        const canonicalMutationId = resolveDaemonObservedExitMutationId(exactTurnEnd.data);
        return {
            ...parsed,
            mutations: [{
                ...mutation,
                mutationId: canonicalMutationId,
                payload: { ...mutation.payload, mutationId: canonicalMutationId },
            }],
        };
    }
    const admittedExactTurnEnd = mutation.kind === 'session_turn_mutation'
        && exactTurnEnd?.success
        && exactTurnEnd.data.sessionId === expectedSessionId
        && mutation.mutationId === exactTurnEnd.data.mutationId
        && mutation.dependsOn === undefined
        && mutation.paused === undefined;
    const admittedTurnBegin = mutation.kind === 'session_turn_mutation'
        && mutation.payload.action === 'begin'
        && mutation.payload.sessionId === expectedSessionId
        && mutation.dependsOn === undefined
        && mutation.paused === undefined;
    const admittedDaemonField = mutation.kind === 'registered_session_state_field'
        && mutation.payload.sessionId === expectedSessionId
        && (mutation.payload.fieldId === 'runtime.usageLimitRecovery' || mutation.payload.fieldId === 'runtime.workState')
        && mutation.payload.source === 'daemon'
        && mutation.payload.deliveryClass === 'durable_required'
        && mutation.mutationId === mutation.payload.mutationId
        && mutation.dependsOn === undefined
        && mutation.paused === undefined;
    const admittedTranscriptMessage = mutation.kind === 'transcript_message_append'
        && mutation.payload.sessionId === expectedSessionId
        && mutation.mutationId === mutation.payload.mutationId
        && mutation.dependsOn === undefined
        && mutation.paused === undefined;
    if (mutation.kind === 'daemon_session_stop_hold' || admittedExactTurnEnd || admittedTurnBegin || admittedDaemonField || admittedTranscriptMessage) return parsed;

    const record = isRecord(value) ? value : null;
    return {
        mutations: [],
        deadLetters: [createDeadLetterEntry({
            sessionId: expectedSessionId,
            kind: mutation.kind,
            reason: 'invalid_daemon_custody_mutation',
            mutationId: typeof record?.mutationId === 'string' ? record.mutationId : mutation.mutationId,
            attempts: mutation.attempts,
            createdAt: mutation.createdAt,
            ...(typeof mutation.firstFailedAt === 'number' ? { firstFailedAt: mutation.firstFailedAt } : {}),
            ...(mutation.lastAttempt ? { lastAttempt: mutation.lastAttempt } : {}),
            payload: record?.payload ?? value,
        })],
    };
}

export async function loadSessionClientDurableMutationOutbox(
    sessionId: string,
    context?: SessionClientDurableMutationPersistenceContext,
    onHistoryMigrationRequired?: () => void,
): Promise<QueuedSessionClientDurableMutation[]> {
    const queuePath = context?.paths.queuePath ?? resolveSessionClientDurableMutationOutboxPath(sessionId);
    const regular = await loadSessionMutationOutboxFile(sessionId, queuePath, context);
    if (context?.custody === 'daemon') return regular;
    let mutationOrder: readonly string[] = [];
    const history = await loadSessionMutationOutboxFile(
        sessionId,
        resolveRecoveredHistoryJournalPath(queuePath),
        context,
        (order) => { mutationOrder = order; },
    );
    if (regular.some(isRecoveredHistoryMutation)) onHistoryMigrationRequired?.();
    const positions = new Map(mutationOrder.map((id, index) => [id, index]));
    if (context && (history.length === 0 || mutationOrder.length > 0)) {
        context.recoveredHistory.persisted = { rows: history, positions };
    }
    if (mutationOrder.length === 0) return [...regular, ...history];

    // The older writer can drain or append ordinary rows while history is protected.
    // Keep the relative order of every surviving row from the shared snapshot.
    return [...regular, ...history].sort((left, right) => (
        (positions.get(left.mutationId) ?? mutationOrder.length)
        - (positions.get(right.mutationId) ?? mutationOrder.length)
    ));
}

async function loadSessionMutationOutboxFile(
    sessionId: string,
    filePath: string,
    context: SessionClientDurableMutationPersistenceContext | undefined,
    onReadOrder?: (order: readonly string[]) => void,
): Promise<QueuedSessionClientDurableMutation[]> {
    const fileContents = await readSessionMutationFile(filePath);
    if (fileContents === null) return [];
    let parsed: unknown;
    try {
        parsed = JSON.parse(fileContents) as unknown;
    } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        // Quarantine an unreadable partition through the same path as an invalid envelope.
        parsed = fileContents;
    }
    if (!isRecord(parsed) || parsed.v !== 1 || !Array.isArray(parsed.mutations)) {
        const deadLetters = [createDeadLetterEntry({
            sessionId,
            kind: 'outbox_file',
            reason: 'invalid_outbox_file',
            payload: parsed,
        })];
        await appendSessionClientDurableMutationDeadLetters(sessionId, deadLetters, context);
        await saveSessionMutationOutboxFile(filePath, []);
        return [];
    }
    const mutationOrder = onReadOrder && Array.isArray(parsed.mutationOrder)
        ? parsed.mutationOrder.filter((id): id is string => typeof id === 'string')
        : undefined;
    if (mutationOrder) onReadOrder?.(mutationOrder);

    const mutations: QueuedSessionClientDurableMutation[] = [];
    const deadLetters: SessionClientDurableMutationDeadLetterEntry[] = [];
    for (const rawMutation of parsed.mutations) {
        const parsedMutation = context?.parseQueuedMutation(rawMutation, sessionId, true)
            ?? parseQueuedSessionClientDurableMutation(rawMutation, sessionId, true);
        mutations.push(...parsedMutation.mutations);
        deadLetters.push(...parsedMutation.deadLetters);
    }
    if (deadLetters.length > 0) {
        await appendSessionClientDurableMutationDeadLetters(sessionId, deadLetters, context);
        await saveSessionMutationOutboxFile(filePath, mutations, mutationOrder);
    }
    return mutations;
}

async function unlinkIfExists(filePath: string): Promise<void> {
    await unlink(filePath).catch((error) => {
        const err = error as NodeJS.ErrnoException;
        if (err?.code !== 'ENOENT') throw error;
    });
}

export async function saveSessionClientDurableMutationOutbox(
    sessionId: string,
    mutations: readonly QueuedSessionClientDurableMutation[],
    context?: SessionClientDurableMutationPersistenceContext,
): Promise<void> {
    const queuePath = context?.paths.queuePath ?? resolveSessionClientDurableMutationOutboxPath(sessionId);
    if (context?.custody === 'daemon') {
        await saveSessionMutationOutboxFile(queuePath, mutations);
        return;
    }
    const regular: QueuedSessionClientDurableMutation[] = [];
    const history: QueuedSessionClientDurableMutation[] = [];
    for (const mutation of mutations) {
        (isRecoveredHistoryMutation(mutation) ? history : regular).push(mutation);
    }
    const persistedHistory = context?.recoveredHistory.persisted;
    if (!persistedHistory || !recoveredHistoryStillRepresentsQueue(persistedHistory, history, mutations)) {
        const mutationOrder = history.length > 0 ? mutations.map(({ mutationId }) => mutationId) : [];
        // Preserve custody across an interrupted move out of the filename read by released CLIs.
        await saveSessionMutationOutboxFile(
            resolveRecoveredHistoryJournalPath(queuePath),
            history,
            history.length > 0 ? mutationOrder : undefined,
        );
        if (context) {
            context.recoveredHistory.persisted = {
                rows: history,
                positions: new Map(mutationOrder.map((id, index) => [id, index])),
            };
        }
    }
    await saveSessionMutationOutboxFile(queuePath, regular);
}

function recoveredHistoryStillRepresentsQueue(
    persisted: PersistedRecoveredHistory,
    history: readonly QueuedSessionClientDurableMutation[],
    mutations: readonly QueuedSessionClientDurableMutation[],
): boolean {
    if (persisted.rows.length !== history.length || history.some((row, index) => persisted.rows[index] !== row)) {
        return false;
    }
    if (history.length === 0) return true;

    // The loader already ignores removed IDs and appends new ordinary rows in their file order.
    // Update the historical partition only when the saved order would restore a different queue.
    let lastPosition = -1;
    for (const { mutationId } of mutations) {
        const position = persisted.positions.get(mutationId) ?? Number.POSITIVE_INFINITY;
        if (position < lastPosition) return false;
        lastPosition = position;
    }
    return true;
}

async function saveSessionMutationOutboxFile(
    filePath: string,
    mutations: readonly QueuedSessionClientDurableMutation[],
    mutationOrder?: readonly string[],
): Promise<void> {
    if (mutations.length === 0) {
        await unlinkIfExists(filePath);
        return;
    }
    await writeJsonAtomic(filePath, {
        v: 1,
        mutations,
        ...(mutationOrder ? { mutationOrder } : {}),
    } satisfies SessionClientDurableMutationOutboxFileV1 & { mutationOrder?: readonly string[] });
}

async function loadDeadLetterFile(filePath: string): Promise<SessionClientDurableMutationDeadLetterEntry[]> {
    const fileContents = await readSessionMutationFile(filePath);
    if (fileContents === null) return [];
    try {
        const parsed = JSON.parse(fileContents) as unknown;
        if (!isRecord(parsed) || parsed.v !== 1 || !Array.isArray(parsed.entries)) return [];
        return parsed.entries.filter((entry): entry is SessionClientDurableMutationDeadLetterEntry => (
            isRecord(entry) && entry.v === 1
        ));
    } catch {
        return [];
    }
}

function readLegacyAuthoritativeDeadLetterMutation(
    entry: SessionClientDurableMutationDeadLetterEntry,
    sessionId: string,
): QueuedSessionClientDurableMutation | null {
    const summary = entry.payloadSummary;
    if (!summary) return null;
    const recoveredSessionId = typeof summary.sessionId === 'string' && summary.sessionId.trim().length > 0
        ? summary.sessionId
        : sessionId;
    const mutationId = typeof entry.mutationId === 'string' && entry.mutationId.trim().length > 0
        ? entry.mutationId
        : typeof summary.mutationId === 'string' && summary.mutationId.trim().length > 0
            ? summary.mutationId
            : null;
    if (!mutationId) return null;
    const createdAt = typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)
        ? entry.createdAt
        : entry.deadLetteredAt;
    const attempts = typeof entry.attempts === 'number' && Number.isFinite(entry.attempts)
        ? Math.max(0, Math.trunc(entry.attempts))
        : 0;

    if (entry.kind === 'session_end') {
        return {
            kind: 'session_end',
            mutationId,
            payload: {
                v: 1,
                sessionId: recoveredSessionId,
                mutationId,
                source: 'session_end',
                observedAt: createdAt,
            },
            createdAt,
            attempts,
            nextAttemptAt: 0,
        };
    }
    if (
        entry.kind !== 'session_turn_mutation'
        || !['complete', 'fail', 'cancel', 'end_session'].includes(String(summary.action ?? ''))
    ) {
        return null;
    }
    return {
        kind: 'session_turn_mutation',
        mutationId,
        payload: {
            v: 1,
            sessionId: recoveredSessionId,
            mutationId,
            action: 'end_session',
            observedAt: createdAt,
        },
        createdAt,
        attempts,
        nextAttemptAt: 0,
    };
}

function readRecoverableAuthoritativeDeadLetterMutation(
    entry: SessionClientDurableMutationDeadLetterEntry,
    sessionId: string,
    context?: SessionClientDurableMutationPersistenceContext,
): QueuedSessionClientDurableMutation | null {
    if (!isRecoverableSessionClientDurableMutationDeadLetter(entry)) return null;
    const record = entry as unknown as Record<string, unknown>;
    const rawMutation = record.queuedMutation ?? record.mutation ?? (
        record.payload
            ? {
                kind: entry.kind,
                mutationId: entry.mutationId,
                payload: record.payload,
                createdAt: entry.createdAt,
                attempts: entry.attempts,
                nextAttemptAt: 0,
            }
            : null
    );
    if (rawMutation) {
        const parsed = context?.parseQueuedMutation(rawMutation, sessionId, true)
            ?? parseQueuedSessionClientDurableMutation(rawMutation, sessionId, true);
        const mutation = parsed.mutations[0];
        if (mutation && isAuthoritativeSessionClientDurableMutation(mutation)) {
            return { ...mutation, nextAttemptAt: 0 } as QueuedSessionClientDurableMutation;
        }
    }
    const legacy = readLegacyAuthoritativeDeadLetterMutation(entry, sessionId);
    if (!legacy || !context) return legacy;
    const readmitted = context.parseQueuedMutation(legacy, sessionId, true);
    const mutation = readmitted.mutations[0];
    return mutation && isAuthoritativeSessionClientDurableMutation(mutation) ? mutation : null;
}

export async function recoverAuthoritativeSessionClientDurableMutationDeadLetters(
    sessionId: string,
    limit = 100,
    context?: SessionClientDurableMutationPersistenceContext,
): Promise<QueuedSessionClientDurableMutation[]> {
    const filePath = context?.paths.deadLetterPath ?? resolveSessionClientDurableMutationDeadLetterPath(sessionId);
    const existing = await loadDeadLetterFile(filePath);
    if (existing.length === 0) return [];
    const recovered: QueuedSessionClientDurableMutation[] = [];
    for (const entry of existing) {
        if (recovered.length >= limit) break;
        const mutation = readRecoverableAuthoritativeDeadLetterMutation(entry, sessionId, context);
        if (!mutation) continue;
        recovered.push(mutation);
    }
    return recovered;
}

export async function markAuthoritativeSessionClientDurableMutationDeadLettersRecovered(
    sessionId: string,
    mutationIds: readonly string[],
    context?: SessionClientDurableMutationPersistenceContext,
): Promise<void> {
    if (mutationIds.length === 0) return;
    const filePath = context?.paths.deadLetterPath ?? resolveSessionClientDurableMutationDeadLetterPath(sessionId);
    const existing = await loadDeadLetterFile(filePath);
    if (existing.length === 0) return;
    const recoveredMutationIds = new Set(mutationIds);
    const recoveryAttemptedAt = Date.now();
    let changed = false;
    const updated = existing.map((entry) => {
        if (
            typeof entry.recoveryAttemptedAt === 'number'
            || !entry.mutationId
            || !recoveredMutationIds.has(entry.mutationId)
        ) {
            return entry;
        }
        const mutation = readRecoverableAuthoritativeDeadLetterMutation(entry, sessionId, context);
        if (!mutation) return entry;
        changed = true;
        return { ...entry, recoveryAttemptedAt };
    });
    if (changed) await writeJsonAtomic(filePath, { v: 1, entries: updated });
}

export async function loadSessionClientDurableMutationDeadLetters(
    sessionId: string,
    context?: SessionClientDurableMutationPersistenceContext,
): Promise<SessionClientDurableMutationDeadLetterEntry[]> {
    const entries = await loadDeadLetterFile(
        context?.paths.deadLetterPath ?? resolveSessionClientDurableMutationDeadLetterPath(sessionId),
    );
    if (entries.length === 0) return [];
    const referencedPrerequisites = await loadReferencedPrerequisiteMutationIds(sessionId, context);
    const retained = retainDeadLettersForQueuedPrerequisites({
        entries,
        referencedPrerequisiteMutationIds: referencedPrerequisites.mutationIds,
        ordinaryCap: resolveDeadLetterMaxEntries(context?.env),
        referencedOverflowCount: referencedPrerequisites.overflowCount,
    });
    return [...retained.entries];
}

export async function appendSessionClientDurableMutationDeadLetters(
    sessionId: string,
    entries: readonly SessionClientDurableMutationDeadLetterEntry[],
    context?: SessionClientDurableMutationPersistenceContext,
): Promise<Readonly<{
    cappedDeadLetterCount: number;
    referencedRetainedEntryCount: number;
    prunedEntryCount: number;
    referencedPrerequisiteOverflowCount: number;
}>> {
    if (entries.length === 0) {
        return {
            cappedDeadLetterCount: 0,
            referencedRetainedEntryCount: 0,
            prunedEntryCount: 0,
            referencedPrerequisiteOverflowCount: 0,
        };
    }
    const filePath = context?.paths.deadLetterPath ?? resolveSessionClientDurableMutationDeadLetterPath(sessionId);
    const existing = await loadDeadLetterFile(filePath);
    const seenIdentities = new Set<string>();
    const mergedEntries = [...existing, ...entries].filter((entry) => {
        const identity = resolveSessionClientDurableMutationDeadLetterIdentity(entry);
        if (identity === null) return true;
        if (seenIdentities.has(identity)) return false;
        seenIdentities.add(identity);
        return true;
    });
    const maxEntries = resolveDeadLetterMaxEntries(context?.env);
    const referencedPrerequisites = await loadReferencedPrerequisiteMutationIds(sessionId, context);
    const retained = retainDeadLettersForQueuedPrerequisites({
        entries: mergedEntries,
        referencedPrerequisiteMutationIds: referencedPrerequisites.mutationIds,
        ordinaryCap: maxEntries,
        referencedOverflowCount: referencedPrerequisites.overflowCount,
    });
    await writeJsonAtomic(filePath, {
        v: 1,
        entries: retained.entries,
    } satisfies SessionClientDurableMutationDeadLetterFileV1);
    return {
        cappedDeadLetterCount: retained.cappedDeadLetterCount,
        referencedRetainedEntryCount: retained.referencedRetainedEntryCount,
        prunedEntryCount: retained.prunedEntryCount,
        referencedPrerequisiteOverflowCount: retained.referencedPrerequisiteOverflowCount,
    };
}

export function createSessionClientDurableMutationDeadLetterEntry(params: Readonly<{
    sessionId: string;
    mutation: QueuedSessionClientDurableMutation;
    reason: string;
    diagnostic?: Record<string, unknown>;
}>): SessionClientDurableMutationDeadLetterEntry {
    return createDeadLetterEntry({
        sessionId: params.sessionId,
        kind: params.mutation.kind,
        reason: params.reason,
        mutationId: params.mutation.mutationId,
        attempts: params.mutation.attempts,
        createdAt: params.mutation.createdAt,
        ...(typeof params.mutation.firstFailedAt === 'number'
            ? { firstFailedAt: params.mutation.firstFailedAt }
            : {}),
        ...(params.mutation.lastAttempt ? { lastAttempt: params.mutation.lastAttempt } : {}),
        diagnostic: params.diagnostic,
        payload: params.mutation.payload,
        ...(isAuthoritativeSessionClientDurableMutation(params.mutation)
            || (params.mutation.kind === 'registered_session_state_field' && params.reason === 'metadata_tuple_conflict')
            ? { queuedMutation: params.mutation }
            : {}),
    });
}
