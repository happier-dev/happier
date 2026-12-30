import { SessionLifecycleStateReasonSchema, type SessionLifecycleStateReason } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import { buildExternalSessionAttentionV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { readExternalSessionAttention } from '@/sync/domains/session/external/readExternalSessionAttention';
import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';
import { readSessionAuthoredDisplayV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import type { SessionSemanticDisplayV1, SessionOwnerDisplayV1 } from '@happier-dev/protocol/sessions';
import { readSessionBotV1, readSessionBotFaceV1, areSessionBotFacesEqual, type SessionBotV1, type SessionBotFaceV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import type { Metadata } from '@happier-dev/session-core/state';
import {
    readExternalAgentObservationSessionState,
    type ExternalAgentObservationSnapshotV1,
} from '@happier-dev/agents';
import {
    readExternalSessionLink,
    type ExternalSessionLink,
} from '@/sync/domains/session/external/readExternalSessionLink';
import {
    serializeExternalSessionJsonForComparison,
    serializeExternalSessionSourceForComparison,
} from '@/sync/domains/session/external/serializeExternalSessionSourceForComparison';
import type { SessionListRenderableMetadata } from './sessionListRenderable';
import { readSessionUsageLimitRecoveryFromMetadata } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { SessionTurnProgressV1Schema } from '@happier-dev/protocol/sessions/state/valueSchemas/turnProgress';
import { readSessionWorkspaceLocationFromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';
import { isVoiceConversationCustodySessionMetadata } from '@happier-dev/protocol/voice/sessionBinding';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

export type SessionListRenderableExternalSessionIdentity = Readonly<{
    v: 1;
    agentId: string;
    machineId: string;
    remoteSessionId: string;
    linkedAtMs?: number;
    source: ExternalSessionLink['source'] | NonNullable<SessionOwnerDisplayV1['externalSessionV1']>['source'];
    runtimeDescriptorV1?: ExternalSessionLink['runtimeDescriptorV1'];
    qualifiedIdentity?: ExternalSessionLink['qualifiedIdentity'];
    linkData?: ExternalSessionLink['linkData'];
}>;

export type SessionListRenderableMetadataComparison = Readonly<{
    work?: SessionListRenderableMetadata['work'];
    sessionTurnProgressV1?: SessionListRenderableMetadata['sessionTurnProgressV1'];
    sessionUsageLimitRecoveryV1?: SessionListRenderableMetadata['sessionUsageLimitRecoveryV1'];
    lifecycleState?: string;
    lifecycleStateReason?: SessionLifecycleStateReason;
    projectId?: string | null;
    workspaceId?: string | null;
    sessionWorkspaceLocationV1?: SessionListRenderableMetadata['sessionWorkspaceLocationV1'];
    branch?: string | null;
    bot?: SessionBotV1;
    botFace?: SessionBotFaceV1;
    name: string | undefined;
    summaryText: string | null;
    summaryTextStored?: boolean;
    path: string;
    homeDir: string | null;
    host: string | null;
    machineId: string | null;
    flavor: string | null;
    externalSessionV1: SessionListRenderableExternalSessionIdentity | null;
    externalAgentObservationV1: ExternalAgentObservationSnapshotV1 | null;
    externalSessionAttentionV1?: SessionListRenderableMetadata['externalSessionAttentionV1'];
    readStateV1: Readonly<{
        v: 1;
        sessionSeq: number;
        pendingActivityAt: number;
        updatedAt: number;
    }> | null;
    hiddenSystemSession: boolean;
    systemSessionKind?: 'voice_custody';
    sessionDirectoryV1: SessionListRenderableMetadata['sessionDirectoryV1'];
    terminalControlServiceabilityV1: SessionListRenderableMetadata['terminalControlServiceabilityV1'];
}>;

type SessionListRenderableMetadataComparisonSnapshot = Readonly<{
    work?: SessionListRenderableMetadata['work'];
    sessionTurnProgressV1?: SessionListRenderableMetadata['sessionTurnProgressV1'];
    sessionUsageLimitRecoveryV1?: SessionListRenderableMetadata['sessionUsageLimitRecoveryV1'];
    lifecycleState?: string;
    lifecycleStateReason?: SessionLifecycleStateReason;
    projectId?: string | null;
    workspaceId?: string | null;
    sessionWorkspaceLocationV1?: SessionListRenderableMetadata['sessionWorkspaceLocationV1'];
    branch?: string | null;
    bot?: unknown;
    botFace?: unknown;
    name?: string;
    summaryText: string | null;
    summaryTextStored?: boolean;
    path: string;
    homeDir: string | null;
    host: string | null;
    machineId: string | null;
    flavor: string | null;
    externalSessionV1: SessionListRenderableExternalSessionIdentity | null;
    externalAgentObservationV1?: unknown;
    externalSessionAttentionV1?: unknown;
    readStateV1: unknown;
    hiddenSystemSession: boolean;
    systemSessionKind?: 'voice_custody';
    sessionDirectoryV1?: SessionListRenderableMetadata['sessionDirectoryV1'];
    terminalControlServiceabilityV1?: unknown;
}>;

/** One shared value, so equal rows keep their identity wherever the marker is restated. */
export const MANAGED_SESSION_DIRECTORY_MARKER = Object.freeze({ v: 1 as const, kind: 'managed' as const });

export function areSessionListWorkspaceLocationsEqual(
    previous: SessionListRenderableMetadata['sessionWorkspaceLocationV1'],
    next: SessionListRenderableMetadata['sessionWorkspaceLocationV1'],
): boolean {
    return previous === next || (!previous && !next) || Boolean(previous && next
        && previous.v === next.v && previous.machineId === next.machineId
        && previous.agentPath === next.agentPath && previous.machinePath === next.machinePath);
}

function readExternalSessionRenderableMetadata(
    candidate: SessionListRenderableExternalSessionIdentity | null,
    previous?: SessionListRenderableMetadataComparison['externalSessionV1'],
): SessionListRenderableMetadataComparison['externalSessionV1'] {
    if (!candidate) return null;

    const next = {
        v: 1 as const,
        agentId: candidate.agentId,
        machineId: candidate.machineId,
        remoteSessionId: candidate.remoteSessionId,
        ...(typeof candidate.linkedAtMs === 'number' && Number.isFinite(candidate.linkedAtMs)
            ? { linkedAtMs: candidate.linkedAtMs }
            : {}),
        source: candidate.source,
        ...(candidate.qualifiedIdentity ? { qualifiedIdentity: candidate.qualifiedIdentity } : {}),
        ...(candidate.runtimeDescriptorV1 ? { runtimeDescriptorV1: candidate.runtimeDescriptorV1 } : {}),
        ...(candidate.linkData ? { linkData: candidate.linkData } : {}),
    };

    if (previous && areSessionListRenderableExternalSessionIdentitiesEqual(previous, next)) {
        return previous;
    }

    return next;
}

export function areSessionListRenderableExternalSessionIdentitiesEqual(
    previous: SessionListRenderableExternalSessionIdentity | null | undefined,
    next: SessionListRenderableExternalSessionIdentity | null | undefined,
): boolean {
    if (previous === next) return true;
    if (!previous || !next) return (previous ?? null) === (next ?? null);
    return previous.v === next.v
        && previous.agentId === next.agentId
        && previous.machineId === next.machineId
        && previous.remoteSessionId === next.remoteSessionId
        && previous.linkedAtMs === next.linkedAtMs
        && serializeExternalSessionJsonForComparison(previous.qualifiedIdentity)
            === serializeExternalSessionJsonForComparison(next.qualifiedIdentity)
        && serializeExternalSessionJsonForComparison(previous.runtimeDescriptorV1)
            === serializeExternalSessionJsonForComparison(next.runtimeDescriptorV1)
        && serializeExternalSessionJsonForComparison(previous.linkData)
            === serializeExternalSessionJsonForComparison(next.linkData)
        && serializeExternalSessionSourceForComparison(previous.source)
            === serializeExternalSessionSourceForComparison(next.source);
}

function readStateRenderableMetadata(
    candidate: unknown,
    previous?: SessionListRenderableMetadataComparison['readStateV1'],
): SessionListRenderableMetadataComparison['readStateV1'] {
    if (!candidate || typeof candidate !== 'object') return null;
    if (!('v' in candidate) || candidate.v !== 1) return null;

    const sessionSeq = (candidate as { sessionSeq?: unknown }).sessionSeq;
    const pendingActivityAt = (candidate as { pendingActivityAt?: unknown }).pendingActivityAt;
    const updatedAt = (candidate as { updatedAt?: unknown }).updatedAt;
    if (
        typeof sessionSeq !== 'number'
        || !Number.isFinite(sessionSeq)
        || typeof pendingActivityAt !== 'number'
        || !Number.isFinite(pendingActivityAt)
        || typeof updatedAt !== 'number'
        || !Number.isFinite(updatedAt)
    ) {
        return null;
    }

    const next = {
        v: 1 as const,
        sessionSeq: Math.max(0, Math.trunc(sessionSeq)),
        pendingActivityAt: Math.max(0, Math.trunc(pendingActivityAt)),
        updatedAt,
    };

    if (
        previous
        && previous.v === next.v
        && previous.sessionSeq === next.sessionSeq
        && previous.pendingActivityAt === next.pendingActivityAt
        && previous.updatedAt === next.updatedAt
    ) {
        return previous;
    }

    return next;
}

function readExternalAgentObservationRenderableMetadata(
    candidate: unknown,
    previous?: SessionListRenderableMetadataComparison['externalAgentObservationV1'],
): SessionListRenderableMetadataComparison['externalAgentObservationV1'] {
    const next = readExternalAgentObservationSessionState({
        externalAgentObservationV1: candidate,
    }).value;
    if (!next) return null;
    return previous && sameStrictJsonValue(previous, next, { omitUndefinedObjectMembers: true })
        ? previous
        : next;
}

type TerminalControlServiceability = SessionListRenderableMetadataComparison['terminalControlServiceabilityV1'];

function areTerminalControlServiceabilityValuesEqual(
    previous: TerminalControlServiceability,
    next: TerminalControlServiceability,
): boolean {
    return (previous ?? null) === (next ?? null)
        || Boolean(previous && next && previous.state === next.state
            && previous.observedAt === next.observedAt && previous.reason === next.reason);
}

function readTerminalControlServiceability(
    candidate: unknown,
    previous?: SessionListRenderableMetadataComparison['terminalControlServiceabilityV1'],
): SessionListRenderableMetadataComparison['terminalControlServiceabilityV1'] {
    if (!candidate || typeof candidate !== 'object') return null;
    const value = candidate as { v?: unknown; state?: unknown; observedAt?: unknown; reason?: unknown };
    if (value.v !== 1 || !['servable', 'recoverable_unservable', 'unknown'].includes(String(value.state)) || typeof value.observedAt !== 'number') return null;
    const next = {
        v: 1 as const,
        state: value.state as 'servable' | 'recoverable_unservable' | 'unknown',
        observedAt: value.observedAt,
        ...(typeof value.reason === 'string' ? { reason: value.reason } : {}),
    };
    return previous && areTerminalControlServiceabilityValuesEqual(previous, next) ? previous : next;
}

function isSessionListRenderableMetadataComparisonSnapshotEqual(
    snapshot: SessionListRenderableMetadataComparisonSnapshot,
    previous: SessionListRenderableMetadata,
    nextExternalSessionV1: SessionListRenderableMetadataComparison['externalSessionV1'],
    nextExternalAgentObservationV1: SessionListRenderableMetadataComparison['externalAgentObservationV1'],
    nextReadStateV1: SessionListRenderableMetadataComparison['readStateV1'],
): boolean {
    return previous.lifecycleStateReason === snapshot.lifecycleStateReason
        && previous.lifecycleState === snapshot.lifecycleState
        && areAuthoredStatusValuesEqual(previous.work, snapshot.work)
        && areSessionListTurnProgressValuesEqual(previous.sessionTurnProgressV1, snapshot.sessionTurnProgressV1)
        && sameStrictJsonValue(previous.sessionUsageLimitRecoveryV1 ?? null, snapshot.sessionUsageLimitRecoveryV1 ?? null, { omitUndefinedObjectMembers: true })
        && previous.name === snapshot.name
        && (previous.projectId ?? null) === (snapshot.projectId ?? null)
        && (previous.workspaceId ?? null) === (snapshot.workspaceId ?? null)
        && areSessionListWorkspaceLocationsEqual(previous.sessionWorkspaceLocationV1, snapshot.sessionWorkspaceLocationV1)
        && previous.branch === snapshot.branch
        && (readSessionBotV1(previous.bot)?.kind ?? null) === (readSessionBotV1(snapshot.bot)?.kind ?? null)
        && areSessionBotFacesEqual(previous.botFace, readSessionBotFaceV1(snapshot.botFace))
        && (previous.summaryText ?? null) === snapshot.summaryText
        && previous.summaryTextStored === snapshot.summaryTextStored
        && previous.path === snapshot.path
        && (previous.homeDir ?? null) === snapshot.homeDir
        && (previous.host ?? null) === snapshot.host
        && (previous.machineId ?? null) === snapshot.machineId
        && (previous.flavor ?? null) === snapshot.flavor
        && (previous.hiddenSystemSession === true) === snapshot.hiddenSystemSession
        && previous.systemSessionKind === snapshot.systemSessionKind
        && (previous.sessionDirectoryV1 ?? null) === (snapshot.sessionDirectoryV1 ?? null)
        && previous.externalSessionV1 === nextExternalSessionV1
        && previous.externalAgentObservationV1 === nextExternalAgentObservationV1
        && sameStrictJsonValue(previous.externalSessionAttentionV1 ?? null, snapshot.externalSessionAttentionV1 ?? null, { omitUndefinedObjectMembers: true })
        && previous.readStateV1 === nextReadStateV1
        && previous.terminalControlServiceabilityV1 === snapshot.terminalControlServiceabilityV1;
}

function readRenderableSummaryText(metadata: Metadata): string | null {
    if (typeof metadata.summary?.text === 'string') {
        return metadata.summary.text;
    }

    const legacySummaryText = (metadata as Readonly<{ summaryText?: unknown }>).summaryText;
    return typeof legacySummaryText === 'string' ? legacySummaryText : null;
}

export function normalizeSessionListRenderableMetadataComparison(
    snapshot: SessionListRenderableMetadataComparisonSnapshot,
    previous?: SessionListRenderableMetadata | null,
): SessionListRenderableMetadataComparison {
    const parsedAttention = readExternalSessionAttention(snapshot);
    const attention = parsedAttention ? buildExternalSessionAttentionV1(parsedAttention) : null;
    const nextAttention = sameStrictJsonValue(previous?.externalSessionAttentionV1 ?? null, attention, { omitUndefinedObjectMembers: true })
        ? previous?.externalSessionAttentionV1 ?? null : attention;
    const normalizedSnapshot = {
        ...snapshot,
        externalSessionAttentionV1: nextAttention,
    };
    const location = snapshot.sessionWorkspaceLocationV1;
    normalizedSnapshot.sessionWorkspaceLocationV1 = location
        ? areSessionListWorkspaceLocationsEqual(previous?.sessionWorkspaceLocationV1, location)
            ? previous?.sessionWorkspaceLocationV1
            : { v: 1, machineId: location.machineId, agentPath: location.agentPath, machinePath: location.machinePath }
        : location;
    const nextExternalSessionV1 = readExternalSessionRenderableMetadata(
        normalizedSnapshot.externalSessionV1,
        previous?.externalSessionV1 ?? null,
    );
    const nextExternalAgentObservationV1 = readExternalAgentObservationRenderableMetadata(
        normalizedSnapshot.externalAgentObservationV1,
        previous?.externalAgentObservationV1 ?? null,
    );
    const nextReadStateV1 = readStateRenderableMetadata(
        normalizedSnapshot.readStateV1,
        previous?.readStateV1 ?? null,
    );
    normalizedSnapshot.terminalControlServiceabilityV1 = readTerminalControlServiceability(
        normalizedSnapshot.terminalControlServiceabilityV1,
        previous?.terminalControlServiceabilityV1 ?? null,
    );
    const nextBot = readSessionBotV1(normalizedSnapshot.bot);
    const nextBotFace = readSessionBotFaceV1(normalizedSnapshot.botFace);

    if (previous && isSessionListRenderableMetadataComparisonSnapshotEqual(
        normalizedSnapshot,
        previous,
        nextExternalSessionV1,
        nextExternalAgentObservationV1,
        nextReadStateV1,
    )) {
        return previous as SessionListRenderableMetadataComparison;
    }

    const next: SessionListRenderableMetadataComparison = {
        ...(normalizedSnapshot.work ? { work: areAuthoredStatusValuesEqual(previous?.work, normalizedSnapshot.work)
            ? previous?.work : normalizedSnapshot.work } : {}),
        ...(normalizedSnapshot.sessionTurnProgressV1 ? { sessionTurnProgressV1: normalizedSnapshot.sessionTurnProgressV1 } : {}),
        ...(normalizedSnapshot.sessionUsageLimitRecoveryV1 ? { sessionUsageLimitRecoveryV1: normalizedSnapshot.sessionUsageLimitRecoveryV1 } : {}),
        ...(normalizedSnapshot.lifecycleStateReason === undefined ? {} : { lifecycleStateReason: normalizedSnapshot.lifecycleStateReason }),
        ...(normalizedSnapshot.lifecycleState === undefined ? {} : { lifecycleState: normalizedSnapshot.lifecycleState }),
        ...(normalizedSnapshot.projectId === undefined ? {} : { projectId: normalizedSnapshot.projectId }),
        ...(normalizedSnapshot.workspaceId === undefined ? {} : { workspaceId: normalizedSnapshot.workspaceId }),
        ...(normalizedSnapshot.sessionWorkspaceLocationV1 === undefined ? {} : { sessionWorkspaceLocationV1: normalizedSnapshot.sessionWorkspaceLocationV1 }),
        ...(normalizedSnapshot.branch === undefined ? {} : { branch: normalizedSnapshot.branch }),
        ...(nextBot ? { bot: previous?.bot ?? nextBot } : {}),
        ...(nextBotFace ? { botFace: areSessionBotFacesEqual(previous?.botFace, nextBotFace) ? previous?.botFace : nextBotFace } : {}),
        name: normalizedSnapshot.name,
        summaryText: normalizedSnapshot.summaryText,
        ...(normalizedSnapshot.summaryTextStored === undefined ? {} : { summaryTextStored: normalizedSnapshot.summaryTextStored }),
        path: normalizedSnapshot.path,
        homeDir: normalizedSnapshot.homeDir,
        host: normalizedSnapshot.host,
        machineId: normalizedSnapshot.machineId,
        flavor: normalizedSnapshot.flavor,
        externalSessionV1: nextExternalSessionV1,
        externalAgentObservationV1: nextExternalAgentObservationV1,
        ...(nextAttention ? { externalSessionAttentionV1: nextAttention } : {}),
        readStateV1: nextReadStateV1,
        hiddenSystemSession: normalizedSnapshot.hiddenSystemSession,
        ...(normalizedSnapshot.systemSessionKind ? { systemSessionKind: normalizedSnapshot.systemSessionKind } : {}),
        sessionDirectoryV1: normalizedSnapshot.sessionDirectoryV1 ?? null,
        terminalControlServiceabilityV1: normalizedSnapshot.terminalControlServiceabilityV1 as SessionListRenderableMetadataComparison['terminalControlServiceabilityV1'],
    };

    return previous && areSessionListRenderableMetadataComparisonsEqual(previous, next)
        ? (previous as SessionListRenderableMetadataComparison)
        : next;
}

export function readSessionListRenderableMetadataComparison(
    metadata: Metadata | null | undefined,
    previous?: SessionListRenderableMetadata | null,
    admittedLinkedSession?: ExternalSessionLink | null,
): SessionListRenderableMetadataComparison | null {
    if (!metadata) return null;
    if (metadata.bot !== undefined && readSessionBotV1(metadata.bot) === null) return null;

    return normalizeSessionListRenderableMetadataComparison({
        work: readSessionAuthoredDisplayV1(metadata.work),
        sessionTurnProgressV1: metadata.sessionTurnProgressV1 === undefined
            ? undefined : SessionTurnProgressV1Schema.safeParse(metadata.sessionTurnProgressV1).data,
        sessionUsageLimitRecoveryV1: readSessionUsageLimitRecoveryFromMetadata(metadata),
        lifecycleStateReason: metadata.lifecycleStateReason === undefined
            ? undefined : SessionLifecycleStateReasonSchema.safeParse(metadata.lifecycleStateReason).data,
        lifecycleState: typeof metadata.lifecycleState === 'string' ? metadata.lifecycleState : undefined,
        projectId: typeof metadata.projectId === 'string' || metadata.projectId === null ? metadata.projectId : undefined,
        workspaceId: typeof metadata.workspaceId === 'string' || metadata.workspaceId === null ? metadata.workspaceId : undefined,
        sessionWorkspaceLocationV1: readSessionWorkspaceLocationFromMetadata({ metadata }),
        branch: typeof metadata.branch === 'string' || metadata.branch === null ? metadata.branch : undefined,
        bot: metadata.bot,
        botFace: metadata.botFace,
        name: typeof metadata.name === 'string' ? metadata.name : undefined,
        summaryText: readRenderableSummaryText(metadata),
        summaryTextStored: !!readRenderableSummaryText(metadata)?.trim(),
        path: typeof metadata.path === 'string' ? metadata.path : '',
        homeDir: typeof metadata.homeDir === 'string' ? metadata.homeDir : null,
        host: typeof metadata.host === 'string' ? metadata.host : null,
        machineId: typeof metadata.machineId === 'string' ? metadata.machineId : null,
        flavor: typeof metadata.flavor === 'string' ? metadata.flavor : null,
        externalSessionV1: admittedLinkedSession === undefined ? readExternalSessionLink(metadata) : admittedLinkedSession,
        externalAgentObservationV1: metadata.externalAgentObservationV1,
        externalSessionAttentionV1: metadata.externalSessionAttentionV1,
        readStateV1: (metadata as Readonly<{ readStateV1?: unknown }>).readStateV1,
        hiddenSystemSession: metadata.systemSessionV1?.hidden === true,
        ...(isVoiceConversationCustodySessionMetadata(metadata) ? { systemSessionKind: 'voice_custody' as const } : {}),
        // One shared value, so equal rows keep their identity; see `readSessionDirectoryKind`.
        sessionDirectoryV1: readSessionDirectoryKind(metadata) === 'managed' ? MANAGED_SESSION_DIRECTORY_MARKER : null,
        terminalControlServiceabilityV1: metadata.terminal?.controlServiceabilityV1 ?? null,
    }, previous);
}

/** Adapt the canonical semantic display, without reconstructing a full external link. */
export function readSessionListRenderableMetadataComparisonFromDisplay(
    display: SessionSemanticDisplayV1,
    previous?: SessionListRenderableMetadata | null,
): SessionListRenderableMetadataComparison {
    const owner = display.owner;
    return normalizeSessionListRenderableMetadataComparison({
        ...owner,
        sessionTurnProgressV1: display.shared.sessionTurnProgressV1,
        lifecycleStateReason: display.shared.lifecycleStateReason,
        name: owner?.name ?? undefined,
        bot: display.shared.bot,
        botFace: display.shared.botFace,
        summaryText: display.shared.summaryText ?? null,
        summaryTextStored: !!display.shared.summaryText?.trim(),
        path: owner?.path ?? '', homeDir: owner?.homeDir ?? null, host: owner?.host ?? null,
        machineId: owner?.machineId ?? null,
        sessionWorkspaceLocationV1: owner?.sessionWorkspaceLocationV1 ?? null,
        flavor: display.shared.agentPresentation?.agentId ?? null,
        externalSessionV1: owner?.externalSessionV1 ?? null,
        readStateV1: owner?.readStateV1 ?? null,
        hiddenSystemSession: owner?.hiddenSystemSession === true,
    }, previous);
}

export function readSessionListRenderableMetadataComparisonFromRenderable(
    metadata: SessionListRenderableMetadata | null | undefined,
): SessionListRenderableMetadataComparison | null {
    if (!metadata) return null;

    return normalizeSessionListRenderableMetadataComparison({
        work: metadata.work,
        sessionTurnProgressV1: metadata.sessionTurnProgressV1,
        sessionUsageLimitRecoveryV1: metadata.sessionUsageLimitRecoveryV1,
        lifecycleStateReason: metadata.lifecycleStateReason,
        lifecycleState: metadata.lifecycleState,
        projectId: metadata.projectId,
        workspaceId: metadata.workspaceId,
        sessionWorkspaceLocationV1: metadata.sessionWorkspaceLocationV1,
        branch: metadata.branch,
        bot: metadata.bot,
        botFace: metadata.botFace,
        name: metadata.name,
        summaryText: metadata.summaryText ?? null,
        summaryTextStored: metadata.summaryTextStored,
        path: metadata.path,
        homeDir: metadata.homeDir ?? null,
        host: metadata.host ?? null,
        machineId: metadata.machineId ?? null,
        flavor: metadata.flavor ?? null,
        externalSessionV1: metadata.externalSessionV1 ?? null,
        externalAgentObservationV1: metadata.externalAgentObservationV1 ?? null,
        externalSessionAttentionV1: metadata.externalSessionAttentionV1,
        readStateV1: metadata.readStateV1 ?? null,
        hiddenSystemSession: metadata.hiddenSystemSession === true,
        systemSessionKind: metadata.systemSessionKind,
        sessionDirectoryV1: readSessionDirectoryKind(metadata) === 'managed' ? MANAGED_SESSION_DIRECTORY_MARKER : null,
        terminalControlServiceabilityV1: metadata.terminalControlServiceabilityV1 ?? null,
    });
}

export function buildSessionListRenderableMetadataComparison(
    metadata: Metadata | null | undefined,
    previous?: SessionListRenderableMetadata | null,
): SessionListRenderableMetadata | null {
    const next = readSessionListRenderableMetadataComparison(metadata, previous);
    if (previous && next && areSessionListRenderableMetadataComparisonsEqual(previous, next)) {
        return previous;
    }
    return next;
}

export function areSessionListRenderableMetadataComparisonsEqual(
    previous: SessionListRenderableMetadata | null,
    next: SessionListRenderableMetadata | null,
): boolean {
    if (previous === next) return true;
    if (!previous || !next) return previous === next;

    return previous.lifecycleStateReason === next.lifecycleStateReason
        && previous.lifecycleState === next.lifecycleState
        && areAuthoredStatusValuesEqual(previous.work, next.work)
        && areSessionListTurnProgressValuesEqual(previous.sessionTurnProgressV1, next.sessionTurnProgressV1)
        && sameStrictJsonValue(previous.sessionUsageLimitRecoveryV1 ?? null, next.sessionUsageLimitRecoveryV1 ?? null, { omitUndefinedObjectMembers: true })
        && previous.name === next.name
        && (previous.projectId ?? null) === (next.projectId ?? null)
        && (previous.workspaceId ?? null) === (next.workspaceId ?? null)
        && areSessionListWorkspaceLocationsEqual(previous.sessionWorkspaceLocationV1, next.sessionWorkspaceLocationV1)
        && previous.branch === next.branch
        && (previous.bot?.kind ?? null) === (next.bot?.kind ?? null)
        && areSessionBotFacesEqual(previous.botFace, next.botFace)
        && (previous.summaryText ?? null) === (next.summaryText ?? null)
        && previous.summaryTextStored === next.summaryTextStored
        && previous.path === next.path
        && (previous.homeDir ?? null) === (next.homeDir ?? null)
        && (previous.host ?? null) === (next.host ?? null)
        && (previous.machineId ?? null) === (next.machineId ?? null)
        && (previous.flavor ?? null) === (next.flavor ?? null)
        && (previous.hiddenSystemSession === true) === (next.hiddenSystemSession === true)
        && previous.systemSessionKind === next.systemSessionKind
        && readSessionDirectoryKind(previous) === readSessionDirectoryKind(next)
        && areSessionListRenderableExternalSessionIdentitiesEqual(
            previous.externalSessionV1,
            next.externalSessionV1,
        )
        && sameStrictJsonValue(
            previous.externalAgentObservationV1 ?? null,
            next.externalAgentObservationV1 ?? null,
            { omitUndefinedObjectMembers: true },
        )
        && sameStrictJsonValue(
            previous.externalSessionAttentionV1 ?? null,
            next.externalSessionAttentionV1 ?? null,
            { omitUndefinedObjectMembers: true },
        )
        && (previous.readStateV1?.v ?? null) === (next.readStateV1?.v ?? null)
        && (previous.readStateV1?.sessionSeq ?? null) === (next.readStateV1?.sessionSeq ?? null)
        && (previous.readStateV1?.pendingActivityAt ?? null) === (next.readStateV1?.pendingActivityAt ?? null)
        && (previous.readStateV1?.updatedAt ?? null) === (next.readStateV1?.updatedAt ?? null)
        && areTerminalControlServiceabilityValuesEqual(previous.terminalControlServiceabilityV1, next.terminalControlServiceabilityV1);
}

export function areSessionListTurnProgressValuesEqual(
    previous: SessionListRenderableMetadata['sessionTurnProgressV1'],
    next: SessionListRenderableMetadata['sessionTurnProgressV1'],
): boolean {
    return previous === next || Boolean(previous && next
        && previous.turnId === next.turnId && previous.phase === next.phase
        && previous.attempt === next.attempt && previous.reason === next.reason
        && previous.nextRetryAtMs === next.nextRetryAtMs);
}

function areAuthoredStatusValuesEqual(previous: SessionListRenderableMetadata['work'], next: SessionListRenderableMetadata['work']): boolean {
    return previous === next || Boolean(previous && next && previous.statusReason === next.statusReason
        && previous.statusReasonSetAt === next.statusReasonSetAt && previous.statusProgressSetAt === next.statusProgressSetAt
        && previous.statusProgress?.done === next.statusProgress?.done
        && previous.statusProgress?.total === next.statusProgress?.total && previous.statusProgress?.label === next.statusProgress?.label);
}
