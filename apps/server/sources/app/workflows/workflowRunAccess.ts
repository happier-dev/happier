import { isDeepStrictEqual } from "node:util";
import * as privacyKit from "privacy-kit";
import { parseEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { AutomationAccountCurrentnessWitnessV1Schema, projectAutomationAccountCurrentnessWitnessV1, type AutomationAccountCurrentnessWitnessV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { resolveWorkflowRunVisibleTeamV1, type WorkflowRunConsentForV1 } from '@happier-dev/protocol/workflows';
import { ArtifactCoarseKindV1Schema, getArtifactTeamResourceStoredKindsV1, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { isTeamPrincipalRoleV1 } from '@happier-dev/protocol/teams';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { isResourceRecipientEnvelopeOwedV1, type VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import type { WorkflowRunRecipientCensusInputV1, WorkflowRunRecipientCensusResponseV1, WorkflowRunRecipientKeyEnvelopeV1, WorkflowRunRecipientKeyEnvelopeCommitInputV1, WorkflowRunRecipientKeyEnvelopeCommitResponseV1 } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { WORKFLOW_ADMISSION_REVIEW_SLOT_V1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { automationConsentReferenceSelect, readAutomationDefinitionConsentFor } from '@/app/automations/automationActionTriggerConfiguration';
import { resolveArtifactAccessBatchInTx, resolveArtifactAccessInTx, resolveArtifactAudienceInTx, resolveArtifactAudiencesInTx, type ArtifactAccess } from "@/app/artifacts/artifactAccessService";
import { readAccessibleArtifactIdsInTx } from '@/app/artifacts/artifactGrantStorageAdapter';
import { artifactTeamAudienceMembershipWhere, artifactTeamAudiencePairKey, readArtifactTeamAudiencePairsInTx,
    type ArtifactTeamAudience, type ArtifactTeamAudiencePair } from '@/app/artifacts/artifactTeamAudiencePairs';
import { resolveTeamMembershipContextsInTx, type TeamMembershipLifetimeContext } from "@/app/teams/memberships/effectiveMembership";
import { qualifyTeamProjectionReadAuthenticationsInTx, resolveTeamActorContextsInTx,
    type TeamOperationAuthenticationContext } from "@/app/teams/actorContext";
import { projectCurrentResourceRecipientEnvelope, projectResourceCensusAccount, projectResourceCensusContentKey, projectResourceRecipientEnvelope } from "@/app/teams/resourceGrantAccess";
import { toTeamViewer } from "@/app/teams/viewer";
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from "@/app/encryption/accountEncryptionMode";
import { acquireAccountEncryptionTransitionFenceInTx, deriveAccountEncryptionMigrationKeyFingerprints } from "@/app/encryption/accountEncryptionTransition";
import { deriveAccountEncryptionCurrentnessFromRow, readAccountResourceRecipientAdmissionsInTx, type AccountResourceRecipientAdmission } from "@/app/encryption/accountContentKeyAdmission";
import { readExplicitResourceRecipientAccountsInTx, readResourceRecipientEnvelopeRejectionV1, readTargetOwnerRecipientEnvelopeRejectionV1, type ResourceRecipientAccountRow } from "@/app/encryption/savedSecretRecipientEnvelopeCensus";
import { RECIPIENT_READINESS_SELECT, type RecipientReadinessRow } from "@/app/session/encryption/sessionDataKeyRecipientProjection";
import { markAccountsChanged } from "@/app/changes/markAccountChanged";
import { acquireWorkflowPublicationLocksInTx } from "./acquireWorkflowPublicationLocksInTx";
import type { WorkflowDiscussionOriginV1 } from '@happier-dev/protocol/workflows/workflowDestinationsV1';
import { resolveDiscussionContextInTx, discussionContextStorageAdapter } from '@/app/discussions/access';
import { readDiscussionMessageInTx } from '@/app/discussions/queries';
import { readReadyDiscussionSecondOpinionSourceInTx } from '@/app/discussions/secondOpinion';
import { mayInjectContextForSessionDestinationsInTx, type ContextDisclosureResource } from '@/app/session/access/sessionContextInjection';
import { backgroundDeliveryAuthentication, resolveQualifiedSessionTeamIdsInTx, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { Prisma } from '@prisma/client';
import { workflowRunRetainedHistoryWhere } from "@/app/automations/automationCrudService";
import { readWorkflowStoredEnvelopeMode } from "./runs/storedContent";

/** Existing exact assigned-Machine authority for observing an interrupted Run's retained children. */
export function workflowInvocationObservationRunWhere(input: Readonly<{
    accountId: string; runId: string; machineId: string; expectedRevision: number;
}>): Prisma.AutomationRunWhereInput {
    return { id: input.runId, accountId: input.accountId, revision: input.expectedRevision, state: 'interrupted',
        workflowCustodyState: 'pending', assignments: { some: { machineId: input.machineId } } };
}

/** Workflow selection consumes C3's live grants, speaking policy, keys and disclosure owner. */
export async function assertWorkflowDiscussionAdmissionInTx(tx: Tx, input: Readonly<{
    accountId: string; origin: WorkflowDiscussionOriginV1; targetSessionIds: readonly string[];
    authentication: SessionAccessAuthentication | undefined; publishes: boolean;
}>): Promise<void> {
    if (!input.authentication) throw new WorkflowRunAccessError('run_access_denied');
    const authentication = input.authentication;
    const discussionId = input.origin.discussion.discussionId;
    const context = await resolveDiscussionContextInTx(tx, { discussionId, accountId: input.accountId, authentication });
    const row = await tx.discussion.findUnique({ where: { id: discussionId }, select: { archivedAt: true, anchorV1: true } });
    if (!context || !row || row.archivedAt || input.publishes && context.access.level === 'view') {
        throw new WorkflowRunAccessError('run_access_denied');
    }
    if (!context.keyReadiness) throw new WorkflowRunAccessError('content_unavailable');
    const message = await readDiscussionMessageInTx(tx, { discussionId, messageId: input.origin.messageId,
        actorAccountId: input.accountId, authentication: input.authentication });
    if (!message.ok || message.value.seq !== input.origin.throughSeq) throw new WorkflowRunAccessError('invalid_input');
    const uniqueTargetSessionIds = [...new Set(input.targetSessionIds)];
    if (uniqueTargetSessionIds.length === 0) return;
    const readParticipantChunk = (sessionIds: readonly string[]) => tx.discussionParticipant.findMany({
        where: { discussionId, sessionId: { in: [...sessionIds] } },
        select: { sessionId: true, removedAt: true, answerPolicy: true, session: { select: { accountId: true, archivedAt: true } } },
    });
    const participantBySessionId = new Map<string, Awaited<ReturnType<typeof readParticipantChunk>>[number]>();
    for (const sessionIds of portableQueryChunks({ values: uniqueTargetSessionIds, bindingsPerValue: 1, fixedBindings: 3 })) {
        for (const participant of await readParticipantChunk(sessionIds)) {
            if (participant.sessionId !== null) participantBySessionId.set(participant.sessionId, participant);
        }
    }
    for (const sessionId of uniqueTargetSessionIds) {
        const participant = participantBySessionId.get(sessionId);
        if (!participant?.session || participant.session.accountId !== input.accountId
            || participant.removedAt || participant.session.archivedAt || participant.answerPolicy === 'reads_only') {
            throw new WorkflowRunAccessError('run_access_denied');
        }
    }
    const quote = await readReadyDiscussionSecondOpinionSourceInTx(tx, {
        actorAccountId: input.accountId, authentication, anchor: row.anchorV1,
    });
    if (!quote.ok) throw new WorkflowRunAccessError('run_access_denied');
    const discussion: ContextDisclosureResource = { kind: 'resource', resourceId: discussionId, adapter: discussionContextStorageAdapter };
    const disclosure = await mayInjectContextForSessionDestinationsInTx(tx, {
        configuringAccountId: input.accountId, authentication,
        sources: quote.value ? [quote.value, discussion] : [discussion],
        destinationSessionIds: uniqueTargetSessionIds,
    });
    for (const sessionId of uniqueTargetSessionIds) {
        if (!disclosure.get(sessionId)?.ok) throw new WorkflowRunAccessError('run_access_denied');
    }
    const runtime = await resolveDiscussionContextInTx(tx, {
        discussionId,
        accountId: input.accountId,
        authentication: backgroundDeliveryAuthentication(),
    });
    if (!runtime?.keyReadiness) throw new WorkflowRunAccessError('content_unavailable');
}

export type WorkflowRunAccessErrorCode = "run_not_found" | "run_access_denied" | "visible_team_not_granted"
    | "currentness_conflict" | "invalid_input" | "content_unavailable" | "data_key_not_required" | "waiting_for_keys";
export class WorkflowRunAccessError extends Error {
    constructor(readonly code: WorkflowRunAccessErrorCode) { super(code); this.name = "WorkflowRunAccessError"; }
}
export interface WorkflowRunAccess {
    ownerAccountId: string;
    level: "owner" | "view" | "edit" | "admin";
    visibleTeamId: string | null;
    sourceTeamRelationship?: ArtifactTeamAudience["relationship"];
}
/** Every Run read that admits a caller selects at least these; its own fields come beside them. */
export const workflowRunAccessFactsSelect = {
    accountId: true, sourceArtifactId: true, visibleTeamId: true,
    workflowCustodyState: true, detachedOwnerCurrentness: true,
} as const;
/** Consent is structural server data, never an audience choice supplied by a caller. */
export const workflowRunConsentSourceSelect = {
    automation: { select: { triggers: { where: { consentForAutomationId: { not: null } },
        select: automationConsentReferenceSelect } } },
} as const;
export function readWorkflowRunConsentFor(row: Readonly<{
    automation: Readonly<{ triggers: readonly Readonly<{ consentForAutomationId: string | null;
        consentForTriggerId: string | null }>[] }> | null;
}>): WorkflowRunConsentForV1 | null {
    return readAutomationDefinitionConsentFor(row.automation?.triggers ?? []);
}
const runCensusFactsSelect = { ...workflowRunAccessFactsSelect, workflowAcceptedSnapshotEnvelope: true } as const;
async function readRunFactsInTx(tx: Tx, runId: string) {
    return tx.automationRun.findUnique({ where: { id: runId }, select: workflowRunAccessFactsSelect });
}
type RunFacts = NonNullable<Awaited<ReturnType<typeof readRunFactsInTx>>>;
type RunAudienceFacts = Pick<RunFacts, 'accountId' | 'workflowCustodyState' | 'sourceArtifactId' | 'visibleTeamId'>;
type RunKeyFacts = RunAudienceFacts & Pick<RunFacts, 'detachedOwnerCurrentness'>;

function readFrozenRunAudience(row: RunAudienceFacts) {
    if (row.workflowCustodyState === null || !row.sourceArtifactId || !row.visibleTeamId) return null;
    return { sourceArtifactId: row.sourceArtifactId, teamId: row.visibleTeamId };
}

async function readQualifiedWorkflowRunTeamIdsInTx(
    tx: Tx,
    actorAccountIds: readonly string[],
    teamIds: readonly string[],
    authentication: SessionAccessAuthentication = backgroundDeliveryAuthentication(),
): Promise<ReadonlySet<string>> {
    const teams = [];
    for (const ids of portableQueryChunks({ values: [...new Set(teamIds)], bindingsPerValue: 1 })) {
        teams.push(...await tx.team.findMany({
            where: { id: { in: [...ids] } }, select: { id: true, authenticationPolicy: true },
        }));
    }
    return resolveQualifiedSessionTeamIdsInTx(tx, { accountIds: actorAccountIds, teams, authentication });
}

/** A native owner relationship admits the Team principal with this request's credential.
 * Historical runs scoped to an explicit Team grant retain their effective-member admission. */
async function filterWorkflowSourceTeamsForActorInTx(
    tx: Tx,
    actorAccountId: string,
    pairs: readonly ArtifactTeamAudience[],
    memberships: readonly TeamMembershipLifetimeContext[],
    authentication?: SessionAccessAuthentication,
): Promise<ArtifactTeamAudience[]> {
    const effectiveRoles = new Map(memberships.filter(membership => membership.effective)
        .map(membership => [membership.teamId, membership.role]));
    const nativePrincipalTeams = pairs.flatMap(pair => {
        const role = effectiveRoles.get(pair.teamId);
        return pair.relationship === 'ownership' && role && isTeamPrincipalRoleV1(role) ? [pair.teamId] : [];
    });
    const admittedNativeTeams = await readQualifiedWorkflowRunTeamIdsInTx(tx, [actorAccountId], nativePrincipalTeams, authentication);
    return pairs.filter(pair => pair.relationship === 'ownership'
        ? admittedNativeTeams.has(pair.teamId) : effectiveRoles.has(pair.teamId));
}

const WORKFLOW_ARTIFACT_STORED_KINDS = [
    ...getArtifactTeamResourceStoredKindsV1().workflows,
    ...ArtifactCoarseKindV1Schema.options,
    WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
] as const;

/** A Run's frozen Team remains an audience while the exact source relationship exists. */
async function readWorkflowSourceTeamAudienceInTx(tx: Tx, artifactId: string, teamId: string): Promise<ArtifactTeamAudience | undefined> {
    const [audience] = await readArtifactTeamAudiencePairsInTx(tx, { candidatePairs: [{ artifactId, teamId }] });
    return audience;
}

export function workflowRunCanEdit(level: ArtifactAccess["level"] | undefined): boolean {
    return hasResourceAccessLevelV1(level ?? null, "edit");
}

export type WorkflowRunAudiencePair = Readonly<{ sourceArtifactId: string; visibleTeamId: string }>;
export type WorkflowRunVisibilityScope = Readonly<{
    sourceArtifactId: string;
    visibleTeamIds: readonly string[];
    canEditRun?: boolean;
}>;

/** Collection adapters consume the same source audience and live memberships as exact reads. */
export async function resolveWorkflowRunVisibilityScopesInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
    authentication?: SessionAccessAuthentication;
    includeEditAccess?: boolean;
} & ({ sourceArtifactIds?: readonly string[]; candidatePairs?: never; readCandidatePairsInTx?: never }
    | { candidatePairs: readonly WorkflowRunAudiencePair[]; sourceArtifactIds?: never; readCandidatePairsInTx?: never }
    | { readCandidatePairsInTx: (effectiveTeamIds: readonly string[]) => Promise<readonly WorkflowRunAudiencePair[]>;
        sourceArtifactIds?: never; candidatePairs?: never })>):
    Promise<readonly WorkflowRunVisibilityScope[]> {
    const artifactWhere: Prisma.ArtifactWhereInput = {
        OR: [{ kind: null }, { kind: { in: [...WORKFLOW_ARTIFACT_STORED_KINDS] } }],
    };
    const artifactBindings = WORKFLOW_ARTIFACT_STORED_KINDS.length;
    const selections = input.candidatePairs !== undefined
        ? portableQueryChunks({ values: input.candidatePairs, bindingsPerValue: 2, fixedBindings: artifactBindings + 4 })
            .map(pairs => ({ pairs, artifactIds: undefined }))
        : input.sourceArtifactIds !== undefined
            ? portableQueryChunks({ values: [...new Set(input.sourceArtifactIds)], bindingsPerValue: 2, fixedBindings: artifactBindings + 4 })
                .map(artifactIds => ({ artifactIds, pairs: undefined }))
            : [{ pairs: undefined, artifactIds: undefined }];
    const teamsBySource = new Map<string, Set<string>>();
    for (const { pairs, artifactIds } of selections) {
        const memberships = await resolveTeamMembershipContextsInTx(tx, { where: {
            accountId: input.actorAccountId,
            ...(pairs ? { teamId: { in: [...new Set(pairs.map(pair => pair.visibleTeamId))] } }
                : artifactIds ? { team: artifactTeamAudienceMembershipWhere(artifactIds) } : {}),
        } });
        const liveTeamIds = new Set(memberships.filter(membership => membership.effective).map(membership => membership.teamId));
        if (liveTeamIds.size === 0) continue;
        const scope = { artifactWhere, artifactBindings };
        const candidates = pairs ?? await input.readCandidatePairsInTx?.([...liveTeamIds]);
        const followed = candidates ? await readArtifactTeamAudiencePairsInTx(tx, {
            ...scope,
            candidatePairs: candidates.flatMap(pair => liveTeamIds.has(pair.visibleTeamId)
                ? [{ artifactId: pair.sourceArtifactId, teamId: pair.visibleTeamId }] : []),
        }) : await readArtifactTeamAudiencePairsInTx(tx, {
            ...scope, teamIds: [...liveTeamIds], ...(artifactIds ? { artifactIds } : {}),
        });
        const admittedPairs = await filterWorkflowSourceTeamsForActorInTx(tx, input.actorAccountId, followed, memberships, input.authentication);
        for (const { artifactId, teamId } of admittedPairs) {
            const teams = teamsBySource.get(artifactId) ?? new Set<string>();
            teams.add(teamId);
            teamsBySource.set(artifactId, teams);
        }
    }
    if (teamsBySource.size === 0) return [];
    const accessInput = {
        actorAccountId: input.actorAccountId, artifactIds: [...teamsBySource.keys()], authentication: input.authentication,
    };
    const sourceGrants = input.includeEditAccess ? await resolveArtifactAccessBatchInTx(tx, accessInput) : undefined;
    const accessible = sourceGrants ?? await readAccessibleArtifactIdsInTx(tx, accessInput);
    return [...teamsBySource].filter(([sourceArtifactId]) => accessible.has(sourceArtifactId))
        .map(([sourceArtifactId, visibleTeamIds]) => ({
            sourceArtifactId, visibleTeamIds: [...visibleTeamIds],
            ...(sourceGrants && { canEditRun: workflowRunCanEdit(sourceGrants.get(sourceArtifactId)?.level) }),
        }));
}
/** Authorize references to already-selected Runs in one audience batch, with no Run rereads. */
export async function resolveReadableWorkflowRunIdsInTx(tx: Tx, actorAccountId: string,
    rows: readonly (RunAudienceFacts & Readonly<{ id: string }>)[],
    authentication?: SessionAccessAuthentication,
): Promise<ReadonlySet<string>> {
    const readable = new Set<string>();
    const shared = [];
    for (const row of rows) {
        if (row.accountId === actorAccountId) {
            readable.add(row.id);
            continue;
        }
        const audience = readFrozenRunAudience(row);
        if (audience) shared.push({ id: row.id, ...audience });
    }
    if (shared.length === 0) return readable;
    const scopes = await resolveWorkflowRunVisibilityScopesInTx(tx, {
        actorAccountId, authentication, sourceArtifactIds: [...new Set(shared.map(row => row.sourceArtifactId))],
    });
    const teamsBySource = new Map(scopes.map(scope => [scope.sourceArtifactId, new Set(scope.visibleTeamIds)]));
    for (const row of shared) {
        if (teamsBySource.get(row.sourceArtifactId)?.has(row.teamId)) readable.add(row.id);
    }
    return readable;
}

/** Authorize already-loaded Runs against their watching Accounts in one audience batch. */
export async function resolveReadableWorkflowRunAccountsInTx(
    tx: Tx,
    rows: readonly (RunAudienceFacts & Readonly<{ id: string }>)[],
    watcherAccountIdsByRunId: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    const readableByRunId = new Map<string, Set<string>>();
    const sharedRows: Array<Readonly<{
        id: string;
        sourceArtifactId: string;
        visibleTeamId: string;
        foreignAccountIds: readonly string[];
    }>> = [];
    for (const row of rows) {
        const watchers = watcherAccountIdsByRunId.get(row.id);
        if (!watchers || watchers.size === 0) continue;
        const readable = new Set<string>();
        if (watchers.has(row.accountId)) readable.add(row.accountId);
        readableByRunId.set(row.id, readable);
        const audience = readFrozenRunAudience(row);
        if (!audience) continue;
        const foreignAccountIds = [...watchers].filter(accountId => accountId !== row.accountId);
        if (foreignAccountIds.length > 0) {
            sharedRows.push({
                id: row.id,
                sourceArtifactId: audience.sourceArtifactId,
                visibleTeamId: audience.teamId,
                foreignAccountIds,
            });
        }
    }
    if (sharedRows.length === 0) return readableByRunId;

    const audiencePairs = await readArtifactTeamAudiencePairsInTx(tx, {
        candidatePairs: sharedRows.map(row => ({ artifactId: row.sourceArtifactId, teamId: row.visibleTeamId })),
    });
    const pairs = new Map(audiencePairs.map(pair => [artifactTeamAudiencePairKey(pair.artifactId, pair.teamId), pair]));
    const grantedSharedRows = sharedRows.flatMap(row => {
        const pair = pairs.get(artifactTeamAudiencePairKey(row.sourceArtifactId, row.visibleTeamId));
        return pair ? [{ ...row, relationship: pair.relationship }] : [];
    });
    if (grantedSharedRows.length === 0) return readableByRunId;

    const grantedTeamIds = [...new Set(grantedSharedRows.map(row => row.visibleTeamId))];
    const foreignAccounts = [...new Set(grantedSharedRows.flatMap(row => row.foreignAccountIds))];
    const nativeTeamIds = await readQualifiedWorkflowRunTeamIdsInTx(tx, foreignAccounts,
        grantedSharedRows.filter(row => row.relationship === 'ownership').map(row => row.visibleTeamId));
    const liveMembersByTeam = new Map<string, Map<string, TeamMembershipLifetimeContext['role']>>();
    for (const teamChunk of portableQueryChunks({ values: grantedTeamIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const fixedForAccounts = teamChunk.length + 2;
        for (const accountChunk of portableQueryChunks({ values: foreignAccounts, bindingsPerValue: 1, fixedBindings: fixedForAccounts })) {
            const memberships = await resolveTeamMembershipContextsInTx(tx, {
                where: { teamId: { in: [...teamChunk] }, accountId: { in: [...accountChunk] } },
            });
            for (const membership of memberships) {
                if (!membership.effective) continue;
                const members = liveMembersByTeam.get(membership.teamId);
                if (members) members.set(membership.accountId, membership.role);
                else liveMembersByTeam.set(membership.teamId, new Map([[membership.accountId, membership.role]]));
            }
        }
    }

    const grantedArtifactIds = [...new Set(grantedSharedRows.map(row => row.sourceArtifactId))];
    const audiencesByArtifact = await resolveArtifactAudiencesInTx(tx, grantedArtifactIds);
    const audienceSetsByArtifact = new Map([...audiencesByArtifact].map(([id, ids]) => [id, new Set(ids)]));

    for (const row of grantedSharedRows) {
        const liveMembers = liveMembersByTeam.get(row.visibleTeamId);
        const artifactAudience = audienceSetsByArtifact.get(row.sourceArtifactId);
        if (!liveMembers || !artifactAudience) continue;
        const readable = readableByRunId.get(row.id)!;
        for (const accountId of row.foreignAccountIds) {
            const role = liveMembers.get(accountId);
            if (role && artifactAudience.has(accountId) && (row.relationship === 'grant'
                || (nativeTeamIds.has(row.visibleTeamId) && isTeamPrincipalRoleV1(role)))) {
                readable.add(accountId);
            }
        }
    }
    return readableByRunId;
}

function workflowRunAccessFromGrant(
    common: Readonly<{ ownerAccountId: string; visibleTeamId: string | null }>,
    grant: ArtifactAccess | null | undefined,
    sourceTeamRelationship: ArtifactTeamAudience["relationship"],
): WorkflowRunAccess | null {
    return grant ? { ...common, level: grant.level === "owner" ? "admin" : grant.level as WorkflowRunAccess["level"], sourceTeamRelationship } : null;
}

async function accessFromFactsInTx(tx: Tx, row: RunAudienceFacts, actorAccountId: string,
    authentication?: SessionAccessAuthentication): Promise<WorkflowRunAccess | null> {
    const common = { ownerAccountId: row.accountId, visibleTeamId: row.visibleTeamId };
    if (row.accountId === actorAccountId) return { ...common, level: "owner" };
    const audience = readFrozenRunAudience(row);
    if (!audience) return null;
    const pair = await readWorkflowSourceTeamAudienceInTx(tx, audience.sourceArtifactId, audience.teamId);
    if (!pair) return null;
    const membership = await resolveTeamMembershipContextsInTx(tx, { where: { teamId: audience.teamId, accountId: actorAccountId } });
    if ((await filterWorkflowSourceTeamsForActorInTx(tx, actorAccountId, [pair], membership, authentication)).length === 0) return null;
    const grant = await resolveArtifactAccessInTx(tx, { actorAccountId, artifactId: audience.sourceArtifactId, authentication });
    return workflowRunAccessFromGrant(common, grant, pair.relationship);
}

/** Run visibility consumes the frozen Team and the document's live access decision. */
export async function resolveWorkflowRunAccessInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; runId: string; authentication?: SessionAccessAuthentication;
}>): Promise<WorkflowRunAccess | null> {
    const row = await readRunFactsInTx(tx, input.runId);
    return row ? accessFromFactsInTx(tx, row, input.actorAccountId, input.authentication) : null;
}

/** Only viewable source Teams are eligible; several require the caller's choice. */
export async function resolveWorkflowRunAdmissionVisibilityInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; sourceArtifactId: string | null; visibleTeamId?: string | null;
    consentFor?: WorkflowRunConsentForV1 | null;
    authentication?: TeamOperationAuthenticationContext;
    artifactAuthentication?: SessionAccessAuthentication;
}>): Promise<string | null> {
    const sourceTeams = input.sourceArtifactId && !input.consentFor
        ? await readArtifactTeamAudiencePairsInTx(tx, {
            artifactIds: [input.sourceArtifactId],
            teamIds: input.visibleTeamId == null ? undefined : [input.visibleTeamId],
        }) : [];
    const viewableTeamIds = await readQualifiedWorkflowAdmissionTeamsInTx(tx, {
        actorAccountId: input.actorAccountId, teamIds: sourceTeams.map(pair => pair.teamId), authentication: input.authentication,
        nativeTeamIds: new Set(sourceTeams.filter(pair => pair.relationship === 'ownership').map(pair => pair.teamId)),
    });
    // A Team's missing sign-in has its own answer above, before the Workflow it shares counts as not found.
    if (input.sourceArtifactId && !await resolveArtifactAccessInTx(tx, {
        actorAccountId: input.actorAccountId, artifactId: input.sourceArtifactId, authentication: input.artifactAuthentication,
    })) {
        throw new WorkflowRunAccessError("run_not_found");
    }
    const visibility = resolveWorkflowRunVisibleTeamV1(viewableTeamIds, input.visibleTeamId, input.consentFor);
    if (!visibility.ok) throw new WorkflowRunAccessError(visibility.code);
    return visibility.visibleTeamId;
}

async function readQualifiedWorkflowAdmissionTeamsInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; teamIds: readonly string[]; authentication?: TeamOperationAuthenticationContext;
    nativeTeamIds?: ReadonlySet<string>;
}>): Promise<string[]> {
    const contexts = await resolveTeamActorContextsInTx(tx, input);
    const viewers = [...contexts.values()].filter(context => toTeamViewer(context) !== null
        && (!input.nativeTeamIds?.has(context.team.id)
            || (context.membership?.role !== undefined && isTeamPrincipalRoleV1(context.membership.role))));
    const qualifications = await qualifyTeamProjectionReadAuthenticationsInTx(tx, {
        contexts: viewers.filter(context => context.teamCapabilities.viewTeam || !context.homeAuthority.manageAllTeams),
        ...input.authentication,
    });
    // Like the Team summary read, independent Home administration does not depend on Team authentication.
    const failures = viewers.filter(context => !context.homeAuthority.manageAllTeams)
        .map(context => qualifications.get(context.team.id)).filter(result => !result?.ok);
    if (failures.length > 0) {
        // Only a sign-in the person can still make is a refusal, which ends the Run. A policy the Home cannot
        // judge, also because its storage failed, admits nothing and leaves the Run to be claimed again.
        throw new WorkflowRunAccessError(failures.every(result => result && !result.ok
            && result.error === "team_authentication_unavailable") ? "content_unavailable" : "run_access_denied");
    }
    return viewers.map(context => context.team.id);
}

async function audienceFromFactsInTx(
    tx: Tx,
    row: Pick<RunFacts, "accountId" | "sourceArtifactId" | "visibleTeamId">,
    options?: Readonly<{ sourceTeamRelationship?: ArtifactTeamAudience["relationship"] }>,
): Promise<string[]> {
    if (!row.sourceArtifactId || !row.visibleTeamId) return [row.accountId];
    const relationship = options?.sourceTeamRelationship
        ?? (await readWorkflowSourceTeamAudienceInTx(tx, row.sourceArtifactId, row.visibleTeamId))?.relationship;
    if (!relationship) return [row.accountId];
    const candidates = await resolveArtifactAudienceInTx(tx, row.sourceArtifactId);
    const memberships = await resolveTeamMembershipContextsInTx(tx, { where: { teamId: row.visibleTeamId } });
    const liveAccountIds = new Set(memberships.filter(membership => membership.effective
        && (relationship === 'grant' || isTeamPrincipalRoleV1(membership.role))).map(membership => membership.accountId));
    return [row.accountId, ...candidates.filter(accountId => accountId !== row.accountId && liveAccountIds.has(accountId))].sort();
}
/** Admission uses the same audience before a physical Run exists. */
export async function resolveWorkflowRunAdmissionRecipientAccountIdsInTx(tx: Tx, input: Readonly<{
    accountId: string; sourceArtifactId: string | null; visibleTeamId: string | null;
}>): Promise<string[]> {
    return audienceFromFactsInTx(tx, input);
}

/** Batched admission audience resolution across many workflows in O(1) queries instead of N+1. */
export async function resolveWorkflowRunAdmissionRecipientAccountIdsBatchInTx(
    tx: Tx,
    inputs: readonly Readonly<{ accountId: string; sourceArtifactId: string | null; visibleTeamId: string | null }>[],
    options?: Readonly<{ verifiedSourceTeamPairs?: ReadonlyMap<string, ArtifactTeamAudience["relationship"]> }>,
): Promise<string[][]> {
    if (inputs.length === 0) return [];
    const results: string[][] = inputs.map((input) => [input.accountId]);
    const eligibleIndexes: number[] = [];
    const grantedPairs = new Map(options?.verifiedSourceTeamPairs);
    const unverifiedPairs: ArtifactTeamAudiencePair[] = [];
    for (let i = 0; i < inputs.length; i += 1) {
        const input = inputs[i]!;
        if (!input.sourceArtifactId || !input.visibleTeamId) continue;
        eligibleIndexes.push(i);
        const pairKey = artifactTeamAudiencePairKey(input.sourceArtifactId, input.visibleTeamId);
        if (!grantedPairs.has(pairKey)) {
            unverifiedPairs.push({ artifactId: input.sourceArtifactId, teamId: input.visibleTeamId });
        }
    }
    if (eligibleIndexes.length === 0) return results;

    for (const pair of await readArtifactTeamAudiencePairsInTx(tx, { candidatePairs: unverifiedPairs })) {
        grantedPairs.set(artifactTeamAudiencePairKey(pair.artifactId, pair.teamId), pair.relationship);
    }
    if (grantedPairs.size === 0) return results;

    const grantedArtifactIds = new Set<string>();
    const grantedTeamIds = new Set<string>();
    const grantedIndexes: number[] = [];
    for (const index of eligibleIndexes) {
        const input = inputs[index]!;
        if (!grantedPairs.has(artifactTeamAudiencePairKey(input.sourceArtifactId!, input.visibleTeamId!))) continue;
        grantedIndexes.push(index);
        grantedArtifactIds.add(input.sourceArtifactId!);
        grantedTeamIds.add(input.visibleTeamId!);
    }
    if (grantedIndexes.length === 0) return results;

    const audiencesByArtifact = await resolveArtifactAudiencesInTx(tx, [...grantedArtifactIds]);
    const liveRolesByTeam = new Map<string, Map<string, TeamMembershipLifetimeContext["role"]>>();
    for (const teamChunk of portableQueryChunks({ values: [...grantedTeamIds], bindingsPerValue: 1, fixedBindings: 1 })) {
        const memberships = await resolveTeamMembershipContextsInTx(tx, {
            where: { teamId: { in: [...teamChunk] } },
        });
        for (const membership of memberships) {
            if (!membership.effective) continue;
            const roles = liveRolesByTeam.get(membership.teamId) ?? new Map();
            roles.set(membership.accountId, membership.role);
            liveRolesByTeam.set(membership.teamId, roles);
        }
    }

    for (const index of grantedIndexes) {
        const input = inputs[index]!;
        const candidates = audiencesByArtifact.get(input.sourceArtifactId!) ?? [];
        const roles = liveRolesByTeam.get(input.visibleTeamId!);
        if (!roles || candidates.length === 0) {
            results[index] = [input.accountId];
            continue;
        }
        results[index] = [
            input.accountId,
            ...candidates.filter(accountId => {
                const role = roles.get(accountId);
                const relationship = grantedPairs.get(artifactTeamAudiencePairKey(input.sourceArtifactId!, input.visibleTeamId!));
                return accountId !== input.accountId && role !== undefined
                    && (relationship === 'grant' || isTeamPrincipalRoleV1(role));
            }),
        ].sort();
    }
    return results;
}
/** Key preparation and wake fan-out use the same live Run audience. */
export async function resolveWorkflowRunRecipientAccountIdsInTx(tx: Tx, runId: string): Promise<string[]> {
    const row = await readRunFactsInTx(tx, runId);
    return row && row.workflowCustodyState !== null ? audienceFromFactsInTx(tx, row) : [];
}

type RunKeyOwnerAccount = Omit<RecipientReadinessRow, "id"> & Readonly<{ seq: number }>;
type RunKeyEnvelope = Readonly<{
    recipientAccountId: string; recipientContentPublicKeyFingerprint: string; encryptedDataKey: Uint8Array;
}>;

function deriveOwnerAccountCurrentness(account: RunKeyOwnerAccount): AutomationAccountCurrentnessWitnessV1 | null {
    const currentness = deriveAccountEncryptionCurrentnessFromRow(account);
    if (currentness.status !== "ready") return null;
    return projectAutomationAccountCurrentnessWitnessV1({ mode: currentness.currentness.encryptionMode,
        version: account.seq, contentKeyFingerprint: deriveAccountEncryptionMigrationKeyFingerprints(account).contentKeyFingerprint });
}

/** Both key-census and control/revision reads enforce the same owner Account currentness contract.
 * A receipt detached by its owner's erasure carries the last witness that owner had. */
function projectOwnerAccountCurrentness(account: RunKeyOwnerAccount | null | undefined,
    detachedOwnerCurrentness?: RunFacts['detachedOwnerCurrentness']): AutomationAccountCurrentnessWitnessV1 {
    const witness = account ? deriveOwnerAccountCurrentness(account)
        : AutomationAccountCurrentnessWitnessV1Schema.safeParse(detachedOwnerCurrentness).data;
    if (!witness) throw new WorkflowRunAccessError("content_unavailable");
    return witness;
}

/** The witness erasure saves on a receipt it detaches. Null when the owner's content was already unreadable. */
export async function readWorkflowRunOwnerCurrentnessInTx(tx: Tx, accountId: string): Promise<AutomationAccountCurrentnessWitnessV1 | null> {
    const [owner] = await readRecipientReadinessAccountsInTx(tx, [accountId]);
    return owner ? deriveOwnerAccountCurrentness(owner) : null;
}

type RunKeyProjectionInput = Readonly<{ actorAccountId: string; runId: string; prospective?: true }>;
type RunStoredProjectionSource = Readonly<{
    workflowAcceptedSnapshotEnvelope?: string | null;
    workflowDisplaySummaryEnvelope?: string | null;
}>;
type RunContentMode = AutomationAccountCurrentnessWitnessV1["mode"];

export const workflowRunLifecycleSourceSelect = {
    ...workflowRunAccessFactsSelect,
    workflowAcceptedSnapshotEnvelope: true,
} as const;

type WorkflowRunLifecycleSource = RunFacts & Readonly<{
    id: string;
    workflowAcceptedSnapshotEnvelope: string | null;
}>;

function isWorkflowExecutionSourceCurrent(storedMode: RunContentMode | null, currentMode: RunContentMode | null): boolean {
    return storedMode !== null && storedMode === currentMode;
}

/** Lifecycle may consume server metadata before snapshot acceptance. Stored content with a known form must be current. */
export async function readWorkflowRunLifecycleExecutionSourceIdsInTx(
    tx: Tx,
    sources: readonly WorkflowRunLifecycleSource[],
): Promise<ReadonlySet<string>> {
    const eligible = new Set<string>();
    const contentSources = sources.flatMap(source => {
        const envelope = source.workflowAcceptedSnapshotEnvelope;
        const mode = envelope === null ? null : readWorkflowStoredEnvelopeMode(envelope);
        if (mode !== null) return [{ source, mode }];
        eligible.add(source.id);
        return [];
    });
    const accountIds = [...new Set(contentSources.map(({ source }) => source.accountId))];
    const currentModes = new Map<string, RunContentMode | null>();
    for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 1 })) {
        const accounts = await tx.account.findMany({
            where: { id: { in: [...ids] } }, select: { id: true, encryptionMode: true },
        });
        for (const account of accounts) {
            const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(account);
            currentModes.set(account.id, mode.status === "ready" ? mode.mode : null);
        }
    }
    for (const { source, mode } of contentSources) {
        const currentMode = currentModes.has(source.accountId)
            ? currentModes.get(source.accountId) ?? null
            : AutomationAccountCurrentnessWitnessV1Schema.safeParse(source.detachedOwnerCurrentness).data?.mode ?? null;
        if (isWorkflowExecutionSourceCurrent(mode, currentMode)) eligible.add(source.id);
    }
    return eligible;
}

/** Registration uses exact live access and the same source eligibility as watcher admission. */
export async function resolveWorkflowRunLifecycleSourceAccessInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; runId: string;
}>): Promise<WorkflowRunAccess | null> {
    const row = await tx.automationRun.findUnique({
        where: { id: input.runId }, select: { id: true, ...workflowRunLifecycleSourceSelect },
    });
    if (!row) return null;
    const access = await accessFromFactsInTx(tx, row, input.actorAccountId);
    if (!access) return null;
    return (await readWorkflowRunLifecycleExecutionSourceIdsInTx(tx, [row])).has(row.id) ? access : null;
}

/** Only display reads may use the stored form of settled history. Each caller still validates the envelopes it serves. */
async function readRetainedWorkflowRunModesInTx(
    tx: Tx,
    candidates: readonly Readonly<{ id: string; currentMode: RunContentMode; source: RunStoredProjectionSource }>[],
): Promise<Map<string, RunContentMode>> {
    const oppositeModes = new Map<string, RunContentMode>();
    for (const { id, currentMode, source } of candidates) {
        const raw = source.workflowAcceptedSnapshotEnvelope ?? source.workflowDisplaySummaryEnvelope;
        const mode = raw ? readWorkflowStoredEnvelopeMode(raw) : null;
        if (mode && mode !== currentMode) oppositeModes.set(id, mode);
    }
    if (oppositeModes.size === 0) return oppositeModes;
    // Candidates are one bounded Run page or an exact Run. Current-form reads require no eligibility query.
    const retained = await tx.automationRun.findMany({
        where: { id: { in: [...oppositeModes.keys()] }, ...workflowRunRetainedHistoryWhere(tx) },
        select: { id: true },
    });
    return new Map(retained.map(({ id }) => [id, oppositeModes.get(id)!]));
}

/** Single and collection reads share the exact currentness, recipient and envelope decision. */
function projectKeys(input: RunKeyProjectionInput, access: WorkflowRunAccess,
    ownerAccountCurrentness: AutomationAccountCurrentnessWitnessV1, mode: RunContentMode,
    accounts: readonly RecipientReadinessRow[], envelopes: readonly RunKeyEnvelope[], admissions?: ReadonlyMap<string, AccountResourceRecipientAdmission>): WorkflowRunRecipientCensusResponseV1 {
    const byAccount = new Map<string, RunKeyEnvelope>();
    for (const envelope of envelopes) byAccount.set(envelope.recipientAccountId, envelope);
    const plain = mode === "plain";
    let ownerKey: string | null = null;
    let ownerKeyComputed = false;
    let callerDataEncryptionKey: string | null = null;
    const recipients = accounts.map(recipientAccount => {
        const recipient = projectResourceCensusAccount(recipientAccount, admissions?.get(recipientAccount.id));
        const { readiness, currentRecipient: signed } = recipient;
        const predecessorFingerprint = readiness.status === "available" ? readiness.binding.contentPublicKeyFingerprint : null;
        const envelope = byAccount.get(recipientAccount.id);
        const isCaller = recipientAccount.id === input.actorAccountId;
        let encryptedDataKey: string | null = null;
        if (!plain && envelope) {
            if (recipientAccount.id === access.ownerAccountId) {
                ownerKeyComputed = true;
                const tag = readEncryptedDataKeyEnvelopeV1Tag(envelope.encryptedDataKey);
                if (tag !== null) {
                    const encoded = privacyKit.encodeBase64(new Uint8Array(envelope.encryptedDataKey));
                    ownerKey = encoded;
                    // The owner protects old wraps with its recovery material and new wraps with the admitted X-Wing key.
                    if (tag === ENCRYPTED_DATA_KEY_OTHER_TAG || tag === ENCRYPTED_DATA_KEY_SELF_TAG
                        || predecessorFingerprint === envelope.recipientContentPublicKeyFingerprint
                        || mode !== ownerAccountCurrentness.mode) encryptedDataKey = encoded;
                }
                if (isCaller) callerDataEncryptionKey = encryptedDataKey;
            } else {
                const currentKey = projectCurrentResourceRecipientEnvelope(recipientAccount, envelope, readiness, signed, true);
                encryptedDataKey = currentKey ? privacyKit.encodeBase64(currentKey) : null;
                if (isCaller) {
                    const storedKey = currentKey ? null
                        : projectResourceRecipientEnvelope(recipientAccount, envelope, readiness, signed);
                    callerDataEncryptionKey = storedKey ? privacyKit.encodeBase64(storedKey) : encryptedDataKey;
                }
            }
        }
        return { recipientAccountId: recipientAccount.id, contentKey: projectResourceCensusContentKey(recipient),
            contentPublicKeyFingerprint: signed?.recipient.bindingFingerprint ?? predecessorFingerprint,
            ...(signed ? { signedXWingRecipient: signed.signedXWingRecipient, recipientEd25519Pk: signed.recipientEd25519Pk } : {}),
            encryptedDataKey,
            recipientContentPublicKeyFingerprint: plain ? null : envelope?.recipientContentPublicKeyFingerprint ?? null };
    });
    if (!ownerKeyComputed && !plain) {
        const ownerEnvelope = byAccount.get(access.ownerAccountId);
        if (ownerEnvelope && parseEncryptedDataKeyEnvelopeV1(ownerEnvelope.encryptedDataKey) !== null) {
            ownerKey = privacyKit.encodeBase64(new Uint8Array(ownerEnvelope.encryptedDataKey));
        }
    }
    let ownerWriteRecipient: WorkflowRunRecipientCensusResponseV1["ownerWriteRecipient"];
    if (input.prospective && !plain) {
        const admission = admissions?.get(access.ownerAccountId);
        ownerWriteRecipient = admission?.status === "available"
            ? { kind: "other", publicKey: privacyKit.encodeBase64(admission.value.recipient.publicKey),
                bindingFingerprint: admission.value.recipient.bindingFingerprint }
            : { kind: "unavailable" };
    }
    return { runId: input.runId, ownerAccountId: access.ownerAccountId, access: access.level, encryptionMode: mode,
        visibleTeamId: access.visibleTeamId, ownerAccountCurrentness, dataEncryptionKey: ownerKey,
        callerDataEncryptionKey,
        ...(ownerWriteRecipient === undefined ? {} : { ownerWriteRecipient }),
        recipients };
}

async function readRecipientReadinessAccountsInTx(
    tx: Tx,
    accountIds: readonly string[],
): Promise<Array<RecipientReadinessRow & { seq: number }>> {
    const uniqueIds = [...new Set(accountIds)];
    if (uniqueIds.length === 0) return [];
    const accounts: Array<RecipientReadinessRow & { seq: number }> = [];
    for (const chunk of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        accounts.push(...await tx.account.findMany({
            where: { id: { in: [...chunk] } },
            select: { ...RECIPIENT_READINESS_SELECT, seq: true },
            orderBy: { id: "asc" },
        }));
    }
    if (accounts.length > 1) {
        accounts.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
    }
    return accounts;
}

async function projectKeysInTx(
    tx: Tx,
    input: RunKeyProjectionInput,
    row: Pick<RunFacts, "accountId" | "sourceArtifactId" | "visibleTeamId"> & Partial<Pick<RunFacts, "detachedOwnerCurrentness">>,
    access: WorkflowRunAccess,
    prefetchedOwnerAccount?: (RecipientReadinessRow & Readonly<{ seq: number }>) | null,
    retainedSource?: RunStoredProjectionSource,
): Promise<WorkflowRunRecipientCensusResponseV1> {
    // A read projects a witness; only mutations acquire the Account writer fence.
    // Non-owner callers already verified the frozen Team's source audience in `accessFromFactsInTx`.
    const audience = await audienceFromFactsInTx(tx, row, { sourceTeamRelationship: access.sourceTeamRelationship });
    const ownerOnlyPrefetched = prefetchedOwnerAccount
        && prefetchedOwnerAccount.id === access.ownerAccountId
        && audience.length === 1
        && audience[0] === access.ownerAccountId;
    const accounts = ownerOnlyPrefetched
        ? [prefetchedOwnerAccount]
        : await readRecipientReadinessAccountsInTx(tx, audience);
    const ownerAccount = accounts.find(account => account.id === access.ownerAccountId);
    const ownerAccountCurrentness = projectOwnerAccountCurrentness(ownerAccount, row.detachedOwnerCurrentness);
    const retainedModes = retainedSource ? await readRetainedWorkflowRunModesInTx(tx, [{
        source: retainedSource, id: input.runId, currentMode: ownerAccountCurrentness.mode,
    }]) : undefined;
    const mode = retainedModes?.get(input.runId) ?? ownerAccountCurrentness.mode;
    const envelopes = mode === "plain"
        ? []
        : await tx.workflowRunDataKeyEnvelope.findMany({
            where: { runId: input.runId },
            select: { recipientAccountId: true, recipientContentPublicKeyFingerprint: true, encryptedDataKey: true },
        });
    const currentRecipientIds = audience;
    const currentRecipients = currentRecipientIds.length ? await readAccountResourceRecipientAdmissionsInTx(tx, currentRecipientIds) : undefined;
    return projectKeys(input, access, ownerAccountCurrentness, mode, accounts, envelopes, currentRecipients);
}

/** Projects key census for a caller that already owns and fenced the Run's owner Account. */
export async function projectWorkflowRunKeysFromOwnerInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        runId: string;
        row: Pick<RunFacts, "accountId" | "sourceArtifactId" | "visibleTeamId">;
        ownerAccount: RecipientReadinessRow & Readonly<{ seq: number }>;
    }>,
): Promise<WorkflowRunRecipientCensusResponseV1> {
    return projectKeysInTx(
        tx,
        { actorAccountId: input.actorAccountId, runId: input.runId },
        input.row,
        { ownerAccountId: input.row.accountId, level: "owner", visibleTeamId: input.row.visibleTeamId },
        input.ownerAccount,
    );
}

/** Read one page's keys together, retaining each Run's canonical live audience admission. */
export async function readWorkflowRunKeyProjectionsInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; runIds: readonly string[]; authentication?: SessionAccessAuthentication;
}>): Promise<Map<string, WorkflowRunRecipientCensusResponseV1>> {
    const runIds = [...new Set(input.runIds)];
    if (runIds.length === 0) return new Map();
    const rows: Array<RunKeyFacts & { id: string }> = [];
    for (const chunk of portableQueryChunks({ values: runIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        rows.push(...await tx.automationRun.findMany({ where: { id: { in: [...chunk] } }, select: { id: true, ...workflowRunAccessFactsSelect } }));
    }
    if (rows.length !== runIds.length) throw new WorkflowRunAccessError("run_not_found");
    return createWorkflowRunKeyProjectionReader(input.actorAccountId, "audience", input.authentication)(tx, rows);
}

/** Use the Run facts captured in this page's snapshot; retain admitted authority and Account identity across pages. */
export function createWorkflowRunKeyProjectionReader(actorAccountId: string, recipients: "audience" | "caller" = "audience",
    authentication?: SessionAccessAuthentication, retainedHistory?: true):
    (tx: Tx, rows: readonly (RunKeyFacts & RunStoredProjectionSource & { id: string })[]) => Promise<Map<string, WorkflowRunRecipientCensusResponseV1>> {
    const authorityByFacts = new Map<string, Promise<{ access: WorkflowRunAccess; audience: Set<string> }>>();
    const accountsById = new Map<string, RecipientReadinessRow & { seq: number }>();
    const recipientAdmissionsById = new Map<string, AccountResourceRecipientAdmission>();
    return async (tx, rows) => {
        if (rows.length === 0) return new Map();
        const rowKeys: string[] = new Array(rows.length);
        const uncachedByKey = new Map<string, RunAudienceFacts & { id: string }>();
        for (let i = 0; i < rows.length; i += 1) {
            const row = rows[i]!;
            if (row.workflowCustodyState === null) throw new WorkflowRunAccessError('run_not_found');
            // A later page is part of the same admitted read. Changed Account mode
            // cannot turn an already admitted authority into a new decision tuple.
            const key = `${row.accountId}\u0000${row.sourceArtifactId ?? ""}\u0000${row.visibleTeamId ?? ""}`;
            rowKeys[i] = key;
            if (!authorityByFacts.has(key) && !uncachedByKey.has(key)) {
                uncachedByKey.set(key, row);
            }
        }
        if (uncachedByKey.size > 0) {
            const uncachedEntries = [...uncachedByKey.entries()];
            const batchPromise = (async () => {
                const accessByKey = new Map<string, WorkflowRunAccess>();
                const foreignEntries: Array<Readonly<{ key: string; row: RunAudienceFacts & { id: string }; sourceArtifactId: string; teamId: string }>> = [];
                const foreignTeamIds = new Set<string>();
                for (const [key, row] of uncachedEntries) {
                    if (row.accountId === actorAccountId) {
                        accessByKey.set(key, { ownerAccountId: row.accountId, visibleTeamId: row.visibleTeamId, level: "owner" });
                        continue;
                    }
                    const frozen = readFrozenRunAudience(row);
                    if (!frozen) continue;
                    foreignEntries.push({ key, row, sourceArtifactId: frozen.sourceArtifactId, teamId: frozen.teamId });
                    foreignTeamIds.add(frozen.teamId);
                }

                const verifiedSourceTeamPairs = new Map<string, ArtifactTeamAudience["relationship"]>();
                if (foreignEntries.length > 0) {
                    const memberships: TeamMembershipLifetimeContext[] = [];
                    for (const teamChunk of portableQueryChunks({ values: [...foreignTeamIds], bindingsPerValue: 1, fixedBindings: 2 })) {
                        memberships.push(...await resolveTeamMembershipContextsInTx(tx, {
                            where: { accountId: actorAccountId, teamId: { in: [...teamChunk] } },
                        }));
                    }
                    const liveTeamIds = new Set(memberships.filter(membership => membership.effective).map(membership => membership.teamId));
                    const memberEntries = foreignEntries.filter(entry => liveTeamIds.has(entry.teamId));
                    if (memberEntries.length > 0) {
                        const audiencePairs = await readArtifactTeamAudiencePairsInTx(tx, {
                            candidatePairs: memberEntries.map(entry => ({ artifactId: entry.sourceArtifactId, teamId: entry.teamId })),
                        });
                        for (const pair of await filterWorkflowSourceTeamsForActorInTx(
                            tx, actorAccountId, audiencePairs, memberships, authentication,
                        )) {
                            verifiedSourceTeamPairs.set(artifactTeamAudiencePairKey(pair.artifactId, pair.teamId), pair.relationship);
                        }
                        const grantedEntries = memberEntries.filter(entry => verifiedSourceTeamPairs.has(artifactTeamAudiencePairKey(entry.sourceArtifactId, entry.teamId)));
                        if (grantedEntries.length > 0) {
                            const grantByArtifact = await resolveArtifactAccessBatchInTx(tx, {
                                actorAccountId, authentication,
                                artifactIds: [...new Set(grantedEntries.map(entry => entry.sourceArtifactId))],
                            });
                            for (const entry of grantedEntries) {
                                const access = workflowRunAccessFromGrant(
                                    { ownerAccountId: entry.row.accountId, visibleTeamId: entry.row.visibleTeamId },
                                    grantByArtifact.get(entry.sourceArtifactId),
                                    verifiedSourceTeamPairs.get(artifactTeamAudiencePairKey(entry.sourceArtifactId, entry.teamId))!,
                                );
                                if (access) accessByKey.set(entry.key, access);
                            }
                        }
                    }
                }

                const admittedEntries: Array<Readonly<{ key: string; row: RunAudienceFacts & { id: string }; access: WorkflowRunAccess }>> = [];
                for (const [key, row] of uncachedEntries) {
                    const access = accessByKey.get(key);
                    if (access) admittedEntries.push({ key, row, access });
                }
                const audiences = recipients === "caller" ? admittedEntries.map(() => [actorAccountId])
                    : admittedEntries.length === 1
                    ? [await audienceFromFactsInTx(tx, admittedEntries[0]!.row, { sourceTeamRelationship: admittedEntries[0]!.access.sourceTeamRelationship })]
                    : await resolveWorkflowRunAdmissionRecipientAccountIdsBatchInTx(
                        tx,
                        admittedEntries.map(entry => entry.row),
                        verifiedSourceTeamPairs.size > 0 ? { verifiedSourceTeamPairs } : undefined,
                    );
                const resolved = new Map<string, { access: WorkflowRunAccess; audience: Set<string> }>();
                for (let i = 0; i < admittedEntries.length; i += 1) {
                    const entry = admittedEntries[i]!;
                    resolved.set(entry.key, { access: entry.access, audience: new Set(audiences[i]!) });
                }
                return resolved;
            })();
            for (const [key] of uncachedEntries) {
                authorityByFacts.set(key, batchPromise.then(resolved => {
                    const result = resolved.get(key);
                    if (!result) throw new WorkflowRunAccessError("run_not_found");
                    return result;
                }));
            }
        }
        const admitted = await Promise.all(rows.map(async (row, index) => ({
            row,
            ...await authorityByFacts.get(rowKeys[index]!)!,
        })));
        const recipientIds = [...new Set(admitted.flatMap(item => [...item.audience]))];
        const unreadRecipientIds = recipientIds.filter(id => !accountsById.has(id));
        // A caller-only census still needs the live owner's content witness for a shared Run.
        const accountIds = new Set([...recipientIds, ...admitted.map(({ access }) => access.ownerAccountId)]);
        const accounts = await readRecipientReadinessAccountsInTx(tx, [...accountIds].filter(id => !accountsById.has(id)));
        for (const account of accounts) accountsById.set(account.id, account);
        for (const [id, admission] of await readAccountResourceRecipientAdmissionsInTx(tx, unreadRecipientIds)) {
            recipientAdmissionsById.set(id, admission);
        }
        const currentnessByRunId = new Map(admitted.map(({ row, access }) => [row.id,
            projectOwnerAccountCurrentness(accountsById.get(access.ownerAccountId), row.detachedOwnerCurrentness)]));
        const retainedModes = retainedHistory ? await readRetainedWorkflowRunModesInTx(tx, admitted.map(({ row }) => ({
            source: row, id: row.id, currentMode: currentnessByRunId.get(row.id)!.mode,
        }))) : undefined;
        const modeFor = (runId: string) => retainedModes?.get(runId) ?? currentnessByRunId.get(runId)!.mode;
        const envelopeRunIds = admitted.flatMap(({ row }) => modeFor(row.id) === "plain" ? [] : [row.id]);
        const envelopes: Array<RunKeyEnvelope & { runId: string }> = [];
        for (const chunk of portableQueryChunks({ values: envelopeRunIds, bindingsPerValue: 1, fixedBindings: 4 })) {
            envelopes.push(...await tx.workflowRunDataKeyEnvelope.findMany({
                where: { runId: { in: [...chunk] }, ...(recipients === "caller" ? { recipientAccountId: actorAccountId } : {}) },
                select: { runId: true, recipientAccountId: true, recipientContentPublicKeyFingerprint: true, encryptedDataKey: true },
            }));
        }
        const envelopesByRunId = new Map<string, typeof envelopes>();
        for (const envelope of envelopes) {
            const values = envelopesByRunId.get(envelope.runId) ?? [];
            values.push(envelope);
            envelopesByRunId.set(envelope.runId, values);
        }
        return new Map(admitted.map(({ row, access, audience }) => [row.id, projectKeys(
            { actorAccountId, runId: row.id }, access, currentnessByRunId.get(row.id)!, modeFor(row.id),
            [...audience].flatMap(id => {
                const account = accountsById.get(id);
                return account ? [account] : [];
            }), envelopesByRunId.get(row.id) ?? [], recipientAdmissionsById,
        )]));
    };
}

/** The access facts and the owner's readiness, for a read that also projects the Run's keys. */
export const workflowRunKeyFactsSelect = {
    ...workflowRunAccessFactsSelect, account: { select: { ...RECIPIENT_READINESS_SELECT, seq: true } },
} as const;

/** Reads the one Run `where` names, with the caller's own fields beside the access facts. */
type WorkflowRunRowReader<R extends RunFacts> = (where: Prisma.AutomationRunWhereUniqueInput) => Promise<R | null>;

async function readAdmittedWorkflowRunInTx<R extends RunFacts>(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string; runId: string; requireAcceptedSnapshot?: true; authentication?: SessionAccessAuthentication;
    }>,
    readRow: WorkflowRunRowReader<R>,
) {
    const run = await readRow({ id: input.runId, workflowCustodyState: { not: null },
        ...(input.requireAcceptedSnapshot ? { workflowAcceptedSnapshotEnvelope: { not: null } } : {}) });
    if (!run || run.workflowCustodyState === null) throw new WorkflowRunAccessError("run_not_found");
    const access = await accessFromFactsInTx(tx, run, input.actorAccountId, input.authentication);
    if (!access) throw new WorkflowRunAccessError("run_not_found");
    return { run, access };
}

/** An origin reference needs the exact Run's read admission without loading its content. */
export async function assertReadableWorkflowRunInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; runId: string; authentication?: SessionAccessAuthentication;
}>): Promise<void> {
    await readAdmittedWorkflowRunInTx(tx, input, where => tx.automationRun.findUnique({
        where, select: workflowRunAccessFactsSelect,
    }));
}

/** The exact read admits the same retained parent row that its caller projects. */
export async function readWorkflowRunWithKeyProjectionInTx<R extends RunFacts & RunStoredProjectionSource & Readonly<{
    account: (RecipientReadinessRow & Readonly<{ seq: number }>) | null;
}>>(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string; runId: string; requireAcceptedSnapshot?: true; authentication?: SessionAccessAuthentication;
        retainedHistory?: true;
    }>,
    readRow: WorkflowRunRowReader<R>,
) {
    const { run, access } = await readAdmittedWorkflowRunInTx(tx, input, readRow);
    const keyCensus = await projectKeysInTx(tx, input, run, access, run.account, input.retainedHistory ? run : undefined);
    return { run, access, keyCensus };
}

/** Control/revision reads verify the same live Run access and fail-closed owner currentness without a recipient key census. */
export async function readWorkflowRunControlAccessInTx<R extends RunFacts>(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string; runId: string; requireAcceptedSnapshot?: true; authentication?: SessionAccessAuthentication;
    }>,
    readRow: WorkflowRunRowReader<R>,
) {
    const { run, access } = await readAdmittedWorkflowRunInTx(tx, input, readRow);
    const [ownerAccount] = await readRecipientReadinessAccountsInTx(tx, [access.ownerAccountId]);
    const ownerAccountCurrentness = projectOwnerAccountCurrentness(ownerAccount, run.detachedOwnerCurrentness);
    return {
        run,
        access,
        ownerAccountId: access.ownerAccountId,
        encryptionMode: ownerAccountCurrentness.mode,
    };
}

/** Authorized reads retain missing/stale keys as a truthful locked projection. */
export async function readWorkflowRunKeyProjectionInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; runId: string; authentication?: SessionAccessAuthentication;
}>): Promise<WorkflowRunRecipientCensusResponseV1> {
    return (await readWorkflowRunWithKeyProjectionInTx(tx, input,
        where => tx.automationRun.findUnique({ where, select: workflowRunKeyFactsSelect }))).keyCensus;
}

type WorkflowRunExecutionAdmission = NonNullable<WorkflowRunRecipientCensusInputV1["executionAdmission"]>;

async function admitWorkflowExecutionDestinationInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; sourceArtifactId: string | null; visibleTeamId?: string | null;
    authentication?: TeamOperationAuthenticationContext;
    artifactAuthentication?: SessionAccessAuthentication;
    executionAdmission: WorkflowRunExecutionAdmission;
}>, sourceAccess?: WorkflowRunAccess): Promise<string | null> {
    const visibleTeamId = input.executionAdmission.kind === "replay" ? sourceAccess?.visibleTeamId ?? null : null;
    if (input.visibleTeamId !== undefined && input.visibleTeamId !== visibleTeamId) throw new WorkflowRunAccessError("run_access_denied");
    // Foreign Run readers already passed this exact Team and grant check at source admission.
    // Owning a Run is independently sufficient to read it, so its owner still needs live Team access to replay into the Team.
    if (visibleTeamId && sourceAccess?.level === "owner") {
        const pair = input.sourceArtifactId
            ? await readWorkflowSourceTeamAudienceInTx(tx, input.sourceArtifactId, visibleTeamId) : undefined;
        if (!pair) throw new WorkflowRunAccessError("run_access_denied");
        const memberships = await resolveTeamMembershipContextsInTx(tx, { where: { teamId: visibleTeamId, accountId: input.actorAccountId } });
        const admitted = await filterWorkflowSourceTeamsForActorInTx(tx, input.actorAccountId, [pair], memberships, input.artifactAuthentication);
        if (admitted.length === 0) throw new WorkflowRunAccessError("run_access_denied");
    }
    if (visibleTeamId && !(await readQualifiedWorkflowAdmissionTeamsInTx(tx, {
        actorAccountId: input.actorAccountId, teamIds: [visibleTeamId], authentication: input.authentication,
    })).includes(visibleTeamId)) throw new WorkflowRunAccessError("run_access_denied");
    if (input.sourceArtifactId === null) {
        if (input.executionAdmission.kind === "test_step" && !input.executionAdmission.seed) return null;
        throw new WorkflowRunAccessError("invalid_input");
    }
    const access = sourceAccess && sourceAccess.level !== "owner" ? sourceAccess
        : await resolveArtifactAccessInTx(tx, { actorAccountId: input.actorAccountId, artifactId: input.sourceArtifactId,
            authentication: input.artifactAuthentication });
    if (!access) throw new WorkflowRunAccessError("run_not_found");
    if (access.level === "view" && input.executionAdmission.kind !== "replay") throw new WorkflowRunAccessError("run_access_denied");
    const revision = input.executionAdmission.kind === "replay" ? input.executionAdmission.targetRevision : undefined;
    if (revision) {
        const current = await tx.artifact.findFirst({ where: { id: input.sourceArtifactId,
            headerVersion: revision.headerVersion, bodyVersion: revision.bodyVersion }, select: { id: true } });
        if (!current) throw new WorkflowRunAccessError("currentness_conflict");
    }
    return visibleTeamId;
}

async function readWorkflowExecutionSourceInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; runId: string; sourceArtifactId: string | null; seededFromRunId: string;
    artifactAuthentication?: SessionAccessAuthentication;
}>) {
    if (input.seededFromRunId === input.runId) throw new WorkflowRunAccessError("invalid_input");
    const source = await readWorkflowRunWithKeyProjectionInTx(tx, {
        runId: input.seededFromRunId, actorAccountId: input.actorAccountId, requireAcceptedSnapshot: true,
        authentication: input.artifactAuthentication,
    }, where => tx.automationRun.findUnique({ where, select: { ...workflowRunKeyFactsSelect, workflowAcceptedSnapshotEnvelope: true } }));
    if (source.run.sourceArtifactId !== input.sourceArtifactId) throw new WorkflowRunAccessError("invalid_input");
    const envelope = source.run.workflowAcceptedSnapshotEnvelope;
    const storedMode = envelope === null ? null : readWorkflowStoredEnvelopeMode(envelope);
    if (!isWorkflowExecutionSourceCurrent(storedMode, source.keyCensus.encryptionMode)) {
        throw new WorkflowRunAccessError("content_unavailable");
    }
    return source;
}

/** SEC D14: replay destination audience must not expand beyond the source Run's admitted recipients. */
function assertReplayDestinationSubsetOfSourceRecipients(
    sourceKeyCensus: WorkflowRunRecipientCensusResponseV1,
    destinationAccountIds: readonly string[],
): void {
    if (sourceKeyCensus.encryptionMode !== "e2ee") return;
    const sourceRecipientIds = new Set(
        sourceKeyCensus.recipients
            .filter(recipient => recipient.recipientContentPublicKeyFingerprint !== null)
            .map(recipient => recipient.recipientAccountId),
    );
    for (const recipientAccountId of destinationAccountIds) {
        if (!sourceRecipientIds.has(recipientAccountId)) {
            throw new WorkflowRunAccessError("run_access_denied");
        }
    }
}

/** Source read and destination use are checked together under the Run admission lock. */
export async function admitWorkflowRunExecutionInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; runId: string; encryptionMode: "plain" | "e2ee";
    sourceArtifactId: string | null; visibleTeamId?: string | null;
    authentication?: TeamOperationAuthenticationContext;
    artifactAuthentication?: SessionAccessAuthentication;
    executionAdmission: WorkflowRunExecutionAdmission;
}>): Promise<string | null> {
    const { executionAdmission } = input;
    const source = executionAdmission.kind === "replay" ? executionAdmission : executionAdmission.seed;
    let sourceAccess: WorkflowRunAccess | undefined;
    let sourceKeyCensus: WorkflowRunRecipientCensusResponseV1 | undefined;
    if (source) {
        const { access, keyCensus } = await readWorkflowExecutionSourceInTx(tx, { ...input, seededFromRunId: source.seededFromRunId });
        sourceAccess = access;
        sourceKeyCensus = keyCensus;
        if (keyCensus.encryptionMode === "e2ee") {
            if (!keyCensus.callerDataEncryptionKey) throw new WorkflowRunAccessError("waiting_for_keys");
            if (input.encryptionMode !== "e2ee") throw new WorkflowRunAccessError("run_access_denied");
        }
        const attempt = await tx.workflowRunInvocation.findFirst({
            where: { id: source.sourceAttemptId, runId: source.seededFromRunId,
                sequence: { gt: 0n, lt: BigInt(WORKFLOW_ADMISSION_REVIEW_SLOT_V1.sequence) } }, select: { id: true },
        });
        if (!attempt) throw new WorkflowRunAccessError("invalid_input");
    }
    const visibleTeamId = await admitWorkflowExecutionDestinationInTx(tx, input, sourceAccess);
    if (sourceKeyCensus && executionAdmission.kind === "replay") {
        const destinationAudience = await audienceFromFactsInTx(tx, {
            accountId: input.actorAccountId,
            sourceArtifactId: input.sourceArtifactId,
            visibleTeamId,
        });
        assertReplayDestinationSubsetOfSourceRecipients(sourceKeyCensus, destinationAudience);
    }
    return visibleTeamId;
}

/** Before first sealing, the starter can census the chosen saved-source audience. */
export async function readWorkflowRunRecipientCensusInTx(tx: Tx, input: WorkflowRunRecipientCensusInputV1 & {
    actorAccountId: string; authentication?: TeamOperationAuthenticationContext;
    artifactAuthentication?: SessionAccessAuthentication;
}): Promise<WorkflowRunRecipientCensusResponseV1> {
    const row = await tx.automationRun.findUnique({ where: { id: input.runId },
        select: { ...runCensusFactsSelect, ...workflowRunConsentSourceSelect } });
    if (row && row.workflowAcceptedSnapshotEnvelope !== null) return readWorkflowRunKeyProjectionInTx(tx, {
        actorAccountId: input.actorAccountId, runId: input.runId, authentication: input.artifactAuthentication,
    });
    if (row && row.accountId !== input.actorAccountId) throw new WorkflowRunAccessError("run_not_found");
    const sourceArtifactId = input.sourceArtifactId ?? null;
    const seed = input.executionAdmission?.kind === "replay" ? input.executionAdmission : input.executionAdmission?.seed;
    const source = !row && seed
        ? await readWorkflowExecutionSourceInTx(tx, { ...input, sourceArtifactId, seededFromRunId: seed.seededFromRunId })
        : undefined;
    const sourceKeyCensus = source?.keyCensus;
    if (sourceKeyCensus?.encryptionMode === "e2ee" && !sourceKeyCensus.callerDataEncryptionKey) {
        throw new WorkflowRunAccessError("waiting_for_keys");
    }
    const visibleTeamId = !row && input.executionAdmission
        ? await admitWorkflowExecutionDestinationInTx(tx, { ...input, sourceArtifactId, executionAdmission: input.executionAdmission }, source?.access)
        : await resolveWorkflowRunAdmissionVisibilityInTx(tx, { actorAccountId: input.actorAccountId, sourceArtifactId,
            visibleTeamId: input.visibleTeamId, authentication: input.authentication, artifactAuthentication: input.artifactAuthentication,
            consentFor: row ? readWorkflowRunConsentFor(row) : null });
    const account = await tx.account.findUnique({ where: { id: input.actorAccountId }, select: { id: true } });
    if (!account) throw new WorkflowRunAccessError("run_not_found");
    const facts = { accountId: input.actorAccountId, sourceArtifactId, visibleTeamId };
    const census = await projectKeysInTx(tx, { ...input, prospective: true }, facts, {
        ownerAccountId: input.actorAccountId, level: "owner", visibleTeamId,
    });
    if (sourceKeyCensus && input.executionAdmission?.kind === "replay") {
        assertReplayDestinationSubsetOfSourceRecipients(
            sourceKeyCensus,
            census.recipients.map(recipient => recipient.recipientAccountId),
        );
    }
    return census;
}

/** Only the Run's owner may bring a key sealed with their own secret, and only where the owner's copy is written. */
function validateEnvelopeInputs(envelopes: readonly WorkflowRunRecipientKeyEnvelopeV1[], selfRecipientAccountId?: string): void {
    if (new Set(envelopes.map(envelope => envelope.recipientAccountId)).size !== envelopes.length) throw new WorkflowRunAccessError("invalid_input");
    for (const envelope of envelopes) {
        const tag = readEncryptedDataKeyEnvelopeV1Tag(privacyKit.decodeBase64(envelope.encryptedDataKey));
        if (tag === ENCRYPTED_DATA_KEY_LEGACY_TAG || tag === ENCRYPTED_DATA_KEY_OTHER_TAG
            || tag === ENCRYPTED_DATA_KEY_SELF_TAG && envelope.recipientAccountId === selfRecipientAccountId) continue;
        throw new WorkflowRunAccessError("invalid_input");
    }
}
type PreparedRunEnvelopes = Readonly<{
    runId: string; recipientKeyEnvelopes: readonly WorkflowRunRecipientKeyEnvelopeV1[];
    ownerId: string; audience: ReadonlySet<string>; ownerTargetFingerprint?: string;
    targetAccountRecipient?: VerifiedOtherResourceRecipientV1;
}>;

function recipientIdsForPreparedEnvelopes(input: PreparedRunEnvelopes): string[] {
    return input.recipientKeyEnvelopes.map(envelope => envelope.recipientAccountId)
        .filter(id => input.audience.has(id) && !(input.ownerTargetFingerprint !== undefined && id === input.ownerId));
}

function admitPreparedEnvelopes(
    input: PreparedRunEnvelopes,
    recipientsById: ReadonlyMap<string, ResourceRecipientAccountRow>,
) {
    const { ownerId, audience, ownerTargetFingerprint, targetAccountRecipient } = input;
    const accepted: Prisma.WorkflowRunDataKeyEnvelopeCreateManyInput[] = [];
    const skippedRecipientAccountIds: string[] = [];
    for (const envelope of input.recipientKeyEnvelopes) {
        const bytes = privacyKit.decodeBase64(envelope.encryptedDataKey);
        const normalized = {
            accountId: envelope.recipientAccountId,
            encryptedDataKey: bytes,
            recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint,
        };
        const rejection = ownerTargetFingerprint !== undefined && normalized.accountId === ownerId
            ? readTargetOwnerRecipientEnvelopeRejectionV1({
                ownerAccountId: ownerId,
                ownerContentPublicKeyFingerprint: ownerTargetFingerprint,
                targetRecipient: targetAccountRecipient,
                acceptsSelf: true,
                envelopes: [normalized],
            })
            : readResourceRecipientEnvelopeRejectionV1({ envelopes: [normalized], recipientsById, selfRecipientAccountId: ownerId });
        if (!audience.has(normalized.accountId) || rejection) {
            skippedRecipientAccountIds.push(normalized.accountId);
            continue;
        }
        accepted.push({ runId: input.runId, recipientAccountId: envelope.recipientAccountId,
            encryptedDataKey: new Uint8Array(bytes),
            recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint });
    }
    return { accepted, skippedRecipientAccountIds };
}

async function applyPreparedEnvelopesInTx(tx: Tx, input: Readonly<{
    row: RunFacts; runId: string; recipientKeyEnvelopes: readonly WorkflowRunRecipientKeyEnvelopeV1[];
}>): Promise<WorkflowRunRecipientKeyEnvelopeCommitResponseV1> {
    const prepared = { ...input, ownerId: input.row.accountId, audience: new Set(await audienceFromFactsInTx(tx, input.row)) };
    const accounts = await readExplicitResourceRecipientAccountsInTx(tx, recipientIdsForPreparedEnvelopes(prepared), {});
    const { accepted, skippedRecipientAccountIds } = admitPreparedEnvelopes(prepared, new Map(accounts.map(account => [account.id, account])));
    const appliedRecipientAccountIds = accepted.map(row => row.recipientAccountId);
    if (accepted.length === 1) {
        const [row] = accepted;
        await tx.workflowRunDataKeyEnvelope.upsert({
            where: { runId_recipientAccountId: { runId: row.runId, recipientAccountId: row.recipientAccountId } },
            create: row, update: { encryptedDataKey: row.encryptedDataKey,
                recipientContentPublicKeyFingerprint: row.recipientContentPublicKeyFingerprint },
            select: { runId: true },
        });
    } else {
        // The Run publication lock serializes key writers. Replacing these
        // exact composite keys is atomic within that transaction.
        for (const rows of portableQueryChunks({ values: accepted, bindingsPerValue: 4 })) {
            await tx.workflowRunDataKeyEnvelope.deleteMany({ where: {
                runId: input.runId, recipientAccountId: { in: rows.map(row => row.recipientAccountId) },
            } });
            await tx.workflowRunDataKeyEnvelope.createMany({ data: [...rows] });
        }
    }
    return { appliedRecipientAccountIds, skippedRecipientAccountIds };
}

export async function storeWorkflowRunInitialKeyEnvelopesInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; runId: string; sourceArtifactId: string | null; visibleTeamId: string | null;
    encryptionMode: "plain" | "e2ee"; recipientKeyEnvelopes: readonly WorkflowRunRecipientKeyEnvelopeV1[];
}>): Promise<void> {
    validateEnvelopeInputs(input.recipientKeyEnvelopes, input.actorAccountId);
    if (input.encryptionMode === "plain") {
        if (input.recipientKeyEnvelopes.length > 0) throw new WorkflowRunAccessError("data_key_not_required");
        return;
    }
    const row = await readRunFactsInTx(tx, input.runId);
    if (!row || row.accountId !== input.actorAccountId || row.sourceArtifactId !== input.sourceArtifactId || row.visibleTeamId !== input.visibleTeamId) throw new WorkflowRunAccessError("currentness_conflict");
    const owner = input.recipientKeyEnvelopes.find(envelope => envelope.recipientAccountId === row.accountId);
    if (!owner) throw new WorkflowRunAccessError("content_unavailable");
    const applied = await applyPreparedEnvelopesInTx(tx, { row, runId: input.runId, recipientKeyEnvelopes: input.recipientKeyEnvelopes });
    if (!applied.appliedRecipientAccountIds.includes(row.accountId)) throw new WorkflowRunAccessError("content_unavailable");
}

/** Opaque preparation is a key-holder operation, not edit authority on Run content. */
export async function commitWorkflowRunRecipientKeyEnvelopesInTx(tx: Tx, input: WorkflowRunRecipientKeyEnvelopeCommitInputV1 & Readonly<{
    actorAccountId: string; authentication?: SessionAccessAuthentication;
}>): Promise<WorkflowRunRecipientKeyEnvelopeCommitResponseV1> {
    validateEnvelopeInputs(input.recipientKeyEnvelopes);
    const access = await resolveWorkflowRunAccessInTx(tx, input);
    if (!access) throw new WorkflowRunAccessError("run_not_found");
    await acquireWorkflowPublicationLocksInTx(tx, { accountId: access.ownerAccountId, runIds: [input.runId] });
    const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, access.ownerAccountId, "content");
    if (fence.status !== "ready") throw new WorkflowRunAccessError("content_unavailable");
    const census = await readWorkflowRunKeyProjectionInTx(tx, input);
    if (census.encryptionMode === "plain") throw new WorkflowRunAccessError("data_key_not_required");
    if (!census.callerDataEncryptionKey || !census.dataEncryptionKey) throw new WorkflowRunAccessError("content_unavailable");
    if (!isDeepStrictEqual(privacyKit.decodeBase64(census.dataEncryptionKey), privacyKit.decodeBase64(input.expectedDataEncryptionKey))) throw new WorkflowRunAccessError("currentness_conflict");
    const row = await readRunFactsInTx(tx, input.runId);
    if (!row) throw new WorkflowRunAccessError("run_not_found");
    const censusByRecipient = new Map(census.recipients.map(recipient => [recipient.recipientAccountId, recipient]));
    const envelopes: WorkflowRunRecipientKeyEnvelopeV1[] = [];
    const skippedRecipientAccountIds: string[] = [];
    for (const envelope of input.recipientKeyEnvelopes) {
        const recipientAccountId = envelope.recipientAccountId;
        const recipient = censusByRecipient.get(recipientAccountId);
        // Account transitions own the owner token. A reader may prepare another recipient's owed copy.
        if (recipientAccountId === row.accountId || (access.level !== "owner" && recipientAccountId !== input.actorAccountId
            && (!recipient || !isResourceRecipientEnvelopeOwedV1(recipient)))) {
            skippedRecipientAccountIds.push(recipientAccountId);
        } else {
            envelopes.push(envelope);
        }
    }
    const result = await applyPreparedEnvelopesInTx(tx, { row, runId: input.runId, recipientKeyEnvelopes: envelopes });
    await markAccountsChanged(tx, { accountIds: result.appliedRecipientAccountIds, kind: "account", entityId: `workflow-run:${input.runId}` });
    return { ...result, skippedRecipientAccountIds: [...result.skippedRecipientAccountIds, ...skippedRecipientAccountIds] };
}

/** The Account transition replaces keys in the transaction that reseals their Run content. */
export async function replaceWorkflowRunKeyEnvelopesInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; encryptionMode: "plain" | "e2ee";
    runs: readonly Readonly<{
        runId: string; expectedDataEncryptionKey?: string | null;
        recipientKeyEnvelopes: readonly WorkflowRunRecipientKeyEnvelopeV1[];
    }>[];
    ownerContentPublicKeyFingerprint?: string;
    targetAccountRecipient?: VerifiedOtherResourceRecipientV1;
}>): Promise<void> {
    if (input.runs.length === 0) return;
    const ownerId = input.actorAccountId;
    const account = await tx.account.findUnique({ where: { id: ownerId }, select: { encryptionMode: true } });
    if (!account) throw new WorkflowRunAccessError("currentness_conflict");
    const sourceMode = resolveEffectiveAccountEncryptionModeFromAccountRow(account);
    if (sourceMode.status !== "ready") throw new WorkflowRunAccessError("content_unavailable");

    const runIds = input.runs.map(run => run.runId);
    const select = { id: true, accountId: true, sourceArtifactId: true, visibleTeamId: true } as const;
    const rowsById = new Map<string, Prisma.AutomationRunGetPayload<{ select: typeof select }>>();
    const keysByRunId = new Map<string, Uint8Array>();
    const idChunks = portableQueryChunks({ values: runIds, bindingsPerValue: 1, fixedBindings: 1 });
    for (const ids of idChunks) {
        const rows = await tx.automationRun.findMany({ where: { id: { in: [...ids] }, accountId: ownerId }, select });
        for (const row of rows) rowsById.set(row.id, row);
        const keys = await tx.workflowRunDataKeyEnvelope.findMany({
            where: { runId: { in: [...ids] }, recipientAccountId: ownerId },
            select: { runId: true, encryptedDataKey: true },
        });
        for (const key of keys) keysByRunId.set(key.runId, key.encryptedDataKey);
    }
    const rows = input.runs.map(run => {
        validateEnvelopeInputs(run.recipientKeyEnvelopes, ownerId);
        const row = rowsById.get(run.runId);
        if (!row) throw new WorkflowRunAccessError("currentness_conflict");
        const ownerKey = keysByRunId.get(run.runId);
        if (sourceMode.mode === "e2ee" && !ownerKey) throw new WorkflowRunAccessError("content_unavailable");
        if (ownerKey ? run.expectedDataEncryptionKey == null
            || !isDeepStrictEqual(new Uint8Array(ownerKey), privacyKit.decodeBase64(run.expectedDataEncryptionKey)) : run.expectedDataEncryptionKey != null) {
            throw new WorkflowRunAccessError("currentness_conflict");
        }
        if (input.encryptionMode === "plain" && run.recipientKeyEnvelopes.length > 0) throw new WorkflowRunAccessError("data_key_not_required");
        if (input.encryptionMode === "e2ee" && !run.recipientKeyEnvelopes.some(envelope => envelope.recipientAccountId === ownerId)) {
            throw new WorkflowRunAccessError("content_unavailable");
        }
        return row;
    });

    const replacements: Prisma.WorkflowRunDataKeyEnvelopeCreateManyInput[] = [];
    if (input.encryptionMode === "e2ee") {
        const targetAccountRecipient = input.targetAccountRecipient;
        if (targetAccountRecipient && targetAccountRecipient.recipientAccountId !== ownerId) {
            throw new WorkflowRunAccessError("invalid_input");
        }
        const ownerTargetFingerprint = targetAccountRecipient?.bindingFingerprint ?? input.ownerContentPublicKeyFingerprint;
        const audiences = await resolveWorkflowRunAdmissionRecipientAccountIdsBatchInTx(tx, rows);
        const prepared = input.runs.map((run, index) => ({
            ...run, ownerId, audience: new Set(audiences[index]), ownerTargetFingerprint, targetAccountRecipient,
        }));
        const recipientIds = [...new Set(prepared.flatMap(recipientIdsForPreparedEnvelopes))];
        const accounts = await readExplicitResourceRecipientAccountsInTx(tx, recipientIds, {});
        const recipientsById = new Map(accounts.map(row => [row.id, row]));
        for (const run of prepared) {
            const { accepted } = admitPreparedEnvelopes(run, recipientsById);
            if (!accepted.some(key => key.recipientAccountId === ownerId)) throw new WorkflowRunAccessError("content_unavailable");
            for (const key of accepted) replacements.push(key);
        }
    }

    for (const ids of idChunks) {
        await tx.workflowRunDataKeyEnvelope.deleteMany({ where: { runId: { in: [...ids] } } });
    }
    for (const rows of portableQueryChunks({ values: replacements, bindingsPerValue: 4 })) {
        await tx.workflowRunDataKeyEnvelope.createMany({ data: [...rows] });
    }
}
