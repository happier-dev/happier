import { SessionRuntimeScheduledWakeSchema } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import { isExecutionRunTerminalStatus } from '@happier-dev/protocol/execution/runs/waitForTerminal';
import { db } from '@/storage/db';
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { AccountSessionFollowV1Schema, OtherAccountFollowV1Schema, EXPLICIT_SESSION_UNFOLLOW_STATE_V1, projectSessionFollowFactsV1, projectSessionFollowDefaultPolicyV1, projectSessionFollowDefaultRelationshipsV1, normalizeAccountFollowNotificationChoiceV1, projectAccountFollowNotificationLevelV1, SESSION_AUTO_FOLLOW_TRIGGERS_V1, type SessionAutoFollowPreferencesPatchV1, type AccountFollowRelationV1, type AccountSessionFollowV1, type OtherAccountFollowV1, type SessionAutoFollowPreferencesV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { SetSessionFollowRequestSchema, SetOtherAccountFollowRequestV1Schema, isOtherAccountFollowMutationSupportedV1,
    ReplaceSessionVoiceInclusionsRequestSchema, type SetSessionFollowRequest, type GetSessionFollowResponse } from '@happier-dev/protocol/sessions/follow/api';
import { compareSessionFollowFrontierProgressV1, encodePersistedSessionFollowFrontierV1, isSessionFollowConsumptionWithinCurrentV1, isSessionFollowFrontierEqualV1, isSessionFollowTurnEqualV1, parsePersistedSessionFollowFrontierV1, type SessionFollowFrontierV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowFrontierV1';
import { readCurrentSourceSessionFollowFrontier, SESSION_FOLLOW_SOURCE_FRONTIER_SELECT } from '@/app/session/relations/sessionEdgeFrontier';
import { hasSessionTranscriptPublicationLiveFacts } from '@/app/session/sessionTranscriptPublicationPolicy';
import { isActiveHomeAccountStatus } from '@happier-dev/protocol/home/governance';
import { pageFollowListV1, readFollowListCursorV1, parseFollowListRequestV1, type FollowListRequestV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowListV1';
import { VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG } from '@happier-dev/protocol/sessions/control/contract';

import {
    buildSessionAccessProjectionSelect, readSessionAccessProjectionContextInTx, resolveEffectiveSessionAccess,
    resolveSessionAccessForRowsInTx, resolveStructuralSessionAccessForAccountsInTx, SESSION_ACCESS_SESSION_BATCH_SIZE,
} from "@/app/session/access/sessionAccess";
import { teamReachAuthentication, type SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import {
    beginViewerReadTrackingOnFollowEntriesInTx,
    beginViewerReadTrackingOnFollowEntryInTx,
    isSessionPersonallyTrackedInTx,
    resolveVisibleSessionSeq,
} from "@/app/session/personal/readState";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { captureReadSnapshot } from "@/storage/captureReadSnapshot";
import { markSessionFollowsChangedForAccountsInTx, markSessionFollowsChangedInTx } from "./changes";
import { hasCanonicalFollowProviderInputAcceptanceInTx } from "./providerInputAcceptance";
import { acquireAccountChangePublicationLocksInTx } from "@/app/changes/markAccountChanged";
import { matchesPersonalFollowOnceOccurrenceV1, parsePersistedPersonalFollowOnceV1, projectPersonalFollowCustodyV1, resolveAccountFollowVoiceSelectionV1, type PersonalFollowOnceOccurrenceV1, type PersistedPersonalFollowOnceV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { FollowPolicyV1Schema, isFollowPolicyEqualV1, serializeFollowPolicyV1, resolveFollowDeliveryV1, type FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { deriveSessionFollowOriginalOccurrenceKeyV1, projectExecutionRunFollowRequestWitnesses, resolveExecutionRunFollowOccurrenceV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import type { FollowSourceRefV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { sourceForSessionFollowEdgeV1, sourceKeyForSessionFollowSourceV1 } from './sessionFollowSourceIdentity';
import { isSessionPersonallyTrackedV1 } from '@happier-dev/protocol/sessions/personal/tracking';
import { canReadFollowSourceInTx, canReadFollowSourcesInTx } from './followSourceAdmission';
import { resolveDiscussionAudienceInTx } from '@/app/discussions/access';
import { resolveWorkflowRunRecipientAccountIdsInTx } from '@/app/workflows/workflowRunAccess';
import { isExecutionRunFollowFrontierWitnessCurrentInTx, type ExecutionRunFollowFrontierWitness } from './executionRunFollowSource';
import { editFollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/followPolicyEditorV1';
import { isDeliveryMutedInTx, readDeliveryMuteScopesInTx } from './sessionDeliveryMuteService';
import { isFollowDeliveryMutedV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { readAccountFollowCreationPreferencesInTx, updateAccountFollowCreationPreferencesInTx } from './accountFollowCreationPreferences';
import { openSessionFollowListCursor, sealSessionFollowListCursor } from './sessionFollowListCursor';
import { isDeepStrictEqual } from 'node:util';
import { parsePersistedPersonalRunFollowOnceV1, projectPersonalRunFollowCustodyV1, personalRunFollowOnceKeyV1,
    matchesPersonalRunFollowOnceOccurrenceV1, type PersonalRunFollowOnceV1, type PersistedPersonalRunFollowOnceV1,
    type PersonalRunFollowOnceBaselineV1, type PersonalRunFollowOnceOccurrenceV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { resolveEffectiveMachineAccessForMachinesInTx } from '@/app/machines/machineAccess';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { isServerFeatureEnabledForHome } from '@/app/features/catalog/serverFeatureGate';
import { scheduleSessionTurnFollowAlertInTx } from '@/app/activity/remoteAlerts/scheduleSessionTurnFollowAlert';
import { readSessionFinishedTurnInTx, SESSION_FINISHED_TURN_SELECT } from '@/app/session/awareness/sessionManagerProjection';

export type CurrentAccountVoiceExecutionRunAuthority = Readonly<{
    executionRunId: string;
    occurrenceId: string;
    parentSessionId: string;
    intent: 'voice_agent';
    runtimeState: 'active_turn' | 'idle';
}>;

async function hasCurrentPrivateAccountVoicePublisherInTx(tx: Tx, input: Readonly<{
    accountId: string;
    voiceSessionId: string;
    runtimeAuthority?: CurrentAccountVoiceExecutionRunAuthority;
}>): Promise<boolean> {
    const authority = input.runtimeAuthority;
    if (!authority
        || !authority.executionRunId.trim()
        || !authority.occurrenceId.trim()
        || authority.intent !== 'voice_agent'
        || authority.parentSessionId !== input.voiceSessionId) return false;
    const voiceSession = await tx.session.findUnique({
        where: { id: input.voiceSessionId },
        select: {
            accountId: true,
            archivedAt: true,
            tag: true,
            grants: { select: { id: true }, take: 1 },
            publicShare: { select: { sessionId: true } },
        },
    });
    return voiceSession?.accountId === input.accountId
        && voiceSession.archivedAt === null
        && voiceSession.tag === VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_TAG
        && voiceSession.grants.length === 0
        && voiceSession.publicShare === null;
}

export type AccountFollowFailure = "invalid_parameters" | "account_inactive" | "session_not_found" | "session_archived"
    | "source_not_found" | "source_unavailable";
export type AccountFollowResult<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: AccountFollowFailure }>;
const FOLLOW_SELECT = {
    sessionId: true,
    sourceKey: true,
    sourceDiscussionId: true,
    sourceExecutionRunSessionId: true,
    sourceExecutionRunMachineId: true,
    sourceExecutionRunId: true,
    sourceWorkflowRunId: true,
    following: true,
    includeInVoice: true,
    voiceDeliveredFrontier: true,
    followPolicy: true,
    notifyOnce: true,
    hasPersistentFollow: true,
} as const;
const ACCOUNT_SELECT = {
    status: true,
    sessionAutoFollowAssigned: true,
    sessionAutoFollowDirect: true,
    sessionAutoFollowTeam: true,
    sessionAutoFollowGroup: true,
} as const;
type AccountPreferencesRow = Readonly<{
    sessionAutoFollowAssigned: boolean;
    sessionAutoFollowDirect: boolean;
    sessionAutoFollowTeam: boolean;
    sessionAutoFollowGroup: boolean;
}>;
function projectPreferences(row: AccountPreferencesRow): SessionAutoFollowPreferencesV1 {
    return {
        assigned: row.sessionAutoFollowAssigned, direct: row.sessionAutoFollowDirect,
        team: row.sessionAutoFollowTeam, group: row.sessionAutoFollowGroup,
    };
}
export function resolveAccountVoiceSelection(row: Readonly<{ includeInVoice: boolean; followPolicy?: string | null }>): Readonly<{ policy?: FollowPolicyV1 }> | null {
    return resolveAccountFollowVoiceSelectionV1({ includeInVoice: row.includeInVoice, ...projectPersonalFollowCustodyV1(row) });
}

function isVoiceInitialSnapshotPending(row: Readonly<{
    following: boolean;
    includeInVoice: boolean;
    followPolicy?: string | null;
    notifyOnce?: string | null;
    hasPersistentFollow?: boolean;
    voiceDeliveredFrontier: string | null;
}> | null): boolean {
    return row?.following === true && resolveAccountVoiceSelection(row) !== null && row.voiceDeliveredFrontier === null;
}

/** Private Voice custody is selected for pending-state calculation, never exposed as an editable preference. */
function projectAccountSessionFollow(row: Readonly<{
    sessionId: string | null;
    following: boolean;
    includeInVoice: boolean;
    followPolicy?: string | null;
    notifyOnce?: string | null;
    hasPersistentFollow?: boolean;
}>): AccountSessionFollowV1 {
    if (!row.sessionId) throw new Error('Session Follow projection lost its Session source');
    const custody = projectPersonalFollowCustodyV1(row);
    return AccountSessionFollowV1Schema.parse({
        sessionId: row.sessionId,
        following: row.following,
        notificationLevel: row.following ? projectAccountFollowNotificationLevelV1(custody.policy) : 'none',
        includeInVoice: row.following && resolveAccountFollowVoiceSelectionV1({ includeInVoice: row.includeInVoice, ...custody }) !== null,
        ...(row.hasPersistentFollow === false ? { persistent: false } : {}),
        ...custody,
    });
}

type OtherAccountSource = Extract<FollowSourceRefV1, { kind: 'discussion' | 'execution_run' | 'workflow_run' }>;
function sourceFromAccountFollow(row: Readonly<{
    sourceKey: string | null; sessionId: string | null;
    sourceDiscussionId: string | null;
    sourceExecutionRunSessionId: string | null; sourceExecutionRunMachineId: string | null;
    sourceExecutionRunId: string | null; sourceWorkflowRunId: string | null;
}>): OtherAccountSource | null {
    if (!row.sourceKey || row.sessionId !== null) return null;
    const source = sourceForSessionFollowEdgeV1({ ...row, sourceKey: row.sourceKey, sourceSessionId: row.sessionId });
    if (!source || source.kind === 'session') return null;
    if (source.kind === 'discussion' && source.discussionId !== row.sourceDiscussionId) return null;
    if (source.kind !== 'discussion' && row.sourceDiscussionId !== null) return null;
    return source;
}
function projectOtherAccountFollow(row: Readonly<{
    sourceKey: string | null; sessionId: string | null; sourceDiscussionId: string | null;
    sourceExecutionRunSessionId: string | null; sourceExecutionRunMachineId: string | null;
    sourceExecutionRunId: string | null; sourceWorkflowRunId: string | null;
    following: boolean; hasPersistentFollow: boolean; followPolicy: string | null; notifyOnce?: string | null;
}>): OtherAccountFollowV1 | null {
    const source = sourceFromAccountFollow(row);
    if (!source) return null;
    const { policy = { preset: 'custom', events: {} } } = projectPersonalFollowCustodyV1(row);
    return OtherAccountFollowV1Schema.parse({ source, following: row.following,
        persistent: row.hasPersistentFollow, policy, ...projectPersonalRunFollowCustodyV1(row) });
}

/** One private explicit-Follow read for non-Session source adapters. */
export async function readAccountOtherFollowInTx(tx: Tx, input: Readonly<{
    accountId: string; authentication: SessionAccessAuthentication; source: OtherAccountSource;
}>) {
    const source = input.source;
    if (!await activeAccount(tx, input.accountId) || !await canReadFollowSourceInTx(tx, { ...input, source })) return null;
    const sourceKey = sourceKeyForSessionFollowSourceV1(source);
    const row = await tx.accountSessionFollow.findUnique({ where: { accountId_sourceKey: { accountId: input.accountId, sourceKey } },
        select: { ...FOLLOW_SELECT, deliveredDiscussionSeq: true, deliveredExecutionRunTerminalEventId: true,
            deliveredExecutionRunPermissionKey: true, deliveredWorkflowRunRevision: true } });
    if (!row || !row.following && !parsePersistedPersonalRunFollowOnceV1(row.notifyOnce)?.intents.length
        || !isDeepStrictEqual(sourceFromAccountFollow(row), source)) return null;
    const follow = projectOtherAccountFollow(row);
    return follow ? { ...row, sourceKey, policy: follow.policy } : null;
}

/** Own-Account Run delivery uses the same explicit Follow, source admission and mute owners. */
export async function readAccountRunFollowDeliveryInTx(tx: Tx, input: Readonly<{
    accountId: string; authentication: SessionAccessAuthentication;
}> & PersonalRunFollowOnceOccurrenceV1) {
    const source = input.original.source;
    const row = await readAccountOtherFollowInTx(tx, { ...input, source });
    if (!row || await isDeliveryMutedInTx(tx, { accountId: input.accountId, receiver: { kind: 'account' },
        candidate: { source, ...(source.kind === 'execution_run' && 'sessionId' in source ? { senderSessionId: source.sessionId } : {}) } }) !== false) return null;
    // Pick only the admitted occurrence: input also carries private authentication.
    // The input union already proves pairing, which TS loses during reconstruction.
    const occurrence = { original: input.original, event: input.event } as PersonalRunFollowOnceOccurrenceV1;
    const custody = parsePersistedPersonalRunFollowOnceV1(row.notifyOnce);
    const matchingOnce = custody?.intents.some(entry => entry.state === 'armed'
        && matchesPersonalRunFollowOnceOccurrenceV1({ ...entry, occurrence })) === true;
    const fulfilled = custody?.intents.some(entry => entry.state === 'fulfilled'
        && isDeepStrictEqual(entry.occurrence, occurrence)) === true;
    // Output revisions belong to their exact convenience intent; the existing
    // persistent Run policy continues to consume terminal/permission/revision facts.
    const persistentSelected = !('output' in input.original) && row.following && row.hasPersistentFollow
        && resolveFollowDeliveryV1({ policies: [row.policy], event: input.event }).selected;
    if (!persistentSelected && !matchingOnce && !fulfilled) return null;
    const represented = !matchingOnce && (fulfilled || ('terminalEventId' in input.original
        ? row.deliveredExecutionRunTerminalEventId === input.original.terminalEventId
        : 'permissionRequests' in input.original
        ? row.deliveredExecutionRunPermissionKey === deriveSessionFollowOriginalOccurrenceKeyV1(input.original)
        : 'revision' in input.original && (row.deliveredWorkflowRunRevision ?? 0) >= input.original.revision));
    const policy = matchingOnce || fulfilled ? editFollowPolicyV1(row.following ? row.policy : { preset: 'custom', events: {} },
        { kind: 'event', event: input.event, delivery: 'interrupt' }) : row.policy;
    const fulfilledOnce = matchingOnce && custody ? JSON.stringify({ ...custody, intents: custody.intents.map(entry =>
        entry.state === 'armed' && matchesPersonalRunFollowOnceOccurrenceV1({ ...entry, occurrence })
            ? { ...entry, state: 'fulfilled' as const, occurrence } : entry) }) : row.notifyOnce;
    return { sourceKey: row.sourceKey, policy, represented, notifyOnce: row.notifyOnce, fulfilledOnce,
        deliveredExecutionRunTerminalEventId: row.deliveredExecutionRunTerminalEventId,
        deliveredExecutionRunPermissionKey: row.deliveredExecutionRunPermissionKey,
        deliveredWorkflowRunRevision: row.deliveredWorkflowRunRevision };
}
async function activeAccount(tx: Tx, accountId: string) {
    const account = await tx.account.findUnique({ where: { id: accountId }, select: ACCOUNT_SELECT });
    return account && isActiveHomeAccountStatus(account.status) ? account : null;
}
async function readableSession(tx: Tx, input: Readonly<{ accountId: string; sessionId: string; authentication: SessionAccessAuthentication }>) {
    const access = await resolveEffectiveSessionAccess(tx, input);
    if (access?.capabilities.readTranscript !== true) return null;
    const session = await tx.session.findUnique({
        where: { id: input.sessionId }, select: { accountId: true, archivedAt: true, responsibleAccountId: true },
    });
    return session && { ...session, relationshipKinds: access.relationshipKinds };
}

/** Source inspection discloses current members anonymously, plus the caller's own membership only. */
export async function readSessionPersonalFollowerCensusInTx(tx: Tx, input: Readonly<{ accountId: string; sessionId: string }>): Promise<{
    peopleCount: number; follows: AccountSessionFollowV1[];
}> {
    const rows = await tx.accountSessionFollow.findMany({ where: { sessionId: input.sessionId }, select: { ...FOLLOW_SELECT, accountId: true } });
    const candidates = rows.filter(row => {
        const facts = projectSessionFollowFactsV1(row);
        return facts.follows || Boolean(facts.once);
    });
    const access = await resolveStructuralSessionAccessForAccountsInTx(tx, { sessionId: input.sessionId,
        accountIds: candidates.map(row => row.accountId) });
    const members = candidates.filter(row => access.get(row.accountId)?.capabilities.readTranscript === true);
    const own = members.find(row => row.accountId === input.accountId);
    return { peopleCount: members.length, follows: own ? [projectAccountSessionFollow(own)] : [] };
}

/** Reverse generic inspection counts only current source recipients, never reveals their identities. */
export async function readOtherPersonalFollowerCensusInTx(tx: Tx, input: Readonly<{
    accountId: string; source: OtherAccountSource;
}>): Promise<Readonly<{ peopleCount: number; follows: OtherAccountFollowV1[] }>> {
    const rows = await tx.accountSessionFollow.findMany({ where: {
        sourceKey: sourceKeyForSessionFollowSourceV1(input.source), OR: [{ following: true }, { notifyOnce: { not: null } }],
    }, select: { ...FOLLOW_SELECT, accountId: true } });
    const candidates = rows.flatMap(row => {
        if (!isDeepStrictEqual(sourceFromAccountFollow(row), input.source))
            throw new Error('Account Follow Run source digest collision');
        const follow = projectOtherAccountFollow(row);
        return follow && (follow.following || follow.once?.length) ? [{ accountId: row.accountId, follow }] : [];
    });
    if (candidates.length === 0) return { peopleCount: 0, follows: [] };
    let audience: ReadonlySet<string>;
    if (input.source.kind === 'discussion') {
        audience = new Set(await resolveDiscussionAudienceInTx(tx, input.source.discussionId));
    } else if (input.source.kind === 'workflow_run') {
        audience = new Set(await resolveWorkflowRunRecipientAccountIdsInTx(tx, input.source.runId));
    } else if ('sessionId' in input.source) {
        const access = await resolveStructuralSessionAccessForAccountsInTx(tx, {
            sessionId: input.source.sessionId, accountIds: candidates.map(row => row.accountId),
        });
        audience = new Set(candidates.filter(row => access.get(row.accountId)?.capabilities.readTranscript === true)
            .map(row => row.accountId));
    } else {
        const access = (await resolveEffectiveMachineAccessForMachinesInTx(tx, { machineIds: [input.source.machineId],
            accountIds: candidates.map(row => row.accountId), rpcMethod: SESSION_RPC_METHODS.EXECUTION_RUN_FOLLOW_FRONTIER }))
            .get(input.source.machineId);
        audience = new Set(candidates.filter(row => access?.get(row.accountId) != null).map(row => row.accountId));
    }
    const members = candidates.filter(row => audience.has(row.accountId));
    return { peopleCount: members.length,
        follows: members.filter(row => row.accountId === input.accountId).map(row => row.follow) };
}

/** Lists private choices and accepted one-shot refs through current source read admission. */
export async function listAccountSessionFollows(input: Readonly<{ accountId: string; authentication: SessionAccessAuthentication }> & FollowListRequestV1): Promise<AccountFollowResult<{ follows: AccountFollowRelationV1[]; continuation?: string }>> {
    let selection: FollowListRequestV1, scope: string, after: string | undefined;
    try {
        selection = parseFollowListRequestV1({ cursor: input.cursor, limit: input.limit, source: input.source, sourceKinds: input.sourceKinds });
        scope = JSON.stringify([input.accountId, 'following', ...(selection.source ? [selection.source] : []),
            ...(selection.sourceKinds ? [{ sourceKinds: selection.sourceKinds }] : [])]);
        selection = { ...selection, cursor: openSessionFollowListCursor(scope, selection.cursor) };
        after = readFollowListCursorV1(scope, selection.cursor);
    } catch { return { ok: false, error: 'invalid_parameters' }; }
    const source = selection.source;
    if (source?.kind === 'rule') return { ok: false, error: 'invalid_parameters' };
    const sourceWhere = !source ? {} : source.kind === 'session'
        ? { OR: [{ sessionId: source.sessionId }, { sourceExecutionRunSessionId: source.sessionId }] }
        : { sourceKey: sourceKeyForSessionFollowSourceV1(source) };
    const kindsWhere = selection.sourceKinds === undefined ? {} : { OR: selection.sourceKinds.map(kind => kind === 'session'
        ? { sessionId: { not: null } } : { sourceKey: { startsWith: `${kind}:` } }) };
    return captureReadSnapshot<AccountFollowResult<{ follows: AccountFollowRelationV1[]; continuation?: string }>>(async tx => {
        if (!await activeAccount(tx, input.accountId)) return { ok: false as const, error: 'account_inactive' as const };
        const where = { accountId: input.accountId, AND: [{ OR: [{ following: true }, { notifyOnce: { not: null } }] }, sourceWhere, kindsWhere] };
        // Session-only retained rows may have a null key. Page both disjoint SQL
        // partitions before admission, then merge by the same canonical cursor key.
        const take: { take?: number } = selection.limit === undefined ? {} : { take: selection.limit + 1 };
        const keyed = await tx.accountSessionFollow.findMany({ where: { AND: [where,
            { sourceKey: after === undefined ? { not: null } : { gt: after } }] }, select: FOLLOW_SELECT,
            orderBy: { sourceKey: 'asc' }, ...take });
        const includeUnkeyed = (selection.sourceKinds === undefined || selection.sourceKinds.includes('session'))
            && (after === undefined || after < 'session:' || after.startsWith('session:'));
        const unkeyed = includeUnkeyed ? await tx.accountSessionFollow.findMany({ where: { AND: [where,
            { sourceKey: null, sessionId: after?.startsWith('session:') ? { gt: after.slice('session:'.length) } : { not: null } }] },
            select: FOLLOW_SELECT, orderBy: { sessionId: 'asc' }, ...take }) : [];
        const page = pageFollowListV1({ scope, rows: [...keyed, ...unkeyed],
            key: row => row.sourceKey ?? sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: row.sessionId! }),
            cursor: selection.cursor, limit: selection.limit });
        const candidates: Array<{
            source: Exclude<FollowSourceRefV1, { kind: 'rule' }>;
            follow: AccountFollowRelationV1;
        }> = [];
        for (const row of page.rows) {
            if (row.sessionId) {
                const follow = projectAccountSessionFollow(row);
                if (follow.following || follow.once || follow.onceDelivery) {
                    candidates.push({ source: { kind: 'session', sessionId: row.sessionId }, follow });
                }
            } else {
                const source = sourceFromAccountFollow(row);
                if (!source) continue;
                const projected = projectOtherAccountFollow(row);
                if (projected && (projected.following || projected.once?.length || projected.onceDeliveries?.length)) {
                    candidates.push({ source, follow: projected });
                }
            }
        }
        const readableSources = await canReadFollowSourcesInTx(tx, {
            accountId: input.accountId,
            sources: candidates.map(candidate => candidate.source),
            authentication: input.authentication,
        });
        const follows = candidates
            .filter(candidate => readableSources.has(sourceKeyForSessionFollowSourceV1(candidate.source)))
            .map(candidate => candidate.follow);
        return { ok: true as const, value: { follows, ...(page.continuation
            ? { continuation: sealSessionFollowListCursor(scope, page.continuation) } : {}) } };
    });
}

/** Exact non-Session personal choice; source grant is read from its current owner. */
export async function getOtherAccountFollow(input: Readonly<{
    accountId: string; source: OtherAccountSource; authentication: SessionAccessAuthentication;
}>): Promise<AccountFollowResult<Readonly<{ follow: OtherAccountFollowV1 | null }>>> {
    return captureReadSnapshot(async tx => {
        if (!await activeAccount(tx, input.accountId)) return { ok: false as const, error: 'account_inactive' as const };
        if (!await canReadFollowSourceInTx(tx, input)) return { ok: false as const, error: 'source_not_found' as const };
        const row = await tx.accountSessionFollow.findUnique({ where: { accountId_sourceKey: {
            accountId: input.accountId, sourceKey: sourceKeyForSessionFollowSourceV1(input.source),
        } }, select: FOLLOW_SELECT });
        if (row && !isDeepStrictEqual(sourceFromAccountFollow(row), input.source))
            throw new Error('Account Follow Run source digest collision');
        return { ok: true as const, value: { follow: row ? projectOtherAccountFollow(row) : null } };
    });
}

/** What a person chose for a Run of their own that they follow; null when they don't, or asked once to hear of its end. */
export async function readOwnWorkflowRunFollowPolicy(input: Readonly<{ accountId: string; runId: string }>): Promise<FollowPolicyV1 | null> {
    const row = await db.accountSessionFollow.findUnique({ where: { accountId_sourceKey: { accountId: input.accountId,
        sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'workflow_run', runId: input.runId }) } }, select: FOLLOW_SELECT });
    const follow = row?.following && row.hasPersistentFollow ? projectOtherAccountFollow(row) : null;
    return follow && !follow.once?.some(once => once.kind === 'run_settled') ? follow.policy : null;
}

/** Personal policy uses this AccountSessionFollow row, including suppression and source baselines. */
export async function setOtherAccountFollow(input: Readonly<{
    accountId: string; source: OtherAccountSource; policy?: FollowPolicyV1; once?: PersonalRunFollowOnceV1[] | null;
    clearOnceDeliveries?: true;
    authentication: SessionAccessAuthentication;
    executionRunFrontier?: ExecutionRunFollowFrontierWitness;
}>): Promise<AccountFollowResult<Readonly<{ changed: boolean; follow: OtherAccountFollowV1 }>>> {
    const parsed = SetOtherAccountFollowRequestV1Schema.safeParse({ policy: input.policy, once: input.once,
        clearOnceDeliveries: input.clearOnceDeliveries });
    if (!parsed.success || !isOtherAccountFollowMutationSupportedV1(input.source, parsed.data))
        return { ok: false, error: 'invalid_parameters' };
    const preferences = parsed.data;
    return inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [input.accountId], { includeSingleAccount: true });
        if (!await activeAccount(tx, input.accountId)) return { ok: false, error: 'account_inactive' };
        if (!await canReadFollowSourceInTx(tx, input)) return { ok: false, error: 'source_not_found' };
        if (input.source.kind === 'discussion') {
            const discussion = await tx.discussion.findUnique({ where: { id: input.source.discussionId }, select: { archivedAt: true } });
            if (!discussion) return { ok: false, error: 'source_not_found' };
            if (discussion.archivedAt !== null) return { ok: false, error: 'session_archived' };
        }
        if (input.source.kind === 'execution_run' && 'sessionId' in input.source) {
            const session = await tx.session.findUnique({ where: { id: input.source.sessionId }, select: { archivedAt: true } });
            if (!session) return { ok: false, error: 'source_not_found' };
            if (session.archivedAt !== null) return { ok: false, error: 'session_archived' };
        }
        const sourceKey = sourceKeyForSessionFollowSourceV1(input.source);
        const key = { accountId: input.accountId, sourceKey };
        const existing = await tx.accountSessionFollow.findUnique({ where: { accountId_sourceKey: key }, select: FOLLOW_SELECT });
        if (existing && !isDeepStrictEqual(sourceFromAccountFollow(existing), input.source))
            throw new Error('Account Follow Run source digest collision');
        const reseed = input.policy !== undefined && (!existing || !existing.following);
        const previousOnce = parsePersistedPersonalRunFollowOnceV1(existing?.notifyOnce);
        const requestedOnce = preferences.once === undefined
            ? previousOnce?.intents.flatMap(entry => entry.state === 'armed' ? [entry.once] : []) ?? []
            : preferences.once ?? [];
        const newlyArmed = requestedOnce.filter(intent => !previousOnce?.intents.some(entry => entry.state === 'armed'
            && isDeepStrictEqual(entry.once, intent)));
        if ((reseed || newlyArmed.length > 0) && input.source.kind === 'execution_run') {
            const frontier = input.executionRunFrontier;
            if (!frontier || !isDeepStrictEqual(frontier.source, input.source)
                || !await isExecutionRunFollowFrontierWitnessCurrentInTx(tx, frontier))
                return { ok: false, error: 'source_unavailable' };
            if (isExecutionRunTerminalStatus(frontier.status) && newlyArmed.some(intent => intent.kind === 'first_needs_you'))
                return { ok: false, error: 'source_unavailable' };
        }
        const persistentMutation = preferences.policy !== undefined;
        const followPolicy = preferences.policy ? serializeFollowPolicyV1(preferences.policy) : existing?.followPolicy ?? null;
        const following = persistentMutation || existing?.following === true;
        const hasPersistentFollow = persistentMutation || existing?.hasPersistentFollow === true;
        const raw = input.source.kind === 'discussion' ? { sourceDiscussionId: input.source.discussionId }
            : input.source.kind === 'workflow_run' ? { sourceWorkflowRunId: input.source.runId }
            : { sourceExecutionRunSessionId: 'sessionId' in input.source ? input.source.sessionId : null,
                sourceExecutionRunMachineId: 'machineId' in input.source ? input.source.machineId : null,
                sourceExecutionRunId: input.source.runId };
        const runFrontier = input.source.kind === 'execution_run' ? input.executionRunFrontier : undefined;
        const runOccurrence = runFrontier ? resolveExecutionRunFollowOccurrenceV1({ ...runFrontier,
            sessionId: 'sessionId' in runFrontier.source ? runFrontier.source.sessionId : null,
            ...('machineId' in runFrontier.source ? { machineId: runFrontier.source.machineId } : {}),
            runId: runFrontier.source.runId }) : null;
        const currentRunRequests = newlyArmed.length && runFrontier?.status === 'running'
            ? projectExecutionRunFollowRequestWitnesses(runFrontier.attention) : [];
        const baselineRunOriginal = currentRunRequests.length && runFrontier
            ? { source: runFrontier.source, permissionRequests: currentRunRequests }
            : runOccurrence?.original ?? null;
        const workflowRevision = input.source.kind === 'workflow_run' && (reseed || newlyArmed.length > 0)
            ? (await tx.automationRun.findUniqueOrThrow({ where: { id: input.source.runId }, select: { revision: true } })).revision : null;
        let notifyOnce = existing?.notifyOnce ?? null;
        if (preferences.once !== undefined || preferences.clearOnceDeliveries) {
            const intents: PersistedPersonalRunFollowOnceV1['intents'] = [];
            for (const intent of requestedOnce) {
                const retained = previousOnce?.intents.find(entry => entry.state === 'armed' && isDeepStrictEqual(entry.once, intent));
                if (retained) { intents.push(retained); continue; }
                const baseline: PersonalRunFollowOnceBaselineV1 = { original: input.source.kind === 'workflow_run'
                    && workflowRevision !== null && workflowRevision > 0 ? { source: input.source, revision: workflowRevision }
                    : baselineRunOriginal };
                if (intent.kind === 'output_ready') {
                    const output = runFrontier?.outputs?.find(output => isDeepStrictEqual(output.outputRef, intent.outputRef));
                    if (!output) return { ok: false, error: 'source_unavailable' };
                    if (intent.afterRevision !== undefined) baseline.outputRevision = intent.afterRevision;
                    else if (output.state === 'pending' || output.state === 'writing') baseline.outputRevision = output.revision;
                }
                intents.push({ state: 'armed', once: intent, baseline });
            }
            // Editing another control is not reading its accepted result.
            // Re-arming the same exact control deliberately replaces that receipt.
            if (preferences.once !== null && !preferences.clearOnceDeliveries) {
                const requestedKeys = new Set(requestedOnce.map(personalRunFollowOnceKeyV1));
                intents.push(...previousOnce?.intents.filter(entry => entry.state === 'fulfilled'
                    && !requestedKeys.has(personalRunFollowOnceKeyV1(entry.once))) ?? []);
            }
            notifyOnce = intents.length ? JSON.stringify({ v: 1, intents } satisfies PersistedPersonalRunFollowOnceV1) : null;
        }
        if (existing && existing.following === following && existing.hasPersistentFollow === hasPersistentFollow
            && existing.followPolicy === followPolicy && existing.notifyOnce === notifyOnce) {
            const follow = projectOtherAccountFollow(existing);
            if (!follow) return { ok: false, error: 'source_unavailable' };
            return { ok: true, value: { changed: false, follow } };
        }
        // A newly started detached Run can ask before its first personal Follow is saved.
        // Leave the current request eligible and preserve existing Follow reseeding.
        const firstDetachedFollow = !existing && input.source.kind === 'execution_run' && 'machineId' in input.source;
        const baseline = !reseed ? {} : input.source.kind === 'discussion'
            ? { deliveredDiscussionSeq: (await tx.discussion.findUniqueOrThrow({ where: { id: input.source.discussionId },
                select: { messageSeq: true } })).messageSeq }
            : input.source.kind === 'workflow_run'
                ? { deliveredWorkflowRunRevision: workflowRevision }
                : { deliveredExecutionRunTerminalEventId: input.executionRunFrontier?.terminalEventId ?? null,
                    deliveredExecutionRunPermissionKey: !firstDetachedFollow && runOccurrence && 'permissionRequests' in runOccurrence.original
                        ? deriveSessionFollowOriginalOccurrenceKeyV1(runOccurrence.original) : null };
        const row = await tx.accountSessionFollow.upsert({ where: { accountId_sourceKey: key },
            create: { accountId: input.accountId, sourceKey, ...raw, ...baseline,
                following, hasPersistentFollow, notifyOnce,
                includeInVoice: false, followPolicy },
            update: { following, hasPersistentFollow, notifyOnce, followPolicy,
                ...(persistentMutation ? { includeInVoice: false } : {}), ...baseline },
            select: FOLLOW_SELECT });
        if (!isDeepStrictEqual(sourceFromAccountFollow(row), input.source))
            throw new Error('Account Follow Run source digest collision');
        const follow = projectOtherAccountFollow(row);
        if (!follow) throw new Error('Account Follow source update lost exact identity');
        await markSessionFollowsChangedInTx(tx, { accountId: input.accountId });
        return { ok: true, value: { changed: true, follow } };
    });
}

/** Explicit generic Unfollow suppresses future effects without requiring a now-lost source grant. */
export async function removeOtherAccountFollow(input: Readonly<{
    accountId: string; source: OtherAccountSource; authentication: SessionAccessAuthentication;
}>): Promise<AccountFollowResult<Readonly<{ changed: boolean }>>> {
    return inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [input.accountId], { includeSingleAccount: true });
        if (!await activeAccount(tx, input.accountId)) return { ok: false, error: 'account_inactive' };
        const key = { accountId: input.accountId, sourceKey: sourceKeyForSessionFollowSourceV1(input.source) };
        const existing = await tx.accountSessionFollow.findUnique({ where: { accountId_sourceKey: key }, select: FOLLOW_SELECT });
        if (existing && !isDeepStrictEqual(sourceFromAccountFollow(existing), input.source))
            throw new Error('Account Follow Run source digest collision');
        if (!existing && !await canReadFollowSourceInTx(tx, input)) return { ok: false, error: 'source_not_found' };
        if (existing?.following === false && existing.hasPersistentFollow && existing.notifyOnce === null)
            return { ok: true, value: { changed: false } };
        const raw = input.source.kind === 'discussion' ? { sourceDiscussionId: input.source.discussionId }
            : input.source.kind === 'workflow_run' ? { sourceWorkflowRunId: input.source.runId }
            : { sourceExecutionRunSessionId: 'sessionId' in input.source ? input.source.sessionId : null,
                sourceExecutionRunMachineId: 'machineId' in input.source ? input.source.machineId : null,
                sourceExecutionRunId: input.source.runId };
        await tx.accountSessionFollow.upsert({ where: { accountId_sourceKey: key },
            create: { ...key, ...raw, following: false, hasPersistentFollow: true,
                includeInVoice: false, followPolicy: serializeFollowPolicyV1({ preset: 'quiet' }), notifyOnce: null },
            update: { following: false, hasPersistentFollow: true,
                includeInVoice: false, followPolicy: serializeFollowPolicyV1({ preset: 'quiet' }), notifyOnce: null },
            select: { id: true } });
        await markSessionFollowsChangedInTx(tx, { accountId: input.accountId });
        return { ok: true, value: { changed: true } };
    });
}

/** Reads the authenticated Account's own Follow choice and default after current Session read admission. */
export async function getAccountSessionFollow(input: Readonly<{ accountId: string; sessionId: string; authentication: SessionAccessAuthentication }>): Promise<AccountFollowResult<GetSessionFollowResponse>> {
    return await captureReadSnapshot<AccountFollowResult<GetSessionFollowResponse>>(async tx => {
        const account = await activeAccount(tx, input.accountId);
        if (!account) return { ok: false, error: "account_inactive" };
        const session = await readableSession(tx, input);
        if (!session) return { ok: false, error: "session_not_found" };
        const key = { accountId: input.accountId, sessionId: input.sessionId };
        const row = await tx.accountSessionFollow.findUnique({ where: { accountId_sessionId: key }, select: FOLLOW_SELECT });
        const defaultRulePolicy = session.archivedAt === null ? projectSessionFollowDefaultPolicyV1({
            preferences: projectPreferences(account),
            relationships: projectSessionFollowDefaultRelationshipsV1({
                responsibleForMe: session.responsibleAccountId === input.accountId,
                relationshipKinds: session.relationshipKinds,
            }),
            hasPersistentFollow: projectSessionFollowFactsV1(row).notificationLevel !== null,
        }) : undefined;
        return { ok: true, value: {
            follow: row ? projectAccountSessionFollow(row) : null,
            isSessionOwner: session.accountId === input.accountId,
            ...(defaultRulePolicy ? { defaultRulePolicy } : {}),
            capabilities: { manageFollow: true },
            voiceInitialSnapshotPending: isVoiceInitialSnapshotPending(row),
        } };
    });
}

/** Replaces a personal Follow choice and seeds newly entered tracking through its canonical owner. */
export async function setAccountSessionFollow(input: Readonly<{
    accountId: string; sessionId: string; preferences: SetSessionFollowRequest;
    authentication: SessionAccessAuthentication;
}>): Promise<AccountFollowResult<Readonly<{
    changed: boolean;
    follow: AccountSessionFollowV1;
    voiceInitialSnapshotPending: boolean;
}>>> {
    const parsed = SetSessionFollowRequestSchema.safeParse(input.preferences);
    if (!parsed.success) return { ok: false, error: "invalid_parameters" };
    const preferences = parsed.data;
    return await inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [input.accountId], { includeSingleAccount: true });
        if (!await activeAccount(tx, input.accountId)) return { ok: false, error: "account_inactive" };
        const session = await readableSession(tx, input);
        if (!session) return { ok: false, error: "session_not_found" };
        if (session.archivedAt !== null) return { ok: false, error: "session_archived" };
        const key = { accountId: input.accountId, sessionId: input.sessionId };
        const existing = await tx.accountSessionFollow.findUnique({ where: { accountId_sessionId: key }, select: FOLLOW_SELECT });
        const persistentMutation = preferences.policy !== undefined || preferences.notificationLevel !== undefined;
        // Scalar edits are ingress only; persistence has one policy authority.
        const policyWrite = preferences.policy !== undefined ? { followPolicy: JSON.stringify(preferences.policy) }
            : preferences.notificationLevel !== undefined ? { followPolicy: serializeFollowPolicyV1(normalizeAccountFollowNotificationChoiceV1({
                notificationLevel: preferences.notificationLevel, includeInVoice: preferences.includeInVoice === true,
            })) } : {};
        let notifyOnce = existing?.notifyOnce ?? null;
        if (preferences.once !== undefined) {
            if (preferences.once === null) notifyOnce = null;
            else {
                const source = await tx.session.findUniqueOrThrow({
                    where: { id: input.sessionId }, select: { ...SESSION_FINISHED_TURN_SELECT, ...SESSION_FOLLOW_SOURCE_FRONTIER_SELECT },
                });
                const armed: PersistedPersonalFollowOnceV1 = { v: 1, state: 'armed', once: preferences.once,
                    baseline: readCurrentSourceSessionFollowFrontier(source) };
                const previous = parsePersistedPersonalFollowOnceV1(existing?.notifyOnce);
                const sameWish = previous !== null && isDeepStrictEqual(previous.once, preferences.once);
                // Retrying an unchanged intent does not move its needs-you baseline.
                notifyOnce = sameWish && previous.state === 'armed' ? existing!.notifyOnce : JSON.stringify(armed);
                if (preferences.once.kind === 'turn_finished') {
                    const { sourceTurnId } = preferences.once;
                    const status = source.latestTurnStatus;
                    const event = status === 'completed' ? 'ready' : status === 'failed' || status === 'cancelled' ? status : null;
                    if (!hasSessionTranscriptPublicationLiveFacts(source) || source.latestTurnId !== sourceTurnId
                        || (status !== 'in_progress' && event === null)) {
                        return { ok: false, error: 'invalid_parameters' };
                    }
                    if (sameWish && previous.state === 'fulfilled') notifyOnce = existing!.notifyOnce;
                    else if (event !== null && (event !== 'ready' || await readSessionFinishedTurnInTx(tx, source, Date.now()) === sourceTurnId)) {
                        await scheduleSessionTurnFollowAlertInTx(tx, {
                            sessionId: input.sessionId, targetAccountIds: [input.accountId],
                            onceOccurrence: { event, turnId: sourceTurnId, agentStateVersion: source.agentStateVersion, transcriptSeq: source.seq },
                        });
                    }
                }
            }
        }
        const includeInVoice = persistentMutation ? false : existing?.includeInVoice ?? false;
        const following = persistentMutation ? true : existing?.following ?? false;
        const hasPersistentFollow = persistentMutation || existing?.hasPersistentFollow === true;
        const followPolicy = 'followPolicy' in policyWrite ? policyWrite.followPolicy : existing?.followPolicy ?? null;
        if (existing && existing.following === following
            && existing.includeInVoice === includeInVoice && existing.followPolicy === followPolicy && existing.notifyOnce === notifyOnce
            && existing.hasPersistentFollow === hasPersistentFollow) {
            return { ok: true, value: {
                changed: false,
                follow: projectAccountSessionFollow(existing),
                voiceInitialSnapshotPending: isVoiceInitialSnapshotPending(existing),
            } };
        }
        const wasTracked = await isSessionPersonallyTrackedInTx(tx, { ...key, ownerAccountId: session.accountId });
        const voiceSelected = resolveAccountVoiceSelection({ includeInVoice, followPolicy }) !== null;
        const previouslySelected = existing !== null && resolveAccountVoiceSelection(existing) !== null;
        const row = await tx.accountSessionFollow.upsert({
            where: { accountId_sessionId: key },
            create: { ...key, following, hasPersistentFollow, includeInVoice, followPolicy, notifyOnce, voiceDeliveredFrontier: null },
            update: { following, hasPersistentFollow, includeInVoice, followPolicy, notifyOnce,
                ...(!voiceSelected || !previouslySelected
                    ? { voiceDeliveredFrontier: null } : {}) },
            select: FOLLOW_SELECT,
        });
        if (persistentMutation) await beginViewerReadTrackingOnFollowEntryInTx({ tx, ...key, wasTracked, authentication: input.authentication });
        await markSessionFollowsChangedInTx(tx, { accountId: input.accountId });
        return { ok: true, value: {
            changed: true,
            follow: projectAccountSessionFollow(row),
            voiceInitialSnapshotPending: isVoiceInitialSnapshotPending(row),
        } };
    });
}

/**
 * A person who may answer a Session's permission requests has to hear about them,
 * so receiving "Can approve" also follows the Session. A choice the person already
 * made, Unfollow included, stays. The caller owns the grant and its Account locks.
 */
export async function followSessionAsApproverInTx(tx: Tx, input: Readonly<{
    accountId: string; sessionId: string; sessionOwnerAccountId: string;
}>): Promise<void> {
    if (!await isServerFeatureEnabledForHome('sessions.following', { tx })) return;
    const key = { accountId: input.accountId, sessionId: input.sessionId };
    const existing = await tx.accountSessionFollow.findUnique({ where: { accountId_sessionId: key }, select: { hasPersistentFollow: true } });
    if (existing?.hasPersistentFollow) return;
    const wasTracked = await isSessionPersonallyTrackedInTx(tx, { ...key, ownerAccountId: input.sessionOwnerAccountId });
    const follow = {
        following: true, hasPersistentFollow: true,
        followPolicy: serializeFollowPolicyV1(normalizeAccountFollowNotificationChoiceV1({ notificationLevel: 'important', includeInVoice: false })),
    };
    await tx.accountSessionFollow.upsert({ where: { accountId_sessionId: key }, create: { ...key, ...follow }, update: follow, select: { id: true } });
    await beginViewerReadTrackingOnFollowEntryInTx({ tx, ...key, wasTracked });
    await markSessionFollowsChangedInTx(tx, { accountId: input.accountId });
}

/** Explicit Unfollow persists suppression, including after visibility loss, without disclosing a Session. */
export async function removeAccountSessionFollow(input: Readonly<{ accountId: string; sessionId: string; authentication: SessionAccessAuthentication }>): Promise<AccountFollowResult<Readonly<{ changed: boolean }>>> {
    return await inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [input.accountId], { includeSingleAccount: true });
        if (!await activeAccount(tx, input.accountId)) return { ok: false, error: "account_inactive" };
        const key = { accountId: input.accountId, sessionId: input.sessionId };
        const existing = await tx.accountSessionFollow.findUnique({ where: { accountId_sessionId: key }, select: FOLLOW_SELECT });
        if (!existing && !await readableSession(tx, input)) return { ok: false, error: "session_not_found" };
        if (existing && existing.hasPersistentFollow && !existing.following && existing.notifyOnce === null) return { ok: true, value: { changed: false } };
        const { notificationLevel: _notificationLevel, ...unfollowState } = EXPLICIT_SESSION_UNFOLLOW_STATE_V1;
        const suppressed = { ...unfollowState, hasPersistentFollow: true, followPolicy: null, notifyOnce: null, voiceDeliveredFrontier: null };
        await tx.accountSessionFollow.upsert({ where: { accountId_sessionId: key }, create: { ...key, ...suppressed }, update: suppressed, select: { id: true } });
        await markSessionFollowsChangedInTx(tx, { accountId: input.accountId });
        return { ok: true, value: { changed: true } };
    });
}

/**
 * Settles an accepted personal effect against the exact armed intent. The
 * fulfilled source reference keeps that one Inbox item available without
 * changing persistent interest, suppression, Voice or private read state.
 */
export async function consumeAccountSessionFollowOnceInTx(tx: Tx, input: Readonly<{
    accountId: string;
    sessionId: string;
    expectedOnce: string;
    accepted: boolean;
    occurrence: PersonalFollowOnceOccurrenceV1;
}>): Promise<boolean> {
    if (!input.accepted) return false;
    const armed = parsePersistedPersonalFollowOnceV1(input.expectedOnce);
    if (armed?.state !== 'armed' || !matchesPersonalFollowOnceOccurrenceV1({ ...armed, occurrence: input.occurrence })) return false;
    const { turnId } = input.occurrence;
    if (armed.once.kind === 'turn_finished' && turnId && turnId !== armed.once.sourceTurnId) {
        const sourceTurnId = armed.once.sourceTurnId;
        const turns = await tx.sessionTurn.findMany({
            where: { sessionId: input.sessionId, turnId: { in: [sourceTurnId, turnId] } },
            select: { turnId: true, startedAt: true },
        });
        const source = turns.find(turn => turn.turnId === sourceTurnId);
        const occurrence = turns.find(turn => turn.turnId === turnId);
        if (!source || !occurrence || occurrence.startedAt < source.startedAt) return false;
    }
    const { helpersOut: _helpersOut, ...deliveredOccurrence } = input.occurrence;
    const changed = await tx.accountSessionFollow.updateMany({
        where: { accountId: input.accountId, sessionId: input.sessionId, notifyOnce: input.expectedOnce },
        data: { notifyOnce: JSON.stringify({ ...armed, state: 'fulfilled', occurrence: deliveredOccurrence } satisfies PersistedPersonalFollowOnceV1) },
    });
    if (changed.count !== 1) return false;
    await markSessionFollowsChangedInTx(tx, { accountId: input.accountId });
    return true;
}

/** Accepts one source-backed Inbox reference after fresh background admission. */
export async function acceptAccountSessionFollowOnceDelivery(input: Readonly<{
    accountId: string; sessionId: string; expectedOnce: string; occurrence: PersonalFollowOnceOccurrenceV1;
}>): Promise<boolean> {
    return inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [input.accountId], { includeSingleAccount: true });
        if (!await activeAccount(tx, input.accountId)) return false;
        const session = await readableSession(tx, { ...input, authentication: teamReachAuthentication() });
        if (!session || session.archivedAt !== null) return false;
        if (await isDeliveryMutedInTx(tx, {
            receiver: { kind: 'account' }, accountId: input.accountId,
            candidate: { senderSessionId: input.sessionId, source: { kind: 'session', sessionId: input.sessionId } },
        }) !== false) return false;
        return acceptAccountSessionFollowOnceDeliveryInTx(tx, input);
    });
}

/** Caller owns recipient admission and Account publication locks in this transaction. */
export async function acceptAccountSessionFollowOnceDeliveryInTx(tx: Tx, input: Readonly<{
    accountId: string; sessionId: string; expectedOnce: string; occurrence: PersonalFollowOnceOccurrenceV1;
}>): Promise<boolean> {
    const event = input.occurrence.event;
    if (event === 'permission_required' || event === 'user_action_required') {
        // A later encrypted state cannot prove the original request is live.
        const source = await tx.session.findUnique({ where: { id: input.sessionId }, select: { agentStateVersion: true } });
        if (source?.agentStateVersion !== input.occurrence.agentStateVersion) return false;
    } else if (input.occurrence.wakeExit) {
        // A confirmed exit can interrupt a wake after its foreground turn succeeded.
        const session = await tx.session.findUnique({ where: { id: input.sessionId },
            select: { latestTurnId: true, latestTurnStatus: true, runtimeActivityScheduledWake: true },
        });
        if (!session || session.latestTurnId !== input.occurrence.turnId || session.latestTurnStatus !== 'completed') return false;
        const wake = SessionRuntimeScheduledWakeSchema.safeParse(session.runtimeActivityScheduledWake).data;
        if (event === 'failed' ? wake?.outcome !== 'failed' : event !== 'cancelled' || wake?.outcome !== 'stopped') return false;
    } else {
        if (!input.occurrence.turnId || event !== 'ready' && event !== 'failed' && event !== 'cancelled') return false;
        const turn = await tx.sessionTurn.findUnique({ where: { sessionId_turnId: {
            sessionId: input.sessionId, turnId: input.occurrence.turnId,
        } }, select: { status: true } });
        if (turn?.status !== (event === 'ready' ? 'completed' : event)) return false;
    }
    return consumeAccountSessionFollowOnceInTx(tx, { ...input, accepted: true });
}

/** Explicit mark-read clears only the fulfilled request it observed for each Session. */
export async function clearFulfilledAccountSessionFollowOnceBatchInTx(tx: Tx, input: Readonly<{
    accountId: string;
    requests: readonly Readonly<{ sessionId: string; notifyOnce: string; shownSessionSeq?: number }>[];
}>): Promise<ReadonlySet<string>> {
    const { accountId } = input;
    const fulfilled = input.requests.flatMap(({ sessionId, notifyOnce, shownSessionSeq }) => {
        const stored = parsePersistedPersonalFollowOnceV1(notifyOnce);
        if (stored?.state !== 'fulfilled') return [];
        const { transcriptSeq } = stored.occurrence;
        if (shownSessionSeq !== undefined && (transcriptSeq === undefined || transcriptSeq > shownSessionSeq)) return [];
        return [{ sessionId, notifyOnce }];
    });
    const cleared = new Set<string>();
    for (const chunk of portableQueryChunks({ values: fulfilled, bindingsPerValue: 2, fixedBindings: 1 })) {
        const { count } = await tx.accountSessionFollow.updateMany({
            where: { accountId, OR: [...chunk] },
            data: { notifyOnce: null },
        });
        if (count === 0) continue;
        if (count === chunk.length) {
            for (const { sessionId } of chunk) cleared.add(sessionId);
            continue;
        }
        const rows = await tx.accountSessionFollow.findMany({
            where: { accountId, sessionId: { in: chunk.map(item => item.sessionId) }, notifyOnce: null },
            select: { sessionId: true },
        });
        for (const { sessionId } of rows) if (sessionId !== null) cleared.add(sessionId);
    }
    if (cleared.size > 0) await markSessionFollowsChangedInTx(tx, { accountId });
    return cleared;
}

/** Atomically replaces one Home's durable Include in Voice membership. */
export async function replaceAccountSessionVoiceInclusions(input: Readonly<{
    accountId: string;
    sessionIds: readonly string[];
    authentication: SessionAccessAuthentication;
}>): Promise<AccountFollowResult<Readonly<{ changed: boolean; sessionIds: string[] }>>> {
    const parsed = ReplaceSessionVoiceInclusionsRequestSchema.safeParse({ sessionIds: input.sessionIds });
    if (!parsed.success) return { ok: false, error: "invalid_parameters" };
    const sessionIds = [...new Set(parsed.data.sessionIds)].sort();
    return await inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [input.accountId], { includeSingleAccount: true });
        if (!await activeAccount(tx, input.accountId)) return { ok: false, error: "account_inactive" };
        const sessions = new Map<string, Readonly<{ accountId: string; archivedAt: Date | null; visibleSessionSeq: number }>>();
        if (sessionIds.length > 0) {
            const projectionContext = await readSessionAccessProjectionContextInTx(tx, [input.accountId]);
            const select = withSessionContentSelect({
                ...buildSessionAccessProjectionSelect(input.accountId, projectionContext),
                id: true,
                accountId: true,
                archivedAt: true,
                seq: true,
            });
            const rowsById = new Map<string, Readonly<{ accountId: string; archivedAt: Date | null; visibleSessionSeq: number }>>();
            const readableById = new Set<string>();
            for (let offset = 0; offset < sessionIds.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
                const batch = sessionIds.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE);
                const rows = await tx.session.findMany({
                    where: { id: { in: batch } },
                    select,
                }).then(decodeSessionStoredContent);
                const access = await resolveSessionAccessForRowsInTx(tx, {
                    accountId: input.accountId,
                    authentication: input.authentication,
                }, rows);
                for (const row of rows) {
                    rowsById.set(row.id, {
                        accountId: row.accountId,
                        archivedAt: row.archivedAt,
                        visibleSessionSeq: resolveVisibleSessionSeq(row),
                    });
                    const decision = access.get(row.id);
                    if (decision?.status === 'allowed' && decision.access.capabilities.readTranscript === true) {
                        readableById.add(row.id);
                    }
                }
            }
            for (const sessionId of sessionIds) {
                const session = readableById.has(sessionId) ? rowsById.get(sessionId) : undefined;
                if (!session) return { ok: false, error: "session_not_found" };
                if (session.archivedAt !== null) return { ok: false, error: "session_archived" };
                sessions.set(sessionId, session);
            }
        }
        const desired = new Set(sessionIds);
        const existing = (await tx.accountSessionFollow.findMany({
            where: { accountId: input.accountId, sessionId: { not: null } },
            select: FOLLOW_SELECT,
        })).filter((row): row is typeof row & { sessionId: string } => row.sessionId !== null);
        const existingBySessionId = new Map(existing.map(row => [row.sessionId, row] as const));
        let changed = false;
        const noPolicyRemovalSessionIds: string[] = [];
        const policyRemovalsByJson = new Map<string, string[]>();
        for (const row of existing) {
            if (!row.following || desired.has(row.sessionId)) continue;
            if (resolveAccountVoiceSelection(row) === null && !row.includeInVoice) continue;
            const policy = projectPersonalFollowCustodyV1(row).policy;
            if (!policy) {
                noPolicyRemovalSessionIds.push(row.sessionId);
            } else {
                const serializedFollowPolicy = JSON.stringify(editFollowPolicyV1(policy, { kind: 'voice', enabled: false }));
                const bucket = policyRemovalsByJson.get(serializedFollowPolicy);
                if (bucket) bucket.push(row.sessionId);
                else policyRemovalsByJson.set(serializedFollowPolicy, [row.sessionId]);
            }
            changed = true;
        }
        if (noPolicyRemovalSessionIds.length > 0) {
            for (const chunk of portableQueryChunks({ values: noPolicyRemovalSessionIds, bindingsPerValue: 1, fixedBindings: 3 })) {
                await tx.accountSessionFollow.updateMany({
                    where: { accountId: input.accountId, sessionId: { in: [...chunk] } },
                    data: { includeInVoice: false, voiceDeliveredFrontier: null },
                });
            }
        }
        for (const [followPolicy, removalSessionIds] of policyRemovalsByJson) {
            for (const chunk of portableQueryChunks({ values: removalSessionIds, bindingsPerValue: 1, fixedBindings: 4 })) {
                await tx.accountSessionFollow.updateMany({
                    where: { accountId: input.accountId, sessionId: { in: [...chunk] } },
                    data: { includeInVoice: false, voiceDeliveredFrontier: null, followPolicy },
                });
            }
        }
        const newFollowRows: Array<{
            accountId: string;
            sessionId: string;
            following: true;
            includeInVoice: false;
            followPolicy: string;
            voiceDeliveredFrontier: null;
        }> = [];
        const existingUpdatesByPolicy = new Map<string, string[]>();
        const trackingEntries: Array<Readonly<{ sessionId: string; wasTracked: boolean; visibleSessionSeq: number }>> = [];
        for (const sessionId of sessionIds) {
            const key = { accountId: input.accountId, sessionId };
            const row = existingBySessionId.get(sessionId);
            if (row?.following && resolveAccountVoiceSelection(row) !== null) continue;
            const policy = row?.following ? projectPersonalFollowCustodyV1(row).policy : undefined;
            const voicePolicy = policy ? editFollowPolicyV1(policy, { kind: 'voice', enabled: true })
                : normalizeAccountFollowNotificationChoiceV1({ notificationLevel: 'none', includeInVoice: true });
            if (row?.following && !row.includeInVoice && policy && voicePolicy && isFollowPolicyEqualV1(policy, voicePolicy)) continue;
            const session = sessions.get(sessionId)!;
            const wasTracked = isSessionPersonallyTrackedV1({
                ownerAccountId: session.accountId,
                viewerAccountId: input.accountId,
                followFacts: projectSessionFollowFactsV1(row ?? null),
            });
            const serializedPolicy = serializeFollowPolicyV1(voicePolicy);
            if (!row) {
                newFollowRows.push({
                    ...key,
                    following: true,
                    includeInVoice: false,
                    followPolicy: serializedPolicy,
                    voiceDeliveredFrontier: null,
                });
            } else {
                const bucket = existingUpdatesByPolicy.get(serializedPolicy);
                if (bucket) bucket.push(sessionId);
                else existingUpdatesByPolicy.set(serializedPolicy, [sessionId]);
            }
            if (!wasTracked) {
                trackingEntries.push({ sessionId, wasTracked, visibleSessionSeq: session.visibleSessionSeq });
            }
            changed = true;
        }
        for (const [followPolicy, updateSessionIds] of existingUpdatesByPolicy) {
            for (const chunk of portableQueryChunks({ values: updateSessionIds, bindingsPerValue: 1, fixedBindings: 6 })) {
                await tx.accountSessionFollow.updateMany({
                    where: { accountId: input.accountId, sessionId: { in: [...chunk] } },
                    data: {
                        following: true,
                        hasPersistentFollow: true,
                        includeInVoice: false,
                        followPolicy,
                        voiceDeliveredFrontier: null,
                    },
                });
            }
        }
        if (newFollowRows.length > 0) {
            for (const chunk of portableQueryChunks({ values: newFollowRows, bindingsPerValue: 8, fixedBindings: 0 })) {
                await tx.accountSessionFollow.createMany({ data: [...chunk] });
            }
        }
        if (trackingEntries.length > 0) {
            await beginViewerReadTrackingOnFollowEntriesInTx({
                tx,
                accountId: input.accountId,
                entries: trackingEntries,
            });
        }
        if (changed) await markSessionFollowsChangedInTx(tx, { accountId: input.accountId });
        return { ok: true, value: { changed, sessionIds } };
    });
}

/** Reads relationship default rules and creation policies through their private Account owner. */
export async function getSessionAutoFollowPreferences(input: Readonly<{ accountId: string }>): Promise<AccountFollowResult<SessionAutoFollowPreferencesV1>> {
    return await inReadSnapshot(async tx => {
        const account = await activeAccount(tx, input.accountId);
        return account ? { ok: true, value: { ...projectPreferences(account),
            ...await readAccountFollowCreationPreferencesInTx(tx, input.accountId) } } : { ok: false, error: "account_inactive" };
    });
}

/** Updates default rules and creation policies without scanning or mutating existing Sessions. */
export async function setSessionAutoFollowPreferences(input: Readonly<{
    accountId: string; preferences: SessionAutoFollowPreferencesPatchV1;
}>): Promise<AccountFollowResult<SessionAutoFollowPreferencesV1>> {
    return await inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [input.accountId], { includeSingleAccount: true, intent: 'serializing' });
        const account = await activeAccount(tx, input.accountId);
        if (!account) return { ok: false, error: "account_inactive" };
        const current = projectPreferences(account);
        const preferences = input.preferences;
        const next = {
            assigned: preferences.assigned ?? current.assigned,
            direct: preferences.direct ?? current.direct,
            team: preferences.team ?? current.team,
            group: preferences.group ?? current.group,
        };
        const creation = await updateAccountFollowCreationPreferencesInTx(tx, { accountId: input.accountId, patch: {
            ...(preferences.managerPolicy ? { managerPolicy: preferences.managerPolicy } : {}),
            ...(preferences.runReportPolicy ? { runReportPolicy: preferences.runReportPolicy } : {}),
            ...(preferences.discussionReceivePolicy ? { discussionReceivePolicy: preferences.discussionReceivePolicy } : {}),
        } });
        const relationshipsChanged = SESSION_AUTO_FOLLOW_TRIGGERS_V1.some(key => current[key] !== next[key]);
        if (relationshipsChanged) {
            await tx.account.update({ where: { id: input.accountId }, data: {
                sessionAutoFollowAssigned: next.assigned, sessionAutoFollowDirect: next.direct,
                sessionAutoFollowTeam: next.team, sessionAutoFollowGroup: next.group,
            }, select: { id: true } });
        }
        if (relationshipsChanged || creation.changed) await markSessionFollowsChangedInTx(tx, { accountId: input.accountId });
        return { ok: true, value: { ...next, ...creation.policies } };
    });
}


/** Final effective read loss contracts active interest; explicit user suppression remains intact. */
export async function removeAccountSessionFollowsOnAccessLossInTx(tx: Tx, input: Readonly<{
    sessionId: string; accountIds: readonly string[];
}>): Promise<number> {
    return removeRevokedAccountSessionFollowsInTx(tx, new Map([[input.sessionId, input.accountIds]]), async candidates => {
        const access = await resolveStructuralSessionAccessForAccountsInTx(tx, {
            sessionId: input.sessionId, accountIds: candidates.map(row => row.accountId),
        });
        return candidates.filter(({ accountId }) => access.get(accountId)?.capabilities.readTranscript !== true);
    });
}

type SessionFollowAccount = Readonly<{ sessionId: string; accountId: string }>;

/** Reconcile the exact Account/Session pairs whose transition revoked read access. */
export async function removeRevokedAccountSessionFollowsInTx(
    tx: Tx,
    accountIdsBySession: ReadonlyMap<string, readonly string[]>,
    resolveRevoked?: (candidates: readonly SessionFollowAccount[]) => Promise<readonly SessionFollowAccount[]>,
): Promise<number> {
    const scopes = [...accountIdsBySession].flatMap(([sessionId, accountIds]) =>
        portableQueryChunks({ values: [...new Set(accountIds)], bindingsPerValue: 1, fixedBindings: 3 })
            .map(accountChunk => ({ sessionId, accountId: { in: [...accountChunk] } })));
    const candidates: SessionFollowAccount[] = [];
    for (const chunk of portableQueryChunks({ values: scopes, bindingsPerValue: scope => scope.accountId.in.length + 1, fixedBindings: 2 })) {
        const rows = await tx.accountSessionFollow.findMany({
            where: { AND: [{ OR: [...chunk] }, { OR: [{ following: true }, { notifyOnce: { not: null } }] }] },
            select: { sessionId: true, accountId: true },
        });
        for (const { sessionId, accountId } of rows) {
            if (sessionId !== null) candidates.push({ sessionId, accountId });
        }
    }
    if (candidates.length === 0) return 0;
    const revoked = resolveRevoked ? await resolveRevoked(candidates) : candidates;
    if (revoked.length === 0) return 0;
    let removedCount = 0;
    for (const chunk of portableQueryChunks({ values: revoked, bindingsPerValue: 2, fixedBindings: 2 })) {
        const result = await tx.accountSessionFollow.deleteMany({
            where: { AND: [{ OR: [...chunk] }, { OR: [
                { following: true },
                { hasPersistentFollow: false, notifyOnce: { not: null } },
            ] }] },
        });
        removedCount += result.count;
        // A reminder may also be armed on an explicit suppression. Keep the suppression.
        await tx.accountSessionFollow.updateMany({
            where: { OR: [...chunk], notifyOnce: { not: null } },
            data: { notifyOnce: null },
        });
    }
    await markSessionFollowsChangedForAccountsInTx(tx, [...new Set(revoked.map(row => row.accountId))]);
    return removedCount;
}

const VOICE_SOURCE_SELECT = {
    ...SESSION_FOLLOW_SOURCE_FRONTIER_SELECT,
    id: true,
    archivedAt: true,
} as const;

export type PendingAccountVoiceFollowObservationV1 = Readonly<{
    sourceSessionId: string;
    voiceSessionId: string;
    expected: SessionFollowFrontierV1 | null;
    observed: SessionFollowFrontierV1;
    policy?: FollowPolicyV1;
}>;

/** Content-free Account Voice observer; null means one current snapshot is pending. */
export async function observePendingAccountVoiceFollowInTx(tx: Tx, input: Readonly<{
    accountId: string;
    voiceSessionId: string;
    authentication: SessionAccessAuthentication;
    runtimeAuthority?: CurrentAccountVoiceExecutionRunAuthority;
}>): Promise<readonly PendingAccountVoiceFollowObservationV1[] | null> {
    if (!await activeAccount(tx, input.accountId)) return null;
    if (!await hasCurrentPrivateAccountVoicePublisherInTx(tx, input)) return null;
    const muteScopes = await readDeliveryMuteScopesInTx(tx, { receiver: { kind: 'account' }, accountId: input.accountId });
    if (muteScopes === null) return null;
    const follows = await tx.accountSessionFollow.findMany({
        where: { accountId: input.accountId, following: true, sessionId: { not: null },
            OR: [{ includeInVoice: true }, { followPolicy: { not: null } }] },
        select: { sessionId: true, voiceDeliveredFrontier: true, includeInVoice: true, followPolicy: true },
        orderBy: { sessionId: 'asc' },
    });
    const candidates = follows.flatMap(follow => {
        if (follow.sessionId === null || follow.sessionId === input.voiceSessionId) return [];
        const selection = resolveAccountVoiceSelection(follow);
        if (!selection || isFollowDeliveryMutedV1(muteScopes, {
            senderSessionId: follow.sessionId, source: { kind: 'session', sessionId: follow.sessionId },
        })) return [];
        const expected = follow.voiceDeliveredFrontier === null
            ? null
            : parsePersistedSessionFollowFrontierV1(follow.voiceDeliveredFrontier);
        // Malformed persisted bytes fail closed; null alone is the pending-current sentinel.
        if (follow.voiceDeliveredFrontier !== null && expected === null) return [];
        return [{ sessionId: follow.sessionId, selection, expected }];
    });
    if (candidates.length === 0) return [];
    const projectionContext = await readSessionAccessProjectionContextInTx(tx, [input.accountId]);
    const select = withSessionContentSelect({
        ...buildSessionAccessProjectionSelect(input.accountId, projectionContext), ...VOICE_SOURCE_SELECT,
    });
    const pending: PendingAccountVoiceFollowObservationV1[] = [];
    for (let offset = 0; offset < candidates.length; offset += SESSION_ACCESS_SESSION_BATCH_SIZE) {
        const batch = candidates.slice(offset, offset + SESSION_ACCESS_SESSION_BATCH_SIZE);
        const sources = await tx.session.findMany({
            where: { id: { in: batch.map(candidate => candidate.sessionId) }, archivedAt: null },
            select,
        }).then(decodeSessionStoredContent);
        const access = await resolveSessionAccessForRowsInTx(tx, {
            accountId: input.accountId, authentication: input.authentication,
        }, sources);
        const byId = new Map(sources.map(source => [source.id, source]));
        for (const { sessionId, selection, expected } of batch) {
            const source = byId.get(sessionId);
            const decision = access.get(sessionId);
            if (!source || decision?.status !== 'allowed' || !decision.access.capabilities.readTranscript) continue;
            const observed = readCurrentSourceSessionFollowFrontier(source);
            if (expected !== null && compareSessionFollowFrontierProgressV1(expected, observed) !== 'ahead') continue;
            pending.push({ sourceSessionId: source.id, voiceSessionId: input.voiceSessionId, expected, observed, ...selection });
        }
    }
    return pending;
}

export type AccountVoiceFollowAcknowledgeRejection =
    | 'forbidden'
    | 'not_followed'
    | 'session_archived'
    | 'stale_expected_frontier'
    | 'stale_terminal_turn'
    | 'invalid_consumed_frontier'
    | 'provider_acceptance_unverified'
    | 'source_forbidden';

export async function acknowledgeAccountVoiceFollowInTx(tx: Tx, input: Readonly<{
    accountId: string;
    voiceSessionId: string;
    sourceSessionId: string;
    expected: SessionFollowFrontierV1 | null;
    observed: SessionFollowFrontierV1;
    consumed: SessionFollowFrontierV1;
    policy?: FollowPolicyV1;
    acceptance: Readonly<{ localInputId: string; userMessageSeq: number | null }>;
    authentication: SessionAccessAuthentication;
    runtimeAuthority?: CurrentAccountVoiceExecutionRunAuthority;
}>): Promise<Readonly<{ ok: true; delivered: SessionFollowFrontierV1 }>
    | Readonly<{ ok: false; rejection: AccountVoiceFollowAcknowledgeRejection }>> {
    if (!await activeAccount(tx, input.accountId)) return { ok: false, rejection: 'forbidden' };
    if (!await hasCurrentPrivateAccountVoicePublisherInTx(tx, input)) return { ok: false, rejection: 'forbidden' };
    if (
        !input.acceptance
        || typeof input.acceptance.localInputId !== 'string'
        || input.acceptance.localInputId.trim().length === 0
        || !(
            input.acceptance.userMessageSeq === null
            || Number.isSafeInteger(input.acceptance.userMessageSeq) && input.acceptance.userMessageSeq >= 0
        )
    ) return { ok: false, rejection: 'provider_acceptance_unverified' };
    if (!await hasCanonicalFollowProviderInputAcceptanceInTx(tx, {
        destinationSessionId: input.voiceSessionId,
        localInputId: input.acceptance.localInputId,
        userMessageSeq: input.acceptance.userMessageSeq,
    })) return { ok: false, rejection: 'provider_acceptance_unverified' };
    const source = await tx.session.findUnique({ where: { id: input.sourceSessionId }, select: withSessionContentSelect(VOICE_SOURCE_SELECT) }).then(decodeSessionStoredContent);
    if (!source) return { ok: false, rejection: 'not_followed' };
    if (source.archivedAt !== null) return { ok: false, rejection: 'session_archived' };
    if ((await resolveEffectiveSessionAccess(tx, {
        accountId: input.accountId,
        sessionId: source.id,
        authentication: input.authentication,
    }))?.capabilities.readTranscript !== true) return { ok: false, rejection: 'source_forbidden' };
    const key = { accountId: input.accountId, sessionId: input.sourceSessionId };
    const follow = await tx.accountSessionFollow.findUnique({
        where: { accountId_sessionId: key },
        select: { following: true, includeInVoice: true, voiceDeliveredFrontier: true, followPolicy: true },
    });
    const selection = follow?.following ? resolveAccountVoiceSelection(follow) : null;
    if (!follow || selection === null) return { ok: false, rejection: 'not_followed' };
    if (selection.policy ? !input.policy || !isFollowPolicyEqualV1(selection.policy, input.policy) : input.policy !== undefined) {
        return { ok: false, rejection: 'stale_expected_frontier' };
    }
    if (await isDeliveryMutedInTx(tx, { receiver: { kind: 'account' }, accountId: input.accountId,
        candidate: { senderSessionId: source.id, source: { kind: 'session', sessionId: source.id } } }) !== false) {
        return { ok: false, rejection: 'not_followed' };
    }
    const stored = follow.voiceDeliveredFrontier === null
        ? null
        : parsePersistedSessionFollowFrontierV1(follow.voiceDeliveredFrontier);
    if (follow.voiceDeliveredFrontier !== null && stored === null) return { ok: false, rejection: 'stale_expected_frontier' };
    if (stored === null ? input.expected !== null : input.expected === null || !isSessionFollowFrontierEqualV1(stored, input.expected)) {
        return { ok: false, rejection: 'stale_expected_frontier' };
    }
    const current = readCurrentSourceSessionFollowFrontier(source);
    const baseline = input.expected ?? { transcriptSeq: 0, readyEventSeq: 0, agentStateVersion: 0, turn: null };
    if (!isSessionFollowConsumptionWithinCurrentV1({
        expected: baseline,
        observed: input.observed,
        consumed: input.consumed,
        current,
    })) {
        return { ok: false, rejection: 'invalid_consumed_frontier' };
    }
    if (!isSessionFollowTurnEqualV1(current.turn, input.consumed.turn)) {
        return { ok: false, rejection: 'stale_terminal_turn' };
    }
    const written = await tx.accountSessionFollow.updateMany({
        where: {
            ...key,
            following: true,
            includeInVoice: follow.includeInVoice,
            followPolicy: follow.followPolicy,
            voiceDeliveredFrontier: follow.voiceDeliveredFrontier,
        },
        data: { voiceDeliveredFrontier: encodePersistedSessionFollowFrontierV1(input.consumed) },
    });
    return written.count === 1
        ? { ok: true, delivered: input.consumed }
        : { ok: false, rejection: 'stale_expected_frontier' };
}
