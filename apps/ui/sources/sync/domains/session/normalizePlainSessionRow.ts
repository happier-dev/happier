import { projectComposerOptionsInputV1 } from '@happier-dev/protocol/embed/embedSessionOptionsV1';
import type { V2SessionRecord } from '@happier-dev/protocol/sessions/control/contract';
import { StoredSessionSharedMetadataV1Schema, validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { parseSessionRuntimeActivityProjectionFields } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';

import { normalizeSessionAccessProjection } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionListCacheEntryV1 } from '@/sync/domains/state/warmCachePersistence';
import { resolveSessionRuntimePresenceFields } from './attention/runtimePresentation';
import type { SessionContentAvailability } from './encryptedContentAvailability';
import type { SessionListRenderableSession } from './listing/sessionListRenderable';
import { parsePlainSessionAgentState, parsePlainSessionMetadata, readSessionMetadataLayoutVersion } from './parsePlainSessionPayload';
import { preserveSessionRuntimeLocalMetadata } from './preserveSessionRuntimeLocalMetadata';
import {
    buildSessionOwnerMetadataUnavailableShell,
    projectSessionLayout1OwnerMetadata,
    type SessionLayout1OwnerMetadataRead,
} from './projectSessionLayout1OwnerMetadata';
import { SESSION_OWNER_METADATA_PROJECTION } from './readSessionOwnerMetadataView';
import { readRollbackEligibleTurnStarts } from './rollback/rollbackEligibleTurnStarts';

export type HydratedSession = Omit<Session, 'presence'> & {
    presence?: Session['presence'];
    metadataUnavailable?: boolean;
};

export function normalizeAccessLevel(accessLevel: unknown): 'view' | 'edit' | 'admin' | undefined {
    return accessLevel === 'view' || accessLevel === 'edit' || accessLevel === 'admin' ? accessLevel : undefined;
}

function normalizeLastViewedSessionSeq(value: number | null | undefined): number | null {
    return normalizeSessionListSeq(value);
}

export function normalizeSessionListSeq(value: number | null | undefined): number | null {
    return typeof value === 'number' && Number.isFinite(value)
        ? Math.max(0, Math.trunc(value))
        : null;
}

function normalizeSessionListTimestamp(value: number | null | undefined): number | null {
    return typeof value === 'number' && Number.isFinite(value)
        ? Math.max(0, Math.trunc(value))
        : null;
}

function readCompleteRuntimeActivityProjection(
    value: unknown,
): Partial<Pick<
    SessionListRenderableSession,
    'runtimeActivityState'
    | 'runtimeActivityActiveCount'
    | 'runtimeActivityScheduledWake'
    | 'runtimeActivityObservedAt'
    | 'runtimeActivityRevision'
>> {
    const parsed = parseSessionRuntimeActivityProjectionFields(value);
    if (parsed.kind !== 'valid') return {};
    return {
        runtimeActivityState: parsed.projection.state,
        runtimeActivityActiveCount: parsed.projection.activeCount,
        runtimeActivityScheduledWake: parsed.projection.scheduledWake,
        runtimeActivityObservedAt: parsed.projection.observedAt,
        runtimeActivityRevision: parsed.projection.revision,
    };
}

export function buildHydratedSessionFromRowState(params: {
    row: V2SessionRecord;
    encryptionMode: 'e2ee' | 'plain';
    metadata: Session['metadata'];
    agentState: Session['agentState'];
    ownerMetadataView?: Session['ownerMetadataView'];
    ownerMetadataProjection?: Session[typeof SESSION_OWNER_METADATA_PROJECTION];
    composerOptionsInput?: Session['composerOptionsInput'];
    cachedEntry?: SessionListCacheEntryV1;
    serverId?: string | null;
    encryptedContentAvailability?: SessionContentAvailability;
}): HydratedSession {
    const { row, cachedEntry } = params;
    const {
        ownerMetadata: _ownerMetadataEnvelope,
        // This title is produced only by the in-process Session store after an authorized read.
        // The HTTP schema preserves additive fields, but a plaintext wire value is not provenance.
        lockedDisplayTitle: _wireLockedDisplayTitle,
        ...sessionRow
    } = row;
    const metadataLayoutVersion = readSessionMetadataLayoutVersion(row.metadataLayoutVersion);
    const mergedMetadata = metadataLayoutVersion === 1
        ? params.metadata
        : preserveSessionRuntimeLocalMetadata(
            cachedEntry
                ? {
                    path: cachedEntry.path,
                    homeDir: cachedEntry.homeDir ?? undefined,
                    host: cachedEntry.host ?? undefined,
                    machineId: cachedEntry.machineId ?? undefined,
                    flavor: cachedEntry.flavor ?? undefined,
                    externalSessionV1: cachedEntry.externalSessionV1 ?? undefined,
                }
                : null,
            params.metadata,
        );

    const access = normalizeSessionAccessProjection(row, { allowLegacy: true });
    const latestTurnStatus = row.latestTurnStatus;
    const latestTurnStatusObservedAt = row.latestTurnStatusObservedAt;
    const runtimePresence = resolveSessionRuntimePresenceFields({
        thinking: row.thinking === true,
        thinkingAt: normalizeSessionListTimestamp(row.thinkingAt) ?? 0,
        ...(latestTurnStatus !== undefined ? { latestTurnStatus } : {}),
        ...(latestTurnStatusObservedAt !== undefined ? { latestTurnStatusObservedAt } : {}),
    });

    return {
        ...sessionRow,
        serverId: typeof params.serverId === 'string' && params.serverId.trim().length > 0
            ? params.serverId.trim()
            : undefined,
        encryptionMode: params.encryptionMode,
        encryptedContentAvailability: params.encryptedContentAvailability
            ?? (params.encryptionMode === 'plain' ? 'ready' : undefined),
        ...(metadataLayoutVersion > 0 ? { metadataLayoutVersion } : {}),
        thinking: runtimePresence.thinking,
        thinkingAt: runtimePresence.thinkingAt,
        metadata: mergedMetadata,
        metadataProjection: undefined,
        ownerMetadataView: metadataLayoutVersion === 0 ? undefined : params.ownerMetadataView ?? null,
        [SESSION_OWNER_METADATA_PROJECTION]: params.ownerMetadataProjection ?? null,
        composerOptionsInput: params.composerOptionsInput ?? (metadataLayoutVersion === 0 && mergedMetadata
            ? projectComposerOptionsInputV1(mergedMetadata) : null),
        agentState: params.agentState,
        agentStateVersion: row.agentStateVersion ?? 0,
        metadataUnavailable: row.metadata != null && mergedMetadata == null,
        access,
        ...('responsibleAccountId' in row ? { responsibleAccountId: row.responsibleAccountId } : {}),
        ...('responsibleAccount' in row ? { responsibleAccount: (row as { responsibleAccount?: unknown }).responsibleAccount as never } : {}),
        accessLevel: normalizeAccessLevel(access?.level),
        canApprovePermissions: access?.capabilities.approveRuntimePermissions,
        ...(latestTurnStatus !== undefined ? { latestTurnStatus } : {}),
        ...(latestTurnStatusObservedAt !== undefined ? { latestTurnStatusObservedAt } : {}),
        lifecycleStateReason: row.lifecycleStateReason,
        ...readCompleteRuntimeActivityProjection(row),
        latestReadyEventSeq: normalizeLastViewedSessionSeq(row.latestReadyEventSeq),
        latestReadyEventAt: normalizeSessionListTimestamp(row.latestReadyEventAt),
        rollbackEligibleTurnStarts: readRollbackEligibleTurnStarts(
            (row as Record<string, unknown>).rollbackEligibleTurnStarts,
        ) ?? null,
        pendingRequestObservedAt: normalizeSessionListTimestamp(row.pendingRequestObservedAt),
    };
}

function readPlainSessionOwnerMetadata(row: V2SessionRecord, accountMode: 'plain'): SessionLayout1OwnerMetadataRead | null {
    if (readSessionMetadataLayoutVersion(row.metadataLayoutVersion) !== 1) return null;
    const access = normalizeSessionAccessProjection(row, { allowLegacy: true });
    if (!access) return { kind: 'unavailable', reason: 'access_unavailable' };
    if (access.role === 'recipient') return { kind: 'recipient' };
    if (!row.ownerMetadata) return { kind: 'unavailable', reason: 'invalid_envelope' };
    const result = validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1({
        accountMode, envelope: row.ownerMetadata,
    });
    if (!result.ok) return { kind: 'unavailable', reason: result.reason };
    if (result.envelope.t !== 'plain') return { kind: 'unavailable', reason: 'account_mode_mismatch' };
    return { kind: 'owner', ownerMetadata: result.envelope.v, ownerMetadataEnvelope: result.envelope };
}

/** Projects an already admitted plain Session row. The engine supplies its Account-authorized owner read. */
export function normalizePlainSessionRow(
    row: V2SessionRecord,
    options: Readonly<{
        serverId?: string | null;
        cachedEntry?: SessionListCacheEntryV1;
    }> & (Readonly<{ accountMode: 'plain' }> | Readonly<{ ownerMetadataRead: SessionLayout1OwnerMetadataRead | null }>),
): HydratedSession {
    const ownerMetadataRead = 'ownerMetadataRead' in options
        ? options.ownerMetadataRead
        : readPlainSessionOwnerMetadata(row, options.accountMode);
    const metadataLayoutVersion = readSessionMetadataLayoutVersion(row.metadataLayoutVersion);
    const metadata = parsePlainSessionMetadata(row.metadata, row.metadataLayoutVersion);
    const sharedMetadata = metadataLayoutVersion === 1
        ? StoredSessionSharedMetadataV1Schema.safeParse(metadata)
        : null;
    const ownerProjection = sharedMetadata?.success && ownerMetadataRead
        ? projectSessionLayout1OwnerMetadata({
            sharedMetadata: sharedMetadata.data,
            ownerMetadataRead,
            metadataVersion: row.metadataVersion,
        })
        : null;
    const isOwner = ownerProjection?.kind === 'owner';
    const readableMetadata = ownerProjection?.kind === 'unavailable'
        ? null
        : metadata;
    const hydratedSession = buildHydratedSessionFromRowState({
        row,
        encryptionMode: 'plain',
        metadata: readableMetadata,
        ownerMetadataView: isOwner ? ownerProjection.ownerMetadataView : null,
        ownerMetadataProjection: isOwner ? ownerProjection : null,
        composerOptionsInput: isOwner ? ownerProjection.composerOptionsInput : null,
        agentState: row.agentState == null
            ? null
            : metadataLayoutVersion === 1
                ? isOwner
                    ? parsePlainSessionAgentState(row.agentState)
                    : null
                : parsePlainSessionAgentState(row.agentState),
        cachedEntry: options.cachedEntry,
        serverId: options.serverId,
    });
    return ownerProjection?.kind === 'unavailable'
        ? buildSessionOwnerMetadataUnavailableShell(hydratedSession, ownerProjection.reason)
        : hydratedSession;
}
