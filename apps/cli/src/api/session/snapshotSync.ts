import { readSessionProjectKeyProjection } from '@/session/metadata/readSessionProjectKeyProjection';
import type { AgentState, Metadata } from '../types';
import type { StoredCredentials } from '@/persistence';
import { decodeBase64, decrypt } from '../encryption';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION } from '@happier-dev/protocol/sessions/control/contract';
import { isDeepStrictEqual } from 'node:util';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { projectAccountEncryptionIdentity, sameAccountEncryptionIdentity, type AccountEncryptionIdentity } from '@happier-dev/sync-client';
import { tryParseJsonRecord } from '@/utils/tryParseJsonRecord';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { AccountEncryptionCurrentnessResponse, V2SessionByIdResponse } from '@happier-dev/protocol';
import {
    readSessionMetadataLayoutVersion,
    tryReadApiSessionMetadataForLayout,
} from '@/session/metadata/sessionMetadataLayout';
import {
    readSessionMetadataEnvelopeTupleSnapshot,
    readSessionMetadataSharedEditorTupleSnapshot,
    readSessionKeyRuntimeTupleSnapshot,
    type SessionMetadataEnvelopeTupleSnapshot,
    type SessionMetadataSharedEditorSnapshot,
} from '@/session/metadata/updateSessionMetadataWithRetry';
import { readKnownPendingQueueState, readPendingExecutionRunIds, type KnownPendingQueueState } from './pendingQueueState';
import { resolveSessionSnapshotRequestCoalescingReason, type SessionSnapshotRefreshReason } from './sessionSnapshotRefreshReason';
import {
    readLatestTurnStatusSnapshot,
    type LatestTurnStatusSnapshot,
} from './sessionTurnStatusSnapshot';
import type { SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionEncryptionContext';
import { TranscriptOpenedAgentStateV1Schema, TranscriptOpenedSharedMetadataV1Schema } from '@happier-dev/protocol/actions/specs/session/persistedTranscript';
import { projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { TranscriptOpenedAgentStateV1, TranscriptOpenedSharedMetadataV1 } from '@happier-dev/protocol';

export type OpenedSessionStateVersions = Readonly<{ agentStateVersion: number; sharedMetadataVersion: number }>;
export type OpenedSessionStateSnapshot = Readonly<{
    agentState: TranscriptOpenedAgentStateV1 | null;
    sharedMetadata: TranscriptOpenedSharedMetadataV1 | null;
}>;

/** Follow's opened read projection consumes the same layout-aware snapshot owner. */
export async function fetchOpenedSessionStateFromServer(
    opts: Parameters<typeof fetchSessionSnapshotUpdateFromServer>[0],
): Promise<OpenedSessionStateSnapshot> {
    const update = await fetchSessionSnapshotUpdateFromServer(opts);
    if (!update) return { agentState: null, sharedMetadata: null };
    const state = opts.metadataAuthority === 'shared_editor' ? null : update.metadataTuple
        ? { version: update.metadataTuple.agentStateVersion, value: update.metadataTuple.value.agentState }
        : update.agentState
            ? { version: update.agentState.agentStateVersion, value: update.agentState.agentState }
            : null;
    const tuple = update.metadataTuple ?? update.sharedMetadataTuple;
    const shared = tuple
        ? { version: tuple.metadataVersion, value: tuple.value.sharedMetadata }
        : update.metadata
            ? { version: update.metadata.metadataVersion, value: projectSessionSharedMetadataV1({ metadata: update.metadata.metadata }) }
            : null;
    return {
        agentState: state && state.version > opts.currentAgentStateVersion ? TranscriptOpenedAgentStateV1Schema.parse(state) : null,
        sharedMetadata: shared && shared.version > opts.currentMetadataVersion ? TranscriptOpenedSharedMetadataV1Schema.parse(shared) : null,
    };
}

export function shouldSyncSessionSnapshotOnConnect(opts: { metadataVersion: number; agentStateVersion: number }): boolean {
    return opts.metadataVersion < 0 || opts.agentStateVersion < 0;
}

type RawSessionSnapshot = Awaited<ReturnType<typeof fetchSessionByIdCompat>>;

type SessionOwnerTupleReadBasis = Readonly<{
    sessionId: string;
    encryptionMode: NonNullable<RawSessionSnapshot>['encryptionMode'];
    dataEncryptionKey: NonNullable<RawSessionSnapshot>['dataEncryptionKey'];
    credentials: StoredCredentials;
    accountIdentity: AccountEncryptionIdentity;
}>;

export type AppliedSessionOwnerTuple = Readonly<{
    basis: SessionOwnerTupleReadBasis;
    snapshot: SessionMetadataEnvelopeTupleSnapshot;
}>;

export function readSessionOwnerTupleBasis(
    raw: Pick<NonNullable<RawSessionSnapshot>, 'id' | 'encryptionMode' | 'dataEncryptionKey'
        | 'effectiveAccess' | 'share' | 'metadataLayoutVersion'>,
    credentials: StoredCredentials,
    currentness: AccountEncryptionCurrentnessResponse,
): SessionOwnerTupleReadBasis | null {
    if (readSessionAccessProjectionRoleV1(raw) !== 'owner') return null;
    return {
        sessionId: raw.id,
        encryptionMode: raw.encryptionMode,
        dataEncryptionKey: raw.dataEncryptionKey,
        credentials,
        accountIdentity: projectAccountEncryptionIdentity(currentness),
    };
}

function canReuseAppliedSessionOwnerTuple(
    raw: NonNullable<RawSessionSnapshot>,
    basis: SessionOwnerTupleReadBasis,
    applied: AppliedSessionOwnerTuple,
): boolean {
    return applied.basis.sessionId === basis.sessionId
        && applied.basis.encryptionMode === basis.encryptionMode
        && applied.basis.dataEncryptionKey === basis.dataEncryptionKey
        && isDeepStrictEqual(applied.basis.credentials, basis.credentials)
        && sameAccountEncryptionIdentity(applied.basis.accountIdentity, basis.accountIdentity)
        && applied.snapshot.metadataVersion === raw.metadataVersion
        && applied.snapshot.agentStateVersion === raw.agentStateVersion
        && applied.snapshot.sharedMetadataCiphertext === raw.metadata
        && isDeepStrictEqual(applied.snapshot.ownerMetadataEnvelope, raw.ownerMetadata)
        && applied.snapshot.agentStateCiphertext === (raw.agentState ?? null);
}

const rawSessionSnapshotInFlight = new Map<string, Promise<RawSessionSnapshot>>();

function rawSessionSnapshotInFlightKey(opts: { token: string; sessionId: string; reason: SessionSnapshotRefreshReason }): string {
    return `${opts.token}\u0000${opts.sessionId}\u0000${resolveSessionSnapshotRequestCoalescingReason(opts.reason)}`;
}

async function fetchRawSessionSnapshotOnce(opts: { token: string; sessionId: string; reason: SessionSnapshotRefreshReason; sessionDetailProof?: Readonly<Record<string, string>> }): Promise<RawSessionSnapshot> {
    const key = rawSessionSnapshotInFlightKey(opts);
    const existing = rawSessionSnapshotInFlight.get(key);
    if (existing) {
        return await existing;
    }

    // This snapshot consumes only shared Session state: the server skips the viewer's personal and the owner's launch facts.
    const promise = fetchSessionByIdCompat({ token: opts.token, sessionId: opts.sessionId, reason: opts.reason,
        sessionDetailProof: opts.sessionDetailProof, projection: SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION });
    rawSessionSnapshotInFlight.set(key, promise);
    try {
        return await promise;
    } finally {
        if (rawSessionSnapshotInFlight.get(key) === promise) {
            rawSessionSnapshotInFlight.delete(key);
        }
    }
}

export async function readSessionWorkflowOriginBinding(opts: { token: string; sessionId: string }): Promise<boolean | undefined> {
    const snapshot = await fetchRawSessionSnapshotOnce({ ...opts, reason: 'connect' });
    return snapshot?.workflowOriginBound;
}

export async function fetchSessionSnapshotUpdateFromServer(opts: {
    token: string;
    sessionId: string;
    sessionDetailProof?: Readonly<Record<string, string>>;
    credentials?: StoredCredentials | null;
    /**
     * Owner is the default. A `shared_editor` client holds no Account content
     * key, so it reads the layout-1 shared projection instead of the owner
     * tuple and never receives owner metadata or full Agent state. A caller
     * with admitted `session_key` custody can open the Session-key fields Home
     * served, while the Account owner envelope stays sealed.
     */
    metadataAuthority?: 'owner' | 'shared_editor' | 'session_key';
    /**
     * Currentness for the owner Account opener. Session-key readers supply null.
     */
    accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse | null;
    appliedOwnerTuple?: AppliedSessionOwnerTuple;
    currentMetadataLayoutVersion?: number;
    currentMetadataVersion: number;
    currentAgentStateVersion: number;
    currentMetadata?: Metadata | null;
    currentAgentState?: AgentState | null;
    reason: SessionSnapshotRefreshReason;
} & SessionStoredContentCryptoContext): Promise<{
    archivedAt?: number | null;
    acceptedTeamCredentialBinding?: { binding: NonNullable<RawSessionSnapshot>['acceptedTeamCredentialBinding']; metadataVersion: number };
    projectKey?: V2SessionByIdResponse['session']['projectKey'];
    organization?: Pick<V2SessionByIdResponse['session'], 'manager' | 'origin'>;
    metadataLayoutVersion?: number;
    metadataTuple?: SessionMetadataEnvelopeTupleSnapshot;
    ownerTupleBasis?: SessionOwnerTupleReadBasis;
    sharedMetadataTuple?: SessionMetadataSharedEditorSnapshot;
    metadata?: { metadata: Metadata | null; metadataVersion: number };
    agentState?: { agentState: AgentState | null; agentStateVersion: number };
    pendingQueueState?: KnownPendingQueueState;
    pendingExecutionRunIds?: readonly string[];
    latestTurnStatus?: LatestTurnStatusSnapshot;
    latestTurnStatusObservedAt?: number;
} | null> {
    const raw = await fetchRawSessionSnapshotOnce({ token: opts.token, sessionId: opts.sessionId, reason: opts.reason, sessionDetailProof: opts.sessionDetailProof });
    if (!raw) return null;

    const sessionEncryptionMode: 'e2ee' | 'plain' =
        (raw as any)?.encryptionMode === 'plain' ? 'plain' : 'e2ee';

    const out: {
        archivedAt?: number | null;
        acceptedTeamCredentialBinding?: { binding: NonNullable<RawSessionSnapshot>['acceptedTeamCredentialBinding']; metadataVersion: number };
        projectKey?: V2SessionByIdResponse['session']['projectKey'];
        organization?: Pick<V2SessionByIdResponse['session'], 'manager' | 'origin'>;
        metadataLayoutVersion?: number;
        metadataTuple?: SessionMetadataEnvelopeTupleSnapshot;
        ownerTupleBasis?: SessionOwnerTupleReadBasis;
        sharedMetadataTuple?: SessionMetadataSharedEditorSnapshot;
        metadata?: { metadata: Metadata | null; metadataVersion: number };
        agentState?: { agentState: AgentState | null; agentStateVersion: number };
        pendingQueueState?: KnownPendingQueueState;
        pendingExecutionRunIds?: readonly string[];
        latestTurnStatus?: LatestTurnStatusSnapshot;
        latestTurnStatusObservedAt?: number;
    } = {};
    if (raw.archivedAt !== undefined) out.archivedAt = raw.archivedAt;
    out.projectKey = readSessionProjectKeyProjection(raw);
    if (opts.sessionDetailProof && raw.acceptedTeamCredentialBinding !== undefined) {
        out.acceptedTeamCredentialBinding = { binding: raw.acceptedTeamCredentialBinding, metadataVersion: raw.metadataVersion };
    }
    out.organization = {
        ...(raw.manager ? { manager: raw.manager } : {}),
        ...(raw.origin ? { origin: raw.origin } : {}),
    };

    const pendingQueueState = readKnownPendingQueueState(raw);
    if (pendingQueueState) {
        out.pendingQueueState = pendingQueueState;
    }
    const pendingExecutionRunIds = readPendingExecutionRunIds(raw);
    if (pendingExecutionRunIds) {
        out.pendingExecutionRunIds = pendingExecutionRunIds;
    }

    const latestTurnStatus = readLatestTurnStatusSnapshot((raw as { latestTurnStatus?: unknown } | null)?.latestTurnStatus);
    if (latestTurnStatus !== undefined) {
        out.latestTurnStatus = latestTurnStatus;
        const observedAt = (raw as { latestTurnStatusObservedAt?: unknown }).latestTurnStatusObservedAt;
        if (typeof observedAt === 'number' && Number.isFinite(observedAt) && observedAt >= 0) {
            out.latestTurnStatusObservedAt = Math.trunc(observedAt);
        }
    }

    const nextMetadataLayoutVersion = readSessionMetadataLayoutVersion(raw.metadataLayoutVersion);
    const currentMetadataLayoutVersion = readSessionMetadataLayoutVersion(opts.currentMetadataLayoutVersion);
    if (currentMetadataLayoutVersion < 0) {
        return out;
    }
    if (
        nextMetadataLayoutVersion !== 0
        && nextMetadataLayoutVersion !== SESSION_METADATA_LAYOUT_VERSION_V1
    ) {
        return out;
    }
    const metadataLayoutComparison =
        nextMetadataLayoutVersion - currentMetadataLayoutVersion;
    if (metadataLayoutComparison < 0) {
        return out;
    }

    if (nextMetadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1) {
        if (opts.metadataAuthority === 'shared_editor') {
            out.metadataLayoutVersion = SESSION_METADATA_LAYOUT_VERSION_V1;
            out.sharedMetadataTuple = readSessionMetadataSharedEditorTupleSnapshot({
                rawSession: raw,
                ...(opts.mode === 'plain'
                    ? { mode: 'plain' as const, ctx: null }
                    : { mode: 'e2ee' as const, ctx: opts.ctx }),
            });
            return out;
        }
        if (opts.metadataAuthority === 'session_key') {
            out.metadataLayoutVersion = SESSION_METADATA_LAYOUT_VERSION_V1;
            out.metadataTuple = readSessionKeyRuntimeTupleSnapshot({ rawSession: raw, ...opts });
            return out;
        }
        if (
            !opts.credentials
            || opts.credentials.token !== opts.token
            || !opts.accountEncryptionCurrentness
        ) {
            throw Object.assign(
                new Error('Owner session credentials are unavailable'),
                {
                    code: 'metadata_privacy_upgrade_required',
                    retryable: false,
                },
            );
        }
        out.metadataLayoutVersion = SESSION_METADATA_LAYOUT_VERSION_V1;
        const basis = readSessionOwnerTupleBasis(raw, opts.credentials, opts.accountEncryptionCurrentness);
        const applied = opts.appliedOwnerTuple;
        if (basis?.sessionId === opts.sessionId && applied
            && opts.currentMetadataLayoutVersion === applied.snapshot.metadataLayoutVersion
            && opts.currentMetadataVersion === applied.snapshot.metadataVersion
            && opts.currentAgentStateVersion === applied.snapshot.agentStateVersion
            && canReuseAppliedSessionOwnerTuple(raw, basis, applied)) {
            return out;
        }
        out.metadataTuple = await readSessionMetadataEnvelopeTupleSnapshot({
            credentials: opts.credentials,
            rawSession: raw,
            accountEncryptionCurrentness: opts.accountEncryptionCurrentness,
        });
        if (basis?.sessionId === opts.sessionId) out.ownerTupleBasis = basis;
        return out;
    }

    // Sync metadata if it is newer than our local view.
    const nextMetadataVersion = typeof raw.metadataVersion === 'number' ? raw.metadataVersion : null;
    const rawMetadata = typeof raw.metadata === 'string' ? raw.metadata : null;
    if (
        rawMetadata
        && nextMetadataVersion !== null
        && (
            metadataLayoutComparison > 0
            || nextMetadataVersion >= opts.currentMetadataVersion
        )
    ) {
        const nextMetadata: Metadata | null | undefined = (() => {
            if (sessionEncryptionMode === 'plain') {
                const parsed = tryParseJsonRecord(rawMetadata);
                if (!parsed) return undefined;
                return tryReadApiSessionMetadataForLayout(
                    parsed,
                    nextMetadataLayoutVersion,
                );
            }
            if (opts.mode !== 'e2ee') return undefined;
            try {
                const decrypted = decrypt(
                    opts.ctx.encryptionKey,
                    opts.ctx.encryptionVariant,
                    decodeBase64(rawMetadata),
                );
                return tryReadApiSessionMetadataForLayout(
                    decrypted,
                    nextMetadataLayoutVersion,
                );
            } catch {
                return undefined;
            }
        })();
        if (
            nextMetadata !== undefined &&
            (
                metadataLayoutComparison > 0 ||
                opts.currentMetadataVersion < 0 ||
                nextMetadataVersion > opts.currentMetadataVersion ||
                !isDeepStrictEqual(nextMetadata, opts.currentMetadata ?? null)
            )
        ) {
            out.metadata = { metadata: nextMetadata, metadataVersion: nextMetadataVersion };
            out.metadataLayoutVersion = nextMetadataLayoutVersion;
        }
    }

    // Sync agent state if it is newer than our local view.
    const nextAgentStateVersion = typeof raw.agentStateVersion === 'number' ? raw.agentStateVersion : null;
    const rawAgentState = typeof raw.agentState === 'string' ? raw.agentState : null;
    if (
        nextAgentStateVersion !== null
        && (
            metadataLayoutComparison > 0
            || nextAgentStateVersion >= opts.currentAgentStateVersion
        )
    ) {
        const nextAgentState: AgentState | null | undefined = (() => {
            if (!rawAgentState) return null;
            if (sessionEncryptionMode === 'plain') {
                const parsed = tryParseJsonRecord(rawAgentState);
                return parsed ? (parsed as unknown as AgentState) : undefined;
            }
            if (opts.mode !== 'e2ee') return undefined;
            try {
                return decrypt(
                    opts.ctx.encryptionKey,
                    opts.ctx.encryptionVariant,
                    decodeBase64(rawAgentState),
                ) as AgentState;
            } catch {
                return undefined;
            }
        })();
        if (
            nextAgentState !== undefined &&
            (
                metadataLayoutComparison > 0 ||
                opts.currentAgentStateVersion < 0 ||
                nextAgentStateVersion > opts.currentAgentStateVersion ||
                !isDeepStrictEqual(nextAgentState, opts.currentAgentState ?? null)
            )
        ) {
            out.agentState = { agentState: nextAgentState, agentStateVersion: nextAgentStateVersion };
        }
    }

    return out;
}
