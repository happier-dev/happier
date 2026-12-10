import { isDeepStrictEqual } from "node:util";
import * as privacyKit from "privacy-kit";
import { parseEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';
import { projectAutomationAccountCurrentnessWitnessV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { resolveWorkflowRunVisibleTeamV1, type WorkflowRunConsentForV1 } from '@happier-dev/protocol/workflows';
import { ArtifactCoarseKindV1Schema, getArtifactTeamResourceStoredKindsV1, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import type { WorkflowRunRecipientCensusInputV1, WorkflowRunRecipientCensusResponseV1, WorkflowRunRecipientKeyEnvelopeV1, WorkflowRunRecipientKeyEnvelopeCommitInputV1, WorkflowRunRecipientKeyEnvelopeCommitResponseV1 } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { automationConsentReferenceSelect, readAutomationDefinitionConsentFor } from '@/app/automations/automationActionTriggerConfiguration';
import { resolveArtifactAccessBatchInTx, resolveArtifactAccessInTx, resolveArtifactAudienceInTx, resolveArtifactAudiencesInTx, type ArtifactAccess } from "@/app/artifacts/artifactAccessService";
import { readAccessibleArtifactIdsInTx } from '@/app/artifacts/artifactGrantStorageAdapter';
import { resolveTeamMembershipContextsInTx } from "@/app/teams/memberships/effectiveMembership";
import { qualifyTeamProjectionReadAuthenticationsInTx, resolveTeamActorContextsInTx,
    type TeamOperationAuthenticationContext } from "@/app/teams/actorContext";
import { toTeamViewer } from "@/app/teams/viewer";
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from "@/app/encryption/accountEncryptionMode";
import { acquireAccountEncryptionTransitionFenceInTx, deriveAccountEncryptionMigrationKeyFingerprints } from "@/app/encryption/accountEncryptionTransition";
import { deriveAccountEncryptionCurrentnessFromRow, readCurrentAccountResourceRecipientsInTx, type CurrentAccountResourceRecipient } from "@/app/encryption/accountContentKeyAdmission";
import { classicalRecipientEnvelopeWriteFilter, deriveAccountRecipientEnvelopeReadinessFromRow, readAccountSealRecipientInTx } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { readExplicitResourceRecipientAccountsInTx, readResourceRecipientEnvelopeRejectionV1, readTargetOwnerRecipientEnvelopeRejectionV1 } from "@/app/encryption/savedSecretRecipientEnvelopeCensus";
import { projectRecipientContentKey, RECIPIENT_READINESS_SELECT, type RecipientReadinessRow } from "@/app/session/encryption/sessionDataKeyRecipientProjection";
import { markAccountsChanged } from "@/app/changes/markAccountChanged";
import { acquireWorkflowPublicationLocksInTx } from "./acquireWorkflowPublicationLocksInTx";
import type { WorkflowDiscussionOriginV1 } from '@happier-dev/protocol/workflows/workflowDestinationsV1';
import { resolveDiscussionContextInTx, discussionContextStorageAdapter } from '@/app/discussions/access';
import { readDiscussionMessageInTx } from '@/app/discussions/queries';
import { admitDiscussionSecondOpinionSourceInTx } from '@/app/discussions/secondOpinion';
import { mayInjectResourceContextInTx } from '@/app/session/access/sessionContextInjection';
import { backgroundDeliveryAuthentication, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { Prisma } from '@prisma/client';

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
    const [context, row] = await Promise.all([
        resolveDiscussionContextInTx(tx, { discussionId, accountId: input.accountId, authentication }),
        tx.discussion.findUnique({ where: { id: discussionId }, select: { archivedAt: true, anchorV1: true } }),
    ]);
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
    const [sessionChecks, runtime] = await Promise.all([
        Promise.all(uniqueTargetSessionIds.map(async sessionId => {
            const [source, disclosure] = await Promise.all([
                admitDiscussionSecondOpinionSourceInTx(tx, {
                    actorAccountId: input.accountId,
                    authentication,
                    anchor: row.anchorV1,
                    destination: { kind: 'session', sessionId },
                }),
                mayInjectResourceContextInTx(tx, {
                    configuringAccountId: input.accountId,
                    authentication,
                    source: { kind: 'resource', resourceId: discussionId, adapter: discussionContextStorageAdapter },
                    destination: { kind: 'session', sessionId },
                }),
            ]);
            return source.ok && disclosure.ok;
        })),
        resolveDiscussionContextInTx(tx, {
            discussionId,
            accountId: input.accountId,
            authentication: backgroundDeliveryAuthentication(),
        }),
    ]);
    if (sessionChecks.some(ok => !ok)) throw new WorkflowRunAccessError('run_access_denied');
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
}
const runAccessFactsSelect = {
    accountId: true, sourceArtifactId: true, visibleTeamId: true,
    workflowCustodyState: true, account: { select: { encryptionMode: true } },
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
const runFactsSelect = { ...runAccessFactsSelect, workflowAcceptedSnapshotEnvelope: true } as const;
async function readRunFactsInTx(tx: Tx, runId: string) {
    return tx.automationRun.findUnique({ where: { id: runId }, select: runFactsSelect });
}
type RunFacts = NonNullable<Awaited<ReturnType<typeof readRunFactsInTx>>>;
type RunAudienceFacts = Pick<RunFacts, 'accountId' | 'workflowCustodyState' | 'sourceArtifactId' | 'visibleTeamId'>;

function readFrozenRunAudience(row: RunAudienceFacts) {
    if (row.workflowCustodyState === null || !row.sourceArtifactId || !row.visibleTeamId) return null;
    return { sourceArtifactId: row.sourceArtifactId, teamId: row.visibleTeamId };
}

async function isLiveTeamMemberInTx(tx: Tx, teamId: string, accountId: string): Promise<boolean> {
    const memberships = await resolveTeamMembershipContextsInTx(tx, { where: { teamId, accountId } });
    return memberships.some(membership => membership.effective);
}

const WORKFLOW_ARTIFACT_STORED_KINDS = [
    ...getArtifactTeamResourceStoredKindsV1().workflows,
    ...ArtifactCoarseKindV1Schema.options,
    WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
] as const;

/** A Run's frozen Team remains an audience only while that exact source grant exists. */
async function readGrantedTeamIdsInTx(tx: Tx, sourceArtifactId: string, candidateTeamIds: readonly string[]): Promise<string[]> {
    const uniqueTeamIds = [...new Set(candidateTeamIds)];
    if (uniqueTeamIds.length === 0) return [];
    const grantedTeamIds: string[] = [];
    for (const chunk of portableQueryChunks({ values: uniqueTeamIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        const grants = await tx.artifactGrant.findMany({
            where: { principalKind: 'team', artifactId: sourceArtifactId, teamId: { in: [...chunk] } }, select: { teamId: true },
        });
        for (const grant of grants) {
            if (grant.teamId) grantedTeamIds.push(grant.teamId);
        }
    }
    return grantedTeamIds;
}

export type WorkflowRunAudiencePair = Readonly<{ sourceArtifactId: string; visibleTeamId: string }>;

/** Collection adapters consume these same source grants and live memberships. */
export async function resolveWorkflowRunVisibilityScopesInTx(tx: Tx, input: Readonly<{
    actorAccountId: string;
} & ({ sourceArtifactIds?: readonly string[]; candidatePairs?: never }
    | { candidatePairs: readonly WorkflowRunAudiencePair[]; sourceArtifactIds?: never })>):
    Promise<ReadonlyArray<Readonly<{ sourceArtifactId: string; visibleTeamIds: readonly string[] }>>> {
    const artifactFilter: Prisma.ArtifactWhereInput = {
        deletedAt: null,
        OR: [{ kind: null }, { kind: { in: [...WORKFLOW_ARTIFACT_STORED_KINDS] } }],
    };
    const fixedBindings = WORKFLOW_ARTIFACT_STORED_KINDS.length + 4;
    const selections = input.candidatePairs !== undefined
        ? portableQueryChunks({ values: input.candidatePairs, bindingsPerValue: 3, fixedBindings }).map(chunk => ({
            where: { OR: chunk.map(pair => ({ artifactId: pair.sourceArtifactId, teamId: pair.visibleTeamId })) },
            bindings: chunk.length * 2,
            teamIds: [...new Set(chunk.map(pair => pair.visibleTeamId))],
        }))
        : input.sourceArtifactIds !== undefined
            ? portableQueryChunks({ values: [...new Set(input.sourceArtifactIds)], bindingsPerValue: 2, fixedBindings }).map(chunk => ({
                where: { artifactId: { in: [...chunk] } },
                bindings: chunk.length,
                teamIds: undefined,
            }))
            : [{ where: undefined, bindings: 0, teamIds: undefined }];
    const teamsBySource = new Map<string, Set<string>>();
    for (const { where, bindings, teamIds } of selections) {
        const memberships = await resolveTeamMembershipContextsInTx(tx, { where: {
            accountId: input.actorAccountId,
            ...(teamIds ? { teamId: { in: teamIds } } : where ? { team: { artifactGrants: { some: where } } } : {}),
        } });
        const liveTeamIds = [...new Set(memberships.filter(membership => membership.effective).map(membership => membership.teamId))];
        for (const teamChunk of portableQueryChunks({ values: liveTeamIds, bindingsPerValue: 1, fixedBindings: fixedBindings + bindings })) {
            const grants = await tx.artifactGrant.findMany({
                where: { ...where, principalKind: 'team', teamId: { in: [...teamChunk] }, artifact: artifactFilter },
                select: { artifactId: true, teamId: true },
            });
            for (const { artifactId, teamId } of grants) {
                if (!teamId) continue;
                const teams = teamsBySource.get(artifactId) ?? new Set<string>();
                teams.add(teamId);
                teamsBySource.set(artifactId, teams);
            }
        }
    }
    if (teamsBySource.size === 0) return [];
    const accessibleIds = await readAccessibleArtifactIdsInTx(tx, {
        actorAccountId: input.actorAccountId, artifactIds: [...teamsBySource.keys()],
    });
    return [...teamsBySource].filter(([sourceArtifactId]) => accessibleIds.has(sourceArtifactId))
        .map(([sourceArtifactId, visibleTeamIds]) => ({ sourceArtifactId, visibleTeamIds: [...visibleTeamIds] }));
}
/** Authorize references to already-selected Runs in one audience batch, with no Run rereads. */
export async function resolveReadableWorkflowRunIdsInTx(tx: Tx, actorAccountId: string,
    rows: readonly (RunAudienceFacts & Readonly<{ id: string }>)[],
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
        actorAccountId, sourceArtifactIds: [...new Set(shared.map(row => row.sourceArtifactId))],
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

    const artifactIds = [...new Set(sharedRows.map(row => row.sourceArtifactId))];
    const grantedPairs = new Set<string>();
    for (const chunk of portableQueryChunks({ values: artifactIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const grants = await tx.artifactGrant.findMany({
            where: { principalKind: 'team', artifactId: { in: [...chunk] } },
            select: { artifactId: true, teamId: true },
        });
        for (const grant of grants) {
            if (grant.teamId) grantedPairs.add(`${grant.artifactId}\u0000${grant.teamId}`);
        }
    }
    const grantedSharedRows = sharedRows.filter(row => grantedPairs.has(`${row.sourceArtifactId}\u0000${row.visibleTeamId}`));
    if (grantedSharedRows.length === 0) return readableByRunId;

    const grantedTeamIds = [...new Set(grantedSharedRows.map(row => row.visibleTeamId))];
    const foreignAccounts = [...new Set(grantedSharedRows.flatMap(row => row.foreignAccountIds))];
    const liveMembersByTeam = new Map<string, Set<string>>();
    for (const teamChunk of portableQueryChunks({ values: grantedTeamIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const fixedForAccounts = teamChunk.length + 2;
        for (const accountChunk of portableQueryChunks({ values: foreignAccounts, bindingsPerValue: 1, fixedBindings: fixedForAccounts })) {
            const memberships = await resolveTeamMembershipContextsInTx(tx, {
                where: { teamId: { in: [...teamChunk] }, accountId: { in: [...accountChunk] } },
            });
            for (const membership of memberships) {
                if (!membership.effective) continue;
                const members = liveMembersByTeam.get(membership.teamId);
                if (members) members.add(membership.accountId);
                else liveMembersByTeam.set(membership.teamId, new Set([membership.accountId]));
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
            if (liveMembers.has(accountId) && artifactAudience.has(accountId)) {
                readable.add(accountId);
            }
        }
    }
    return readableByRunId;
}

function workflowRunAccessFromGrant(
    common: Readonly<{ ownerAccountId: string; visibleTeamId: string | null }>,
    grant: ArtifactAccess | null | undefined,
): WorkflowRunAccess | null {
    return grant ? { ...common, level: grant.level === "owner" ? "admin" : grant.level as WorkflowRunAccess["level"] } : null;
}

async function accessFromFactsInTx(tx: Tx, row: RunAudienceFacts, actorAccountId: string): Promise<WorkflowRunAccess | null> {
    const common = { ownerAccountId: row.accountId, visibleTeamId: row.visibleTeamId };
    if (row.accountId === actorAccountId) return { ...common, level: "owner" };
    const audience = readFrozenRunAudience(row);
    if (!audience || !await isLiveTeamMemberInTx(tx, audience.teamId, actorAccountId)) return null;
    if ((await readGrantedTeamIdsInTx(tx, audience.sourceArtifactId, [audience.teamId])).length === 0) return null;
    const grant = await resolveArtifactAccessInTx(tx, { actorAccountId, artifactId: audience.sourceArtifactId });
    return workflowRunAccessFromGrant(common, grant);
}

/** Run visibility consumes the frozen Team and the document's one live grant owner. */
export async function resolveWorkflowRunAccessInTx(tx: Tx, input: Readonly<{ actorAccountId: string; runId: string }>): Promise<WorkflowRunAccess | null> {
    const row = await readRunFactsInTx(tx, input.runId);
    return row ? accessFromFactsInTx(tx, row, input.actorAccountId) : null;
}

/** Only viewable granted Teams are eligible; several require the caller's choice. */
export async function resolveWorkflowRunAdmissionVisibilityInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; sourceArtifactId: string | null; visibleTeamId?: string | null;
    consentFor?: WorkflowRunConsentForV1 | null;
    authentication?: TeamOperationAuthenticationContext;
}>): Promise<string | null> {
    if (input.sourceArtifactId && !await resolveArtifactAccessInTx(tx, { actorAccountId: input.actorAccountId, artifactId: input.sourceArtifactId })) {
        throw new WorkflowRunAccessError("run_not_found");
    }
    const grants = input.sourceArtifactId && !input.consentFor
        ? await tx.artifactGrant.findMany({ where: { principalKind: 'team', artifactId: input.sourceArtifactId }, select: { teamId: true } }) : [];
    const viewableTeamIds = await readQualifiedWorkflowAdmissionTeamsInTx(tx, {
        actorAccountId: input.actorAccountId, teamIds: grants.map(grant => grant.teamId!), authentication: input.authentication,
    });
    const visibility = resolveWorkflowRunVisibleTeamV1(viewableTeamIds, input.visibleTeamId, input.consentFor);
    if (!visibility.ok) throw new WorkflowRunAccessError(visibility.code);
    return visibility.visibleTeamId;
}

async function readQualifiedWorkflowAdmissionTeamsInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; teamIds: readonly string[]; authentication?: TeamOperationAuthenticationContext;
}>): Promise<string[]> {
    const contexts = await resolveTeamActorContextsInTx(tx, input);
    const viewers = [...contexts.values()].filter(context => toTeamViewer(context) !== null);
    const qualifications = await qualifyTeamProjectionReadAuthenticationsInTx(tx, {
        contexts: viewers.filter(context => context.teamCapabilities.viewTeam || !context.homeAuthority.manageAllTeams),
        ...input.authentication,
    });
    // Like the Team summary read, independent Home administration does not depend on Team authentication.
    if (viewers.some(context => !context.homeAuthority.manageAllTeams && !qualifications.get(context.team.id)?.ok)) {
        throw new WorkflowRunAccessError("run_access_denied");
    }
    return viewers.map(context => context.team.id);
}

async function audienceFromFactsInTx(
    tx: Tx,
    row: Pick<RunFacts, "accountId" | "sourceArtifactId" | "visibleTeamId">,
    options?: Readonly<{ teamGrantVerified?: boolean }>,
): Promise<string[]> {
    if (!row.sourceArtifactId || !row.visibleTeamId) return [row.accountId];
    if (!options?.teamGrantVerified
        && (await readGrantedTeamIdsInTx(tx, row.sourceArtifactId, [row.visibleTeamId])).length === 0) {
        return [row.accountId];
    }
    const candidates = await resolveArtifactAudienceInTx(tx, row.sourceArtifactId);
    const memberships = await resolveTeamMembershipContextsInTx(tx, { where: { teamId: row.visibleTeamId } });
    const liveAccountIds = new Set(memberships.filter(membership => membership.effective).map(membership => membership.accountId));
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
    options?: Readonly<{ verifiedTeamGrants?: ReadonlySet<string> }>,
): Promise<string[][]> {
    if (inputs.length === 0) return [];
    const results: string[][] = inputs.map((input) => [input.accountId]);
    const eligibleIndexes: number[] = [];
    const grantedPairs = new Set<string>();
    const unverifiedArtifactIds = new Set<string>();
    const unverifiedTeamIds = new Set<string>();
    for (let i = 0; i < inputs.length; i += 1) {
        const input = inputs[i]!;
        if (!input.sourceArtifactId || !input.visibleTeamId) continue;
        eligibleIndexes.push(i);
        const pairKey = `${input.sourceArtifactId}\0${input.visibleTeamId}`;
        if (options?.verifiedTeamGrants?.has(pairKey)) {
            grantedPairs.add(pairKey);
        } else {
            unverifiedArtifactIds.add(input.sourceArtifactId);
            unverifiedTeamIds.add(input.visibleTeamId);
        }
    }
    if (eligibleIndexes.length === 0) return results;

    if (unverifiedArtifactIds.size > 0 && unverifiedTeamIds.size > 0) {
        const teamIds = [...unverifiedTeamIds];
        const artifactIds = [...unverifiedArtifactIds];
        for (const teamChunk of portableQueryChunks({ values: teamIds, bindingsPerValue: 2, fixedBindings: 2 })) {
            for (const artifactChunk of portableQueryChunks({ values: artifactIds, bindingsPerValue: 1, fixedBindings: 2 + teamChunk.length })) {
                const grants = await tx.artifactGrant.findMany({
                    where: {
                        principalKind: "team",
                        artifactId: { in: [...artifactChunk] },
                        teamId: { in: [...teamChunk] },
                    },
                    select: { artifactId: true, teamId: true },
                });
                for (const grant of grants) {
                    if (grant.teamId) grantedPairs.add(`${grant.artifactId}\0${grant.teamId}`);
                }
            }
        }
    }
    if (grantedPairs.size === 0) return results;

    const grantedArtifactIds = new Set<string>();
    const grantedTeamIds = new Set<string>();
    const grantedIndexes: number[] = [];
    for (const index of eligibleIndexes) {
        const input = inputs[index]!;
        if (!grantedPairs.has(`${input.sourceArtifactId}\0${input.visibleTeamId}`)) continue;
        grantedIndexes.push(index);
        grantedArtifactIds.add(input.sourceArtifactId!);
        grantedTeamIds.add(input.visibleTeamId!);
    }
    if (grantedIndexes.length === 0) return results;

    const audiencesByArtifact = await resolveArtifactAudiencesInTx(tx, [...grantedArtifactIds]);
    const liveAccountIdsByTeam = new Map<string, Set<string>>();
    for (const teamChunk of portableQueryChunks({ values: [...grantedTeamIds], bindingsPerValue: 1, fixedBindings: 1 })) {
        const memberships = await resolveTeamMembershipContextsInTx(tx, {
            where: { teamId: { in: [...teamChunk] } },
        });
        for (const membership of memberships) {
            if (!membership.effective) continue;
            let live = liveAccountIdsByTeam.get(membership.teamId);
            if (!live) {
                live = new Set<string>();
                liveAccountIdsByTeam.set(membership.teamId, live);
            }
            live.add(membership.accountId);
        }
    }

    for (const index of grantedIndexes) {
        const input = inputs[index]!;
        const candidates = audiencesByArtifact.get(input.sourceArtifactId!) ?? [];
        const liveAccountIds = liveAccountIdsByTeam.get(input.visibleTeamId!);
        if (!liveAccountIds || candidates.length === 0) {
            results[index] = [input.accountId];
            continue;
        }
        results[index] = [
            input.accountId,
            ...candidates.filter((accountId) => accountId !== input.accountId && liveAccountIds.has(accountId)),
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

/** Both key-census and control/revision reads enforce the same owner Account currentness contract. */
function projectOwnerAccountCurrentness(account: RunKeyOwnerAccount | null | undefined) {
    if (!account) throw new WorkflowRunAccessError("content_unavailable");
    const currentness = deriveAccountEncryptionCurrentnessFromRow(account);
    if (currentness.status !== "ready") throw new WorkflowRunAccessError("content_unavailable");
    const ownerAccountCurrentness = projectAutomationAccountCurrentnessWitnessV1({ mode: currentness.currentness.encryptionMode,
        version: account.seq, contentKeyFingerprint: deriveAccountEncryptionMigrationKeyFingerprints(account).contentKeyFingerprint });
    if (!ownerAccountCurrentness) throw new WorkflowRunAccessError("content_unavailable");
    return ownerAccountCurrentness;
}

/** Single and collection reads share the exact currentness, recipient and envelope decision. */
function projectKeys(input: Readonly<{ actorAccountId: string; runId: string }>, access: WorkflowRunAccess,
    account: RunKeyOwnerAccount | null | undefined, accounts: readonly RecipientReadinessRow[],
    envelopes: readonly RunKeyEnvelope[], currentRecipients?: ReadonlyMap<string, CurrentAccountResourceRecipient>): WorkflowRunRecipientCensusResponseV1 {
    const ownerAccountCurrentness = projectOwnerAccountCurrentness(account);
    const byAccount = new Map<string, RunKeyEnvelope>();
    for (const envelope of envelopes) byAccount.set(envelope.recipientAccountId, envelope);
    const plain = ownerAccountCurrentness.mode === "plain";
    let ownerKey: string | null = null;
    let ownerKeyComputed = false;
    let callerDataEncryptionKey: string | null = null;
    const recipients = accounts.map(recipientAccount => {
        const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(recipientAccount);
        const signed = currentRecipients?.get(recipientAccount.id);
        const predecessorFingerprint = readiness.status === "available" ? readiness.binding.contentPublicKeyFingerprint : null;
        const fingerprint = pqcWriterActivationEnabled ? signed?.recipient.bindingFingerprint ?? predecessorFingerprint : predecessorFingerprint;
        const envelope = byAccount.get(recipientAccount.id);
        let encryptedDataKey: string | null = null;
        if (!plain && envelope) {
            const tag = readEncryptedDataKeyEnvelopeV1Tag(envelope.encryptedDataKey);
            const readerFingerprint = tag === ENCRYPTED_DATA_KEY_OTHER_TAG ? signed?.recipient.bindingFingerprint : predecessorFingerprint;
            const fingerprintMatches = readerFingerprint === envelope.recipientContentPublicKeyFingerprint;
            if (recipientAccount.id === access.ownerAccountId) {
                ownerKeyComputed = true;
                if (tag !== null) {
                    const encoded = privacyKit.encodeBase64(new Uint8Array(envelope.encryptedDataKey));
                    ownerKey = encoded;
                    // The owner protects old wraps with its recovery material and new wraps with the admitted X-Wing key.
                    if (fingerprintMatches || tag === ENCRYPTED_DATA_KEY_OTHER_TAG) encryptedDataKey = encoded;
                }
            } else if (fingerprintMatches && tag !== null) {
                encryptedDataKey = privacyKit.encodeBase64(new Uint8Array(envelope.encryptedDataKey));
            }
        }
        if (recipientAccount.id === input.actorAccountId) {
            callerDataEncryptionKey = encryptedDataKey;
        }
        return { recipientAccountId: recipientAccount.id, contentKey: projectRecipientContentKey(recipientAccount, readiness), contentPublicKeyFingerprint: fingerprint,
            ...(pqcWriterActivationEnabled && signed ? { signedXWingRecipient: signed.signedXWingRecipient, recipientEd25519Pk: signed.recipientEd25519Pk } : {}),
            encryptedDataKey,
            recipientContentPublicKeyFingerprint: plain ? null : envelope?.recipientContentPublicKeyFingerprint ?? null };
    });
    if (!ownerKeyComputed && !plain) {
        const ownerEnvelope = byAccount.get(access.ownerAccountId);
        if (ownerEnvelope && parseEncryptedDataKeyEnvelopeV1(ownerEnvelope.encryptedDataKey) !== null) {
            ownerKey = privacyKit.encodeBase64(new Uint8Array(ownerEnvelope.encryptedDataKey));
        }
    }
    return { runId: input.runId, ownerAccountId: access.ownerAccountId, access: access.level, encryptionMode: ownerAccountCurrentness.mode,
        visibleTeamId: access.visibleTeamId, ownerAccountCurrentness, dataEncryptionKey: ownerKey,
        callerDataEncryptionKey,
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
    input: Readonly<{ actorAccountId: string; runId: string }>,
    row: Pick<RunFacts, "accountId" | "sourceArtifactId" | "visibleTeamId">,
    access: WorkflowRunAccess,
    prefetchedOwnerAccount?: (RecipientReadinessRow & Readonly<{ seq: number }>) | null,
): Promise<WorkflowRunRecipientCensusResponseV1> {
    // A read projects a witness; only mutations acquire the Account writer fence.
    // Non-owner callers already verified the frozen Team's ArtifactGrant in `accessFromFactsInTx`.
    const audience = await audienceFromFactsInTx(tx, row, { teamGrantVerified: access.level !== "owner" });
    const ownerOnlyPrefetched = prefetchedOwnerAccount
        && prefetchedOwnerAccount.id === access.ownerAccountId
        && audience.length === 1
        && audience[0] === access.ownerAccountId;
    const accounts = ownerOnlyPrefetched
        ? [prefetchedOwnerAccount]
        : await readRecipientReadinessAccountsInTx(tx, audience);
    const ownerAccount = accounts.find(account => account.id === access.ownerAccountId);
    const ownerAccountCurrentness = projectOwnerAccountCurrentness(ownerAccount);
    const envelopes = ownerAccountCurrentness.mode === "plain"
        ? []
        : await tx.workflowRunDataKeyEnvelope.findMany({
            where: { runId: input.runId },
            select: { recipientAccountId: true, recipientContentPublicKeyFingerprint: true, encryptedDataKey: true },
        });
    const currentRecipientIds = pqcWriterActivationEnabled ? audience : envelopes
        .filter(envelope => envelope.recipientAccountId === input.actorAccountId
            && readEncryptedDataKeyEnvelopeV1Tag(envelope.encryptedDataKey) === ENCRYPTED_DATA_KEY_OTHER_TAG)
        .map(envelope => envelope.recipientAccountId);
    const currentRecipients = currentRecipientIds.length ? await readCurrentAccountResourceRecipientsInTx(tx, currentRecipientIds) : undefined;
    return projectKeys(input, access, ownerAccount, accounts, envelopes, currentRecipients);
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
    actorAccountId: string; runIds: readonly string[];
}>): Promise<Map<string, WorkflowRunRecipientCensusResponseV1>> {
    const runIds = [...new Set(input.runIds)];
    if (runIds.length === 0) return new Map();
    const rows: Array<RunAudienceFacts & { id: string }> = [];
    for (const chunk of portableQueryChunks({ values: runIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        rows.push(...await tx.automationRun.findMany({ where: { id: { in: [...chunk] } }, select: { id: true, ...runAccessFactsSelect } }));
    }
    if (rows.length !== runIds.length) throw new WorkflowRunAccessError("run_not_found");
    return createWorkflowRunKeyProjectionReader(input.actorAccountId)(tx, rows);
}

/** Use the Run facts captured in this page's snapshot; retain admitted authority and Account identity across pages. */
export function createWorkflowRunKeyProjectionReader(actorAccountId: string, recipients: "audience" | "caller" = "audience"):
    (tx: Tx, rows: readonly (RunAudienceFacts & { id: string })[]) => Promise<Map<string, WorkflowRunRecipientCensusResponseV1>> {
    const authorityByFacts = new Map<string, Promise<{ access: WorkflowRunAccess; audience: Set<string> }>>();
    const accountsById = new Map<string, RecipientReadinessRow & { seq: number }>();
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

                const verifiedTeamGrants = new Set<string>();
                if (foreignEntries.length > 0) {
                    const liveTeamIds = new Set<string>();
                    for (const teamChunk of portableQueryChunks({ values: [...foreignTeamIds], bindingsPerValue: 1, fixedBindings: 2 })) {
                        const memberships = await resolveTeamMembershipContextsInTx(tx, {
                            where: { accountId: actorAccountId, teamId: { in: [...teamChunk] } },
                        });
                        for (const membership of memberships) {
                            if (membership.effective) liveTeamIds.add(membership.teamId);
                        }
                    }
                    const memberEntries = foreignEntries.filter(entry => liveTeamIds.has(entry.teamId));
                    if (memberEntries.length > 0) {
                        const memberArtifactIds = [...new Set(memberEntries.map(entry => entry.sourceArtifactId))];
                        const memberTeamIds = [...new Set(memberEntries.map(entry => entry.teamId))];
                        for (const teamChunk of portableQueryChunks({ values: memberTeamIds, bindingsPerValue: 2, fixedBindings: 2 })) {
                            for (const artifactChunk of portableQueryChunks({ values: memberArtifactIds, bindingsPerValue: 1, fixedBindings: 2 + teamChunk.length })) {
                                const grants = await tx.artifactGrant.findMany({
                                    where: { principalKind: "team", artifactId: { in: [...artifactChunk] }, teamId: { in: [...teamChunk] } },
                                    select: { artifactId: true, teamId: true },
                                });
                                for (const grant of grants) {
                                    if (grant.teamId) verifiedTeamGrants.add(`${grant.artifactId}\0${grant.teamId}`);
                                }
                            }
                        }
                        const grantedEntries = memberEntries.filter(entry => verifiedTeamGrants.has(`${entry.sourceArtifactId}\0${entry.teamId}`));
                        if (grantedEntries.length > 0) {
                            const grantByArtifact = await resolveArtifactAccessBatchInTx(tx, {
                                actorAccountId,
                                artifactIds: [...new Set(grantedEntries.map(entry => entry.sourceArtifactId))],
                            });
                            for (const entry of grantedEntries) {
                                const access = workflowRunAccessFromGrant(
                                    { ownerAccountId: entry.row.accountId, visibleTeamId: entry.row.visibleTeamId },
                                    grantByArtifact.get(entry.sourceArtifactId),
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
                    ? [await audienceFromFactsInTx(tx, admittedEntries[0]!.row, { teamGrantVerified: admittedEntries[0]!.access.level !== "owner" })]
                    : await resolveWorkflowRunAdmissionRecipientAccountIdsBatchInTx(
                        tx,
                        admittedEntries.map(entry => entry.row),
                        verifiedTeamGrants.size > 0 ? { verifiedTeamGrants } : undefined,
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
        const accounts = await readRecipientReadinessAccountsInTx(tx, unreadRecipientIds);
        for (const account of accounts) accountsById.set(account.id, account);
        // Plain-mode Runs never store WorkflowRunDataKeyEnvelope rows; skip the query when all owners are plain.
        const envelopeRunIds = admitted
            .filter(({ access }) => {
                const owner = accountsById.get(access.ownerAccountId);
                if (!owner) return false;
                const currentness = deriveAccountEncryptionCurrentnessFromRow(owner);
                return currentness.status === "ready" && currentness.currentness.encryptionMode !== "plain";
            })
            .map(({ row }) => row.id);
        const envelopes: Array<RunKeyEnvelope & { runId: string }> = [];
        for (const chunk of portableQueryChunks({ values: envelopeRunIds, bindingsPerValue: 1, fixedBindings: 4 })) {
            envelopes.push(...await tx.workflowRunDataKeyEnvelope.findMany({
                where: { runId: { in: [...chunk] } },
                select: { runId: true, recipientAccountId: true, recipientContentPublicKeyFingerprint: true, encryptedDataKey: true },
            }));
        }
        const envelopesByRunId = new Map<string, typeof envelopes>();
        for (const envelope of envelopes) {
            const values = envelopesByRunId.get(envelope.runId) ?? [];
            values.push(envelope);
            envelopesByRunId.set(envelope.runId, values);
        }
        const currentRecipientIds = pqcWriterActivationEnabled ? recipientIds : envelopes
            .filter(envelope => envelope.recipientAccountId === actorAccountId
                && readEncryptedDataKeyEnvelopeV1Tag(envelope.encryptedDataKey) === ENCRYPTED_DATA_KEY_OTHER_TAG)
            .map(envelope => envelope.recipientAccountId);
        const currentRecipients = currentRecipientIds.length
            ? await readCurrentAccountResourceRecipientsInTx(tx, currentRecipientIds) : undefined;
        return new Map(admitted.map(({ row, access, audience }) => [row.id, projectKeys(
            { actorAccountId, runId: row.id }, access, accountsById.get(access.ownerAccountId),
            [...audience].flatMap(id => {
                const account = accountsById.get(id);
                return account ? [account] : [];
            }), envelopesByRunId.get(row.id) ?? [], currentRecipients,
        )]));
    };
}

const runControlAccessAccountSelect = { ...RECIPIENT_READINESS_SELECT, seq: true } as const;

async function readAdmittedWorkflowRunInTx<S extends Prisma.AutomationRunSelect>(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; runId: string; requireAcceptedSnapshot?: true }>,
    select: S,
) {
    const run = await tx.automationRun.findUnique({
        where: { id: input.runId, workflowCustodyState: { not: null },
            ...(input.requireAcceptedSnapshot ? { workflowAcceptedSnapshotEnvelope: { not: null } } : {}) },
        select: { ...runAccessFactsSelect, ...select },
    });
    if (!run || run.workflowCustodyState === null) throw new WorkflowRunAccessError("run_not_found");
    const access = await accessFromFactsInTx(tx, run, input.actorAccountId);
    if (!access) throw new WorkflowRunAccessError("run_not_found");
    return { run, access };
}

/** The exact read admits the same retained parent row that its caller projects. */
export async function readWorkflowRunWithKeyProjectionInTx<S extends Prisma.AutomationRunSelect>(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; runId: string; requireAcceptedSnapshot?: true }>,
    select: S,
) {
    const { run, access } = await readAdmittedWorkflowRunInTx(tx, input, {
        ...select,
        account: { select: runControlAccessAccountSelect },
    });
    return { run, keyCensus: await projectKeysInTx(tx, input, run, access, run.account) };
}

/** Control/revision reads verify the same live Run access and fail-closed owner currentness without a recipient key census. */
export async function readWorkflowRunControlAccessInTx<S extends Prisma.AutomationRunSelect>(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; runId: string; requireAcceptedSnapshot?: true }>,
    select: S,
) {
    const { run, access } = await readAdmittedWorkflowRunInTx(tx, input, {
        ...select,
        account: { select: runControlAccessAccountSelect },
    });
    const ownerAccountCurrentness = projectOwnerAccountCurrentness(run.account);
    return {
        run,
        access,
        ownerAccountId: access.ownerAccountId,
        encryptionMode: ownerAccountCurrentness.mode,
    };
}

/** Authorized reads retain missing/stale keys as a truthful locked projection. */
export async function readWorkflowRunKeyProjectionInTx(tx: Tx, input: Readonly<{ actorAccountId: string; runId: string }>): Promise<WorkflowRunRecipientCensusResponseV1> {
    return (await readWorkflowRunWithKeyProjectionInTx(tx, input, {})).keyCensus;
}

type WorkflowRunExecutionAdmission = NonNullable<WorkflowRunRecipientCensusInputV1["executionAdmission"]>;

async function admitWorkflowExecutionDestinationInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; sourceArtifactId: string | null; visibleTeamId?: string | null;
    authentication?: TeamOperationAuthenticationContext;
    executionAdmission: WorkflowRunExecutionAdmission;
}>, sourceAccess?: WorkflowRunAccess): Promise<string | null> {
    const visibleTeamId = input.executionAdmission.kind === "replay" ? sourceAccess?.visibleTeamId ?? null : null;
    if (input.visibleTeamId !== undefined && input.visibleTeamId !== visibleTeamId) throw new WorkflowRunAccessError("run_access_denied");
    // Foreign Run readers already passed this exact Team and grant check at source admission.
    // Owning a Run is independently sufficient to read it, so its owner still needs live Team access to replay into the Team.
    if (visibleTeamId && sourceAccess?.level === "owner" && (!input.sourceArtifactId
        || !await isLiveTeamMemberInTx(tx, visibleTeamId, input.actorAccountId)
        || (await readGrantedTeamIdsInTx(tx, input.sourceArtifactId, [visibleTeamId])).length === 0)) {
        throw new WorkflowRunAccessError("run_access_denied");
    }
    if (visibleTeamId && !(await readQualifiedWorkflowAdmissionTeamsInTx(tx, {
        actorAccountId: input.actorAccountId, teamIds: [visibleTeamId], authentication: input.authentication,
    })).includes(visibleTeamId)) throw new WorkflowRunAccessError("run_access_denied");
    if (input.sourceArtifactId === null) {
        if (input.executionAdmission.kind === "test_step" && !input.executionAdmission.seed) return null;
        throw new WorkflowRunAccessError("invalid_input");
    }
    const access = sourceAccess && sourceAccess.level !== "owner" ? sourceAccess
        : await resolveArtifactAccessInTx(tx, { actorAccountId: input.actorAccountId, artifactId: input.sourceArtifactId });
    if (!access) throw new WorkflowRunAccessError("run_not_found");
    const revision = input.executionAdmission.kind === "replay" ? input.executionAdmission.targetRevision : undefined;
    if (revision) {
        const current = await tx.artifact.findFirst({ where: { id: input.sourceArtifactId,
            headerVersion: revision.headerVersion, bodyVersion: revision.bodyVersion }, select: { id: true } });
        if (!current) throw new WorkflowRunAccessError("currentness_conflict");
    } else if (access.level === "view") {
        throw new WorkflowRunAccessError("run_access_denied");
    }
    return visibleTeamId;
}

async function readWorkflowExecutionSourceInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; runId: string; sourceArtifactId: string | null; seededFromRunId: string;
}>) {
    if (input.seededFromRunId === input.runId) throw new WorkflowRunAccessError("invalid_input");
    const source = await readAdmittedWorkflowRunInTx(tx, {
        runId: input.seededFromRunId, actorAccountId: input.actorAccountId, requireAcceptedSnapshot: true,
    }, {});
    if (source.run.sourceArtifactId !== input.sourceArtifactId) throw new WorkflowRunAccessError("invalid_input");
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
    executionAdmission: WorkflowRunExecutionAdmission;
}>): Promise<string | null> {
    const { executionAdmission } = input;
    const source = executionAdmission.kind === "replay" ? executionAdmission : executionAdmission.seed;
    let sourceAccess: WorkflowRunAccess | undefined;
    let sourceKeyCensus: WorkflowRunRecipientCensusResponseV1 | undefined;
    if (source) {
        const { run, access } = await readWorkflowExecutionSourceInTx(tx, { ...input, seededFromRunId: source.seededFromRunId });
        sourceAccess = access;
        const keyCensus = await projectKeysInTx(tx, { actorAccountId: input.actorAccountId, runId: source.seededFromRunId }, run, access);
        sourceKeyCensus = keyCensus;
        if (keyCensus.encryptionMode === "e2ee") {
            if (!keyCensus.callerDataEncryptionKey) throw new WorkflowRunAccessError("waiting_for_keys");
            if (input.encryptionMode !== "e2ee") throw new WorkflowRunAccessError("run_access_denied");
        }
        const attempt = await tx.workflowRunInvocation.findFirst({
            where: { id: source.sourceAttemptId, runId: source.seededFromRunId, sequence: { gt: 0n } }, select: { id: true },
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
}): Promise<WorkflowRunRecipientCensusResponseV1> {
    const row = await tx.automationRun.findUnique({ where: { id: input.runId },
        select: { ...runFactsSelect, ...workflowRunConsentSourceSelect } });
    if (row && row.workflowAcceptedSnapshotEnvelope !== null) return readWorkflowRunKeyProjectionInTx(tx, input);
    if (row && row.accountId !== input.actorAccountId) throw new WorkflowRunAccessError("run_not_found");
    const sourceArtifactId = input.sourceArtifactId ?? null;
    const replaySource = !row && input.executionAdmission?.kind === "replay"
        ? await readWorkflowExecutionSourceInTx(tx, { ...input, sourceArtifactId, seededFromRunId: input.executionAdmission.seededFromRunId })
        : undefined;
    const sourceKeyCensus = replaySource && input.executionAdmission?.kind === "replay"
        ? await projectKeysInTx(tx, { actorAccountId: input.actorAccountId, runId: input.executionAdmission.seededFromRunId }, replaySource.run, replaySource.access)
        : undefined;
    if (sourceKeyCensus?.encryptionMode === "e2ee" && !sourceKeyCensus.callerDataEncryptionKey) {
        throw new WorkflowRunAccessError("waiting_for_keys");
    }
    const visibleTeamId = !row && input.executionAdmission
        ? await admitWorkflowExecutionDestinationInTx(tx, { ...input, sourceArtifactId, executionAdmission: input.executionAdmission }, replaySource?.access)
        : await resolveWorkflowRunAdmissionVisibilityInTx(tx, { actorAccountId: input.actorAccountId, sourceArtifactId,
            visibleTeamId: input.visibleTeamId, authentication: input.authentication,
            consentFor: row ? readWorkflowRunConsentFor(row) : null });
    const account = await tx.account.findUnique({ where: { id: input.actorAccountId }, select: { id: true } });
    if (!account) throw new WorkflowRunAccessError("run_not_found");
    const facts = { accountId: input.actorAccountId, sourceArtifactId, visibleTeamId };
    const census = await projectKeysInTx(tx, input, facts, { ownerAccountId: input.actorAccountId, level: "owner", visibleTeamId });
    if (sourceKeyCensus) {
        assertReplayDestinationSubsetOfSourceRecipients(
            sourceKeyCensus,
            census.recipients.map(recipient => recipient.recipientAccountId),
        );
    }
    if (!pqcWriterActivationEnabled || census.encryptionMode !== "e2ee") return census;
    const recipient = await readAccountSealRecipientInTx(tx, input.actorAccountId);
    if (recipient.kind === "legacy") return census;
    return { ...census, ownerWriteRecipient: recipient.kind === "other"
        ? { kind: "other", publicKey: privacyKit.encodeBase64(recipient.recipient.publicKey), bindingFingerprint: recipient.recipient.bindingFingerprint }
        : { kind: "unavailable" } };
}

function validateEnvelopeInputs(envelopes: readonly WorkflowRunRecipientKeyEnvelopeV1[]): void {
    if (new Set(envelopes.map(envelope => envelope.recipientAccountId)).size !== envelopes.length) throw new WorkflowRunAccessError("invalid_input");
    for (const envelope of envelopes) {
        const tag = readEncryptedDataKeyEnvelopeV1Tag(privacyKit.decodeBase64(envelope.encryptedDataKey));
        if (tag === ENCRYPTED_DATA_KEY_LEGACY_TAG || (pqcWriterActivationEnabled && tag === ENCRYPTED_DATA_KEY_OTHER_TAG)) continue;
        throw new WorkflowRunAccessError("invalid_input");
    }
}
async function applyPreparedEnvelopesInTx(tx: Tx, input: Readonly<{
    row: RunFacts; runId: string; recipientKeyEnvelopes: readonly WorkflowRunRecipientKeyEnvelopeV1[]; ownerContentPublicKeyFingerprint?: string;
    targetAccountRecipient?: VerifiedOtherResourceRecipientV1;
}>): Promise<WorkflowRunRecipientKeyEnvelopeCommitResponseV1> {
    const audience = new Set(await audienceFromFactsInTx(tx, input.row));
    const ownerId = input.row.accountId;
    const targetAccountRecipient = input.targetAccountRecipient;
    if (targetAccountRecipient && targetAccountRecipient.recipientAccountId !== ownerId) {
        throw new WorkflowRunAccessError("invalid_input");
    }
    const ownerTargetFingerprint = targetAccountRecipient?.bindingFingerprint ?? input.ownerContentPublicKeyFingerprint;
    const recipientIds = input.recipientKeyEnvelopes.map(envelope => envelope.recipientAccountId)
        .filter(id => audience.has(id) && !(ownerTargetFingerprint !== undefined && id === ownerId));
    const accounts = await readExplicitResourceRecipientAccountsInTx(
        tx, recipientIds, pqcWriterActivationEnabled ? {} : classicalRecipientEnvelopeWriteFilter(),
    );
    const recipientsById = new Map(accounts.map(account => [account.id, account]));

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
                envelopes: [normalized],
            })
            : readResourceRecipientEnvelopeRejectionV1({ envelopes: [normalized], recipientsById });
        if (!audience.has(normalized.accountId) || rejection) {
            skippedRecipientAccountIds.push(normalized.accountId);
            continue;
        }
        accepted.push({ runId: input.runId, recipientAccountId: envelope.recipientAccountId,
            encryptedDataKey: new Uint8Array(bytes),
            recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint });
    }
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
    validateEnvelopeInputs(input.recipientKeyEnvelopes);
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
export async function commitWorkflowRunRecipientKeyEnvelopesInTx(tx: Tx, input: WorkflowRunRecipientKeyEnvelopeCommitInputV1 & { actorAccountId: string }): Promise<WorkflowRunRecipientKeyEnvelopeCommitResponseV1> {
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
    // Preparation cannot replace the owner token; Account transitions own key replacement.
    const envelopes = input.recipientKeyEnvelopes.filter(envelope => envelope.recipientAccountId !== row.accountId);
    const result = await applyPreparedEnvelopesInTx(tx, { row, runId: input.runId, recipientKeyEnvelopes: envelopes });
    await markAccountsChanged(tx, { accountIds: result.appliedRecipientAccountIds, kind: "account", entityId: `workflow-run:${input.runId}` });
    return { ...result, skippedRecipientAccountIds: [...result.skippedRecipientAccountIds,
        ...input.recipientKeyEnvelopes.filter(envelope => envelope.recipientAccountId === row.accountId).map(envelope => envelope.recipientAccountId)] };
}

/** The existing Account transition atomically replaces keys beside re-sealed Run content. */
export async function replaceWorkflowRunKeyEnvelopesInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; runId: string; encryptionMode: "plain" | "e2ee";
    expectedDataEncryptionKey?: string | null; recipientKeyEnvelopes: readonly WorkflowRunRecipientKeyEnvelopeV1[];
    ownerContentPublicKeyFingerprint?: string;
    targetAccountRecipient?: VerifiedOtherResourceRecipientV1;
}>): Promise<void> {
    validateEnvelopeInputs(input.recipientKeyEnvelopes);
    const row = await readRunFactsInTx(tx, input.runId);
    if (!row || row.accountId !== input.actorAccountId) throw new WorkflowRunAccessError("currentness_conflict");
    const owner = await tx.workflowRunDataKeyEnvelope.findUnique({ where: { runId_recipientAccountId: { runId: input.runId, recipientAccountId: row.accountId } } });
    const sourceMode = resolveEffectiveAccountEncryptionModeFromAccountRow(row.account);
    if (sourceMode.status !== "ready" || sourceMode.mode === "e2ee" && !owner) throw new WorkflowRunAccessError("content_unavailable");
    if (owner ? input.expectedDataEncryptionKey == null || !isDeepStrictEqual(new Uint8Array(owner.encryptedDataKey), privacyKit.decodeBase64(input.expectedDataEncryptionKey)) : input.expectedDataEncryptionKey != null) {
        throw new WorkflowRunAccessError("currentness_conflict");
    }
    if (input.encryptionMode === "plain" && input.recipientKeyEnvelopes.length > 0) throw new WorkflowRunAccessError("data_key_not_required");
    if (input.encryptionMode === "e2ee" && !input.recipientKeyEnvelopes.some(envelope => envelope.recipientAccountId === row.accountId)) throw new WorkflowRunAccessError("content_unavailable");
    await tx.workflowRunDataKeyEnvelope.deleteMany({ where: { runId: input.runId } });
    if (input.encryptionMode === "e2ee") {
        const applied = await applyPreparedEnvelopesInTx(tx, { row, runId: input.runId,
            recipientKeyEnvelopes: input.recipientKeyEnvelopes, ownerContentPublicKeyFingerprint: input.ownerContentPublicKeyFingerprint,
            targetAccountRecipient: input.targetAccountRecipient });
        if (!applied.appliedRecipientAccountIds.includes(row.accountId)) throw new WorkflowRunAccessError("content_unavailable");
    }
}
