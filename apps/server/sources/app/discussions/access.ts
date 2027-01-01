import { projectResourceGrantRows } from '@/app/teams/resourceGrantAccess';
import * as privacyKit from "privacy-kit";
import type { Prisma } from "@prisma/client";
import { findOtherComputerSignInInTx } from '@/app/auth/accountSignIns';
import { hasFullGuestSignInAccessInTx } from '@/app/session/secretGrants/requesterSignInGrant';
import type { DiscussionReturnedEditionV1 } from '@happier-dev/protocol/discussions/equality';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { DiscussionAnchorV1Schema, type DiscussionReplyTargetV1 } from '@happier-dev/protocol/discussions/replyTargets';
import { acquireArtifactPublicationLocksInTx, readArtifactCallerKeysInTx, resolveArtifactAccessBatchInTx, resolveArtifactAudiencesInTx, resolveArtifactPublicationAdmissionIntent } from '@/app/artifacts/artifactAccessService';
import { resolveDiscussionDocTargetInTx } from './docPassages';
import type { ResourceContextStorageAdapter } from '@/app/session/access/sessionContextInjection';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/storage/artifactStoredContent";
import { isActiveHomeAccountStatus } from "@happier-dev/protocol/home/governance";
import { resolveEffectiveAccountEncryptionModeFromAccountRow, type EffectiveAccountEncryptionMode } from "@/app/encryption/accountEncryptionMode";
import { deriveAccountRecipientEnvelopeReadinessFromRow } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { verifyCurrentMaterializedRunnerPrincipalInTx } from "@/app/ephemeralRunner/materializedRunnerPrincipalCurrentness";
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { RECIPIENT_READINESS_SELECT } from "@/app/session/encryption/sessionDataKeyRecipientProjection";
import { qualifySessionTeamAuthenticationsInTx, resolveQualifiedSessionTeamIdsByAccountInTx, type SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { projectCurrentResourceRecipientEnvelope, projectResourceRecipientEnvelope, resourceGrantRelationsSelect, resolveResourceGrantAccessFromFacts,
    resolveResourceGrantAudienceFromFacts, readResourceGrantPrincipalAudienceInTx, readResourceGrantPrincipalsAudienceInTx, type ResourceGrantAccess, type ResourceGrantAccessFacts,
    type ResourceGrantStorageAdapter } from "@/app/teams/resourceGrantAccess";
import type { Tx } from "@/storage/inTx";
import { inReadSnapshot, TransactionReplayRequiredError } from '@/storage/inTx';
import { getDbProviderFromEnv, prismaRuntime as sql } from '@/storage/prisma';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { discussionSqlName as name } from './readSql';
import { ENCRYPTED_DATA_KEY_ENVELOPE_SUITES, ENCRYPTED_DATA_KEY_OTHER_TAG, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { DISCUSSION_DEFAULT_PAGE_SIZE_V1 } from '@happier-dev/protocol/discussions/api';
import { beforeAccountChangePublication } from '@/app/changes/markAccountChanged';
import { fenceSessionAccountCursorAudienceInTx, readSessionAccountCursorAudienceInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { resourceGrantArmWheres, resourceGrantMembershipSqlPredicate } from '@/app/teams/resourceGrantAccess';
import { resourceTeamShareScopeV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { qualifyTeamOperationAuthenticationInTx, resolveTeamActorContextInTx, type TeamActorContext } from '@/app/teams/actorContext';
import { DiscussionWrappedKeyV1Schema, type DiscussionArtifactKeyContextV1, type DiscussionTaskKeyContextV1 } from '@happier-dev/protocol/discussions/models';
import { taskGrantStorageAdapter, resolveTaskAnchorsInTx, resolveTaskGrantAccessForAccountsInTx, type TaskAnchorAdmission } from '@/app/todos/taskGrantStorageAdapter';
import { acquireUserKvRowLockInTx } from '@/app/kv/kvMutate';
import { internalTaskAddressFromRefV1, isInternalTaskReferenceV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { TASK_DISCUSSION_ID_PREFIX, taskRowIdForDiscussion } from './taskDiscussionIdentity';
import { discussionFailure, type DiscussionFailure } from './serviceTypes';
import { DISCUSSION_SELECT, type DiscussionRow } from './discussionRow';

type DiscussionMutationAudienceInput = Readonly<{
    discussionId: string; actorAccountId?: string; additionalAccountIds?: readonly string[];
    additionalSessionIds?: readonly string[]; includeParticipantSessions?: boolean;
    additionalGrantPrincipal?: PrincipalRefV1;
    returnedEdition?: DiscussionReturnedEditionV1;
    includeDiscussionPublication?: boolean;
    append?: Readonly<{ replyTarget?: DiscussionReplyTargetV1 }>;
}>;

async function readDiscussionParticipantSessionIdsInTx(tx: Tx, input: DiscussionMutationAudienceInput) {
    if (!input.includeParticipantSessions) return [];
    const participants = await tx.discussionParticipant.findMany({ where: { discussionId: input.discussionId, removedAt: null },
        select: { sessionId: true } });
    const edges = await tx.sessionFollowEdge.findMany({ where: { sourceDiscussionId: input.discussionId },
        select: { destinationSessionId: true } });
    return [...participants.flatMap(participant => participant.sessionId ? [participant.sessionId] : []),
        ...edges.map(edge => edge.destinationSessionId)];
}

/** One census serves both pre-attempt preparation and in-transaction admission. */
async function readDiscussionMutationAudienceInTx(tx: Tx, input: DiscussionMutationAudienceInput) {
    const discussion = await tx.discussion.findUnique({ where: { id: input.discussionId }, select: { ownerAccountId: true,
        ...(input.append ? { anchorV1: true } : {}) } });
    const source = input.append ? await resolveDiscussionDocTargetInTx(tx, { discussionId: input.discussionId,
        replyTarget: input.append.replyTarget }) : null;
    const artifactIds = [...new Set([...(source?.ok && source.value ? [source.value.ref.artifactId] : []),
        ...(input.returnedEdition ? [input.returnedEdition.artifactId] : [])])].sort();
    const anchor = input.append ? DiscussionAnchorV1Schema.safeParse(discussion?.anchorV1) : null;
    const sessionIds = [...new Set([
        ...await readDiscussionParticipantSessionIdsInTx(tx, input),
        ...input.additionalSessionIds ?? [],
        // Only committed quoted-source admission consumes this Session, never
        // an optional link. A missing source still permits independent chat.
        ...(anchor?.success && anchor.data.kind === 'session' && anchor.data.messageId ? [anchor.data.sessionId] : []),
    ])];
    const publicationAudience = [
        ...(input.includeDiscussionPublication === false ? [] : await resolveDiscussionAudienceInTx(tx, input.discussionId)),
        ...(discussion && input.additionalGrantPrincipal ? await readResourceGrantPrincipalAudienceInTx(tx, {
            ownerAccountId: discussion.ownerAccountId, principal: input.additionalGrantPrincipal,
        }) : []),
    ];
    const additionalAccountIds = [
        ...(discussion ? [discussion.ownerAccountId] : []),
        ...(input.actorAccountId ? [input.actorAccountId] : []),
        ...input.additionalAccountIds ?? [],
        ...publicationAudience,
        ...(input.returnedEdition && input.actorAccountId ? await readResourceGrantPrincipalsAudienceInTx(tx, {
            ownerAccountId: input.actorAccountId, principals: input.returnedEdition.recipients,
        }) : []),
    ];
    if (artifactIds.length > 0) {
        const artifactAudiences = await resolveArtifactAudiencesInTx(tx, artifactIds);
        for (const artifactId of artifactIds) additionalAccountIds.push(...artifactAudiences.get(artifactId) ?? []);
    }
    const audience = await readSessionAccountCursorAudienceInTx(tx, sessionIds, additionalAccountIds);
    const returnTask = input.returnedEdition && discussion && taskRowIdForDiscussion(input.discussionId) !== null
        && anchor?.success && anchor.data.kind === 'task' ? internalTaskAddressFromRefV1(anchor.data.entry, discussion.ownerAccountId) : null;
    return { ownerAccountId: discussion?.ownerAccountId, sessionIds, additionalAccountIds, artifactIds, audience, returnTask };
}

async function fenceDiscussionMutationAudienceInTx(tx: Tx, input: DiscussionMutationAudienceInput,
    { ownerAccountId, sessionIds, additionalAccountIds, artifactIds, audience, returnTask }: Awaited<ReturnType<typeof readDiscussionMutationAudienceInTx>>) {
    // Quoted Artifact admission must be selected before Session/resource locks;
    // asking for stronger quota admission later would replay every attempt.
    await fenceSessionAccountCursorAudienceInTx(tx, audience, sessionIds, additionalAccountIds, {
        intent: artifactIds.length > 0 ? await resolveArtifactPublicationAdmissionIntent(tx) : 'content',
    });
    const admittedAccounts = new Set(audience.accountIds);
    const admittedSessions = new Set(sessionIds);
    const admittedProjectionSessions = new Set(audience.projectionSessionIds);
    const validateCapturedAudience = async () => {
        const current = await readDiscussionMutationAudienceInTx(tx, input);
        if (current.ownerAccountId !== ownerAccountId
            || current.sessionIds.some(sessionId => !admittedSessions.has(sessionId))
            || current.audience.projectionSessionIds.some(sessionId => !admittedProjectionSessions.has(sessionId))
            || current.artifactIds.some(artifactId => !artifactIds.includes(artifactId))
            || current.audience.accountIds.some(accountId => !admittedAccounts.has(accountId))) {
            throw new TransactionReplayRequiredError('transaction-account-audience-changed');
        }
    };
    // Quoted Artifacts extend locking before the Discussion parent. Without
    // that intermediate lock, the post-parent check protects the same cohort.
    if (artifactIds.length > 0) await validateCapturedAudience();
    for (const artifactId of artifactIds) {
        await acquireArtifactPublicationLocksInTx(tx, artifactId, audience.accountIds, { intent: 'content',
            ...(artifactId === input.returnedEdition?.artifactId && input.actorAccountId ? {
                publicationGrants: { ownerAccountId: input.actorAccountId, principals: input.returnedEdition.recipients },
            } : {}),
        });
    }
    // Task deletion locks the same rows in this order.
    if (returnTask) await acquireUserKvRowLockInTx(tx, { accountId: returnTask.ownerAccountId, key: `todo.${returnTask.taskId}` });
    const provider = await lockDiscussionRowInTx(tx, input.discussionId);
    // An invite can commit while this attempt waits for the parent. Replay
    // before domain admission can discover and lock a new Session after it.
    // SQLite already holds its single-writer lock across the census above.
    if (provider !== 'sqlite') {
        await validateCapturedAudience();
    }
    if (input.includeParticipantSessions && provider !== 'sqlite') {
        // Fanout consumes the actual Follow destinations. A newly observed
        // Session must replay the complete cohort, never acquire a parent lock
        // after this mutation has already taken its child locks.
        beforeAccountChangePublication(tx, audience.accountIds, async client => {
            if ((await readDiscussionParticipantSessionIdsInTx(client, input)).some(sessionId => !admittedSessions.has(sessionId))) {
                throw new TransactionReplayRequiredError('transaction-account-audience-changed');
            }
        });
    }
}

/** Grants, lifecycle, and append sequence decisions share the Discussion row. */
export async function lockDiscussionRowInTx(tx: Tx, discussionId: string): Promise<ReturnType<typeof resolveDbSqlDialect>> {
    const provider = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    // SQLite reserves its single writer before entering domain work.
    if (provider === 'postgres') {
        await tx.$queryRawUnsafe('SELECT "id" FROM "Discussion" WHERE "id" = $1 FOR NO KEY UPDATE', discussionId);
    } else if (provider === 'mysql') {
        await tx.$queryRawUnsafe('SELECT `id` FROM `Discussion` WHERE `id` = ? FOR UPDATE', discussionId);
    }
    return provider;
}

/** Stabilize lifecycle and key authority before a Discussion mutation takes resource locks. */
export async function acquireDiscussionMutationAccountsInTx(tx: Tx, input: DiscussionMutationAudienceInput): Promise<void> {
    await fenceDiscussionMutationAudienceInTx(tx, input, await readDiscussionMutationAudienceInTx(tx, input));
}

/** Refresh outside each mutation attempt, then admit Accounts before any domain reads. */
export async function prepareDiscussionMutationAccounts(input: DiscussionMutationAudienceInput): Promise<(tx: Tx) => Promise<void>> {
    // SQLite already owns its single writer; retain its existing in-transaction census.
    if (getDbProviderFromEnv(process.env, 'postgres') === 'sqlite') {
        return tx => acquireDiscussionMutationAccountsInTx(tx, input);
    }
    const audience = await inReadSnapshot(tx => readDiscussionMutationAudienceInTx(tx, input));
    return tx => fenceDiscussionMutationAudienceInTx(tx, input, audience);
}

export type DiscussionStorageMode = "plain" | "e2ee";

export function canDeliverDiscussionContent(storageMode: DiscussionStorageMode, sessionMode: string): boolean {
    return storageMode !== 'e2ee' || sessionMode === 'e2ee';
}

export interface DiscussionContext {
    discussionId: string;
    ownerAccountId: string;
    storageMode: DiscussionStorageMode;
    viewerAccountMode: EffectiveAccountEncryptionMode | null;
    access: ResourceGrantAccess;
    /** The source now requires a sealed comment. Earlier plaintext messages can still be read. */
    plainReplyBlockedByItemMode?: true;
    /** Only the commented item lets them read; they hold no place in the Discussion itself. */
    throughItem?: true;
    commentedArtifactId?: string | null;
    keyReadiness: boolean;
    dataEncryptionKey: string | null;
    taskKey?: DiscussionTaskKeyContextV1;
    /** Only for a reader of the commented item who has no key envelope of their own. */
    artifactKey?: DiscussionArtifactKeyContextV1;
    /** Complete explicit entitlement audience when the response also projects Account actors. */
    audienceAccountIds?: readonly string[];
    /** Complete explicit grants in the read snapshot, with direct grants ordered by Account ID. */
    explicitGrantFacts?: ResourceGrantAccessFacts;
    /** Inherited by a managed Discussion from the admitted Task grant roster. */
    taskAudienceGrantFacts?: ResourceGrantAccessFacts;
    /** Selected Discussion row when the caller requests it alongside access resolution. */
    discussionRow?: DiscussionRow;
}

function discussionAccessFactsSelect(input: Readonly<{ actorAccountId?: string; includeActorAudience?: boolean }> = {}) {
    const relations = resourceGrantRelationsSelect(input.includeActorAudience ? undefined : input.actorAccountId);
    const memberships = relations.grants.select.team.select.memberships;
    const membershipSelect = { ...memberships.select, id: true } as const;
    return {
        id: true, ownerAccountId: true, encryptionMode: true, anchorV1: true, anchorArtifactId: true,
        ownerAccount: { select: { ...RECIPIENT_READINESS_SELECT, status: true } },
        grants: {
            ...relations.grants,
            // Explicit summary rosters use the database's Account ID ordering.
            ...(input.includeActorAudience ? { orderBy: { accountId: 'asc' } as const } : {}),
            select: {
                ...relations.grants.select,
                team: { select: { ...relations.grants.select.team.select, id: true, authenticationPolicy: true,
                    memberships: { ...memberships, select: membershipSelect },
                } },
                teamGroup: { select: { ...relations.grants.select.teamGroup.select, id: true, team: { select: {
                    ...relations.grants.select.teamGroup.select.team.select, id: true, authenticationPolicy: true,
                } }, memberships: { ...relations.grants.select.teamGroup.select.memberships,
                    select: { teamGroupId: true, teamMembershipId: true, teamMembership: { select: membershipSelect } } },
                } },
            },
        },
    } as const;
}

async function readDiscussionAccessFactsBatchInTx(tx: Tx, discussionIds: readonly string[], actorAccountId?: string) {
    return tx.discussion.findMany({ where: { id: { in: [...discussionIds] } }, select: discussionAccessFactsSelect({ actorAccountId }) })
        .then(rows => rows.map(row => ({ ...row, ...projectResourceGrantRows(row.grants) })));
}
type DiscussionAccessFacts = Awaited<ReturnType<typeof readDiscussionAccessFactsBatchInTx>>[number];

/**
 * Whoever can open a document or design reads its comments, however late they joined and until they lose access.
 * The item alone decides who that is, so its comments never keep a copy of that list. A deleted item has no entry.
 */
async function readCommentedItemAudiencesInTx(tx: Tx, rows: readonly Pick<DiscussionAccessFacts, 'anchorArtifactId'>[]): Promise<ReadonlyMap<string, readonly string[]>> {
    const artifactIds = rows.flatMap(row => row.anchorArtifactId ?? []);
    return artifactIds.length ? resolveArtifactAudiencesInTx(tx, artifactIds) : new Map();
}

function commentedItemReaders(row: Pick<DiscussionAccessFacts, 'anchorArtifactId'>, audiences: ReadonlyMap<string, readonly string[]>) {
    return row.anchorArtifactId === null ? undefined : audiences.get(row.anchorArtifactId);
}

/** Resolves item access and identifies threads that stay with a live item after their author loses access. */
export async function resolveDiscussionCommentedItemAccessInTx(tx: Tx, params: Readonly<{
    accountId: string; authentication?: SessionAccessAuthentication; includeActorAudience?: boolean;
}>, rows: readonly Pick<DiscussionAccessFacts, 'id' | 'ownerAccountId' | 'anchorArtifactId'>[]) {
    const itemIds = rows.flatMap(row => row.anchorArtifactId ?? []);
    const itemSignInTeamIds = new Map<string, string>();
    const itemAccess = itemIds.length ? await resolveArtifactAccessBatchInTx(tx, { actorAccountId: params.accountId,
        authentication: params.authentication, artifactIds: itemIds, signInTeamIds: itemSignInTeamIds }) : undefined;
    const ownRowsWithoutItem = rows.filter(row => row.ownerAccountId === params.accountId
        && row.anchorArtifactId !== null && !itemAccess?.has(row.anchorArtifactId));
    const itemAudiences = params.includeActorAudience || ownRowsWithoutItem.length
        ? await readCommentedItemAudiencesInTx(tx, params.includeActorAudience ? rows : ownRowsWithoutItem) : undefined;
    // Whoever started a thread leaves it with the item; a deleted item leaves the thread to them.
    const lostItemRowIds = new Set(ownRowsWithoutItem.flatMap(row => itemAudiences?.has(row.anchorArtifactId!) ? [row.id] : []));
    return { itemAccess, itemSignInTeamIds, itemAudiences, lostItemRowIds };
}

function discussionGrantFacts(row: DiscussionAccessFacts, qualifiedTeamIds?: ReadonlySet<string>,
    itemReaders: readonly string[] = []): ResourceGrantAccessFacts {
    const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(row.ownerAccount);
    return {
        ownerAccountId: row.ownerAccountId,
        encryptionMode: mode.status === "ready" && (mode.mode === row.encryptionMode
            || (row.anchorArtifactId !== null && row.encryptionMode === "plain")) ? row.encryptionMode : null,
        accountGrants: [...row.accountGrants, ...itemReaders.map(accountId => ({ accountId, accessLevel: 'edit' as const,
            account: { status: 'active' as const } }))],
        teamGrants: qualifiedTeamIds ? row.teamGrants.filter(grant => qualifiedTeamIds.has(grant.team.id)) : row.teamGrants,
        groupGrants: qualifiedTeamIds ? row.groupGrants.filter(grant => qualifiedTeamIds.has(grant.teamGroup.team.id)) : row.groupGrants,
    };
}

/** Structural grants are shared policy; request credentials qualify collective arms separately. */
export const discussionGrantStorageAdapter: ResourceGrantStorageAdapter = {
    async readAccessFactsBatchInTx(tx, discussionIds, actorAccountId) {
        const facts = new Map<string, ResourceGrantAccessFacts>();
        for (const ids of portableQueryChunks({ values: [...new Set(discussionIds)], bindingsPerValue: 1,
            fixedBindings: actorAccountId === undefined ? 0 : 3 })) {
            const rows = await readDiscussionAccessFactsBatchInTx(tx, ids, actorAccountId);
            const itemAudiences = await readCommentedItemAudiencesInTx(tx, rows);
            const taskIds = rows.flatMap(row => taskRowIdForDiscussion(row.id) ?? []);
            const taskFacts = taskIds.length ? await taskGrantStorageAdapter.readAccessFactsBatchInTx(tx, taskIds, actorAccountId) : new Map<string, ResourceGrantAccessFacts>();
            for (const row of rows) {
                const taskId = taskRowIdForDiscussion(row.id);
                if (taskId === null) facts.set(row.id, discussionGrantFacts(row, undefined, commentedItemReaders(row, itemAudiences)));
                else {
                    const task = taskFacts.get(taskId);
                    if (task?.ownerAccountId === row.ownerAccountId && task.encryptionMode === row.encryptionMode) facts.set(row.id, task);
                }
            }
        }
        return facts;
    },
    async readAccessFactsInTx(tx, discussionId, actorAccountId) {
        return (await discussionGrantStorageAdapter.readAccessFactsBatchInTx(tx, [discussionId], actorAccountId)).get(discussionId) ?? null;
    },
};

/** Content disclosure additionally consumes the real credential/participant admission owner. */
export const discussionContextStorageAdapter: ResourceContextStorageAdapter = {
    ...discussionGrantStorageAdapter,
    async resolveConfigurerAccessInTx(tx, input) {
        const context = await resolveDiscussionContextInTx(tx, { discussionId: input.resourceId,
            accountId: input.actorAccountId, authentication: input.authentication });
        return context?.access ?? null;
    },
};

/** The validated initial roster is the new resource's audience before its atomic insert. */
export function newDiscussionContextStorageAdapter(input: Readonly<{
    resourceId: string; ownerAccountId: string; encryptionMode: DiscussionStorageMode;
    participantAccountIds: readonly string[];
}>): ResourceContextStorageAdapter {
    const facts: ResourceGrantAccessFacts = { ownerAccountId: input.ownerAccountId, encryptionMode: input.encryptionMode,
        accountGrants: input.participantAccountIds.map(accountId => ({ accountId, accessLevel: 'edit', account: { status: 'active' } })),
        teamGrants: [], groupGrants: [] };
    return {
        async readAccessFactsBatchInTx(_tx, resourceIds) {
            return new Map(resourceIds.includes(input.resourceId) ? [[input.resourceId, facts]] : []);
        },
        async readAccessFactsInTx(tx, resourceId, actorAccountId) {
            return (await this.readAccessFactsBatchInTx(tx, [resourceId], actorAccountId)).get(resourceId) ?? null;
        },
        async resolveConfigurerAccessInTx(_tx, request) {
            return request.resourceId === input.resourceId ? resolveResourceGrantAccessFromFacts(facts, request.actorAccountId) : null;
        },
    };
}

function teamsFromFacts(rows: readonly DiscussionAccessFacts[]) {
    return [...new Map(rows.flatMap(row => [
        ...row.teamGrants.map(grant => grant.team), ...row.groupGrants.map(grant => grant.teamGroup.team),
    ]).map(team => [team.id, team])).values()];
}

/**
 * The one Session a credential speaks for in Discussions, or null when it speaks for the whole Account.
 * It reads and answers where that Session takes part. A signed Session speaks for the Account when its start brought the
 * person's sign-in to that computer and they still have Full access and that sign-in there. The listed sign-in alone doesn't
 * tell: every start lists one, also those that bring none. A Session started to answer in one Discussion stays with it.
 */
export async function readDiscussionSessionScopeInTx(tx: Tx, authentication: SessionAccessAuthentication): Promise<string | null> {
    const { sessionRuntimePrincipal, signedSession } = authentication;
    if (sessionRuntimePrincipal) return sessionRuntimePrincipal.sessionId;
    if (!signedSession) return null;
    const { accountId, machineId, sessionId, broughtSignIn } = signedSession;
    if (!broughtSignIn) return sessionId;
    const session = await tx.session.findUnique({ where: { id: sessionId }, select: { originKind: true } });
    const holdsSignIn = session !== null && session.originKind !== 'discussion'
        && await hasFullGuestSignInAccessInTx(tx, { machineId, accountId })
        && await findOtherComputerSignInInTx(tx, accountId, machineId) !== null;
    return holdsSignIn ? null : sessionId;
}

/** PAT resource ceilings cannot be widened from a Session or Machine to a Discussion. */
export async function isDiscussionAccountCredentialAdmittedInTx(tx: Tx, input: Readonly<{
    accountId: string; authentication: SessionAccessAuthentication; discussionId?: string;
}>): Promise<boolean> {
    if (!await isDiscussionCredentialCurrentInTx(tx, input)) return false;
    const sessionId = await readDiscussionSessionScopeInTx(tx, input.authentication);
    if (sessionId === null) return true;
    if (!input.discussionId) return false;
    return await tx.discussionParticipant.findUnique({ where: { discussionId_sessionId: {
        discussionId: input.discussionId, sessionId,
    } }, select: { sessionId: true, removedAt: true } }).then(row => row !== null && row.removedAt === null);
}

export async function isDiscussionCredentialCurrentInTx(tx: Tx, input: DiscussionViewer): Promise<boolean> {
    return (await readDiscussionViewerInTx(tx, input)) !== null;
}

type DiscussionViewer = Readonly<{ accountId: string; authentication: SessionAccessAuthentication }>;

async function readDiscussionViewerInTx(tx: Tx, input: DiscussionViewer) {
    if (input.authentication.apiTokenGrant?.targets != null) return null;
    const account = await tx.account.findUnique({ where: { id: input.accountId },
        select: { ...RECIPIENT_READINESS_SELECT, status: true, tokenEpoch: true } });
    if (!account || !isActiveHomeAccountStatus(account.status)
        || (input.authentication.tokenEpoch !== undefined && input.authentication.tokenEpoch !== account.tokenEpoch)) return null;
    const principal = input.authentication.sessionRuntimePrincipal;
    if (principal && (principal.accountId !== input.accountId
        || !await verifyCurrentMaterializedRunnerPrincipalInTx(tx, principal))) return null;
    if (input.authentication.signedSession && input.authentication.signedSession.accountId !== input.accountId) return null;
    return account;
}

type AdmittedDiscussionViewer = NonNullable<Awaited<ReturnType<typeof readDiscussionViewerInTx>>>;

/** One admission joins persisted mode, live grants, credentials and the caller's own key. */
export async function resolveDiscussionContextInTx(tx: Tx, params: Readonly<{
    discussionId: string; accountId: string; authentication: SessionAccessAuthentication;
    lockMembershipAuthority?: boolean;
    includeActorAudience?: boolean;
    includeDiscussionRow?: boolean;
    refusals?: Map<string, DiscussionFailure>;
    taskAdmissions?: ReadonlyMap<string, TaskAnchorAdmission>;
}>): Promise<DiscussionContext | null> {
    const contexts = await resolveDiscussionContextsInTx(tx, { ...params, discussionIds: [params.discussionId] });
    return contexts.get(params.discussionId) ?? null;
}

/** Lists and exact reads share one batched capture and the same grant/key projection. */
type DiscussionContextSelection = DiscussionViewer & Readonly<{
    discussionIds: readonly string[];
    /** Prepared append holds its resource parents before locking authority rows. */
    lockMembershipAuthority?: boolean;
    includeActorAudience?: boolean;
    includeDiscussionRow?: boolean;
    /** Selected-Team list admission already qualified this audience. */
    qualifiedTeamIds?: ReadonlySet<string>;
    refusals?: Map<string, DiscussionFailure>;
    taskAdmissions?: ReadonlyMap<string, TaskAnchorAdmission>;
}>;

export async function resolveDiscussionContextsInTx(tx: Tx, params: DiscussionContextSelection): Promise<ReadonlyMap<string, DiscussionContext>> {
    const account = params.discussionIds.length ? await readDiscussionViewerInTx(tx, params) : null;
    if (!account) return new Map();
    return resolveDiscussionContextsForViewerInTx(tx, params, account, deriveAccountRecipientEnvelopeReadinessFromRow(account));
}

async function resolveDiscussionContextsForViewerInTx(tx: Tx, params: DiscussionContextSelection, account: AdmittedDiscussionViewer,
    readiness: ReturnType<typeof deriveAccountRecipientEnvelopeReadinessFromRow>, attentionRows?: Map<string, DiscussionRow>,
): Promise<ReadonlyMap<string, DiscussionContext>> {
    const contexts = new Map<string, DiscussionContext>();
    const accountMode = resolveEffectiveAccountEncryptionModeFromAccountRow(account);
    const viewerAccountMode = accountMode.status === 'ready' ? accountMode.mode : null;
    const scopedSessionId = await readDiscussionSessionScopeInTx(tx, params.authentication);
    const readRows = () => tx.discussion.findMany({
        where: { id: { in: [...params.discussionIds] }, ...(attentionRows ? { archivedAt: null } : {}) },
        select: {
            ...(attentionRows || params.includeDiscussionRow ? DISCUSSION_SELECT : {}),
            ...discussionAccessFactsSelect({ actorAccountId: params.accountId, includeActorAudience: params.includeActorAudience }),
            dataEncryptionKey: true, artifactWrappedKey: true,
            keyEnvelopes: readiness.status === 'available' || account.encryptionMode === 'e2ee'
                ? { where: { recipientAccountId: params.accountId }, select: {
                    encryptedDataKey: true, recipientContentPublicKeyFingerprint: true,
                } } : false,
            ...(scopedSessionId ? { participants: { where: { sessionId: scopedSessionId, removedAt: null }, select: { sessionId: true } } } : {}),
        },
    }).then(rows => rows.map(row => ({ ...row, ...projectResourceGrantRows(row.grants) })));
    let rows = await readRows();
    if (params.lockMembershipAuthority && resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'postgres'
        && rows.some(row => row.teamGrants.length > 0 || row.groupGrants.length > 0)) {
        const teamIds = teamsFromFacts(rows).map(team => team.id).sort();
        const lockedMembers = teamIds.length ? await tx.$queryRawUnsafe<Array<{ id: string }>>(
            'SELECT "id" FROM "TeamMembership" WHERE "accountId" = $1 AND "teamId" = ANY($2::text[]) ORDER BY "id" FOR SHARE',
            params.accountId, teamIds,
        ) : [];
        const groupIds = [...new Set(rows.flatMap(row => row.groupGrants.map(grant => grant.teamGroup.id)))].sort();
        const lockedGroupMembers = groupIds.length ? await tx.$queryRawUnsafe<Array<{ teamGroupId: string; teamMembershipId: string }>>(
            'SELECT gm."teamGroupId", gm."teamMembershipId" FROM "TeamGroupMembership" gm JOIN "TeamMembership" m ON m."id" = gm."teamMembershipId" WHERE m."accountId" = $1 AND gm."teamGroupId" = ANY($2::text[]) ORDER BY gm."teamGroupId", gm."teamMembershipId" FOR SHARE OF gm',
            params.accountId, groupIds,
        ) : [];
        // A membership may have disappeared or changed status while SHARE
        // waited. Only freshly read facts can supply the access decision.
        rows = await readRows();
        const lockedMemberIds = new Set(lockedMembers.map(member => member.id));
        const lockedGroupKeys = new Set(lockedGroupMembers.map(member => JSON.stringify([member.teamGroupId, member.teamMembershipId])));
        // The lock protects the posting Account. The same rows can include
        // other readers for the publication audience.
        if (rows.some(row => row.teamGrants.some(grant => grant.team.memberships.some(member =>
            member.accountId === params.accountId && !lockedMemberIds.has(member.id)))
            || row.groupGrants.some(grant => grant.teamGroup.memberships.some(member =>
                member.teamMembership.accountId === params.accountId && (!lockedMemberIds.has(member.teamMembership.id)
                    || !lockedGroupKeys.has(JSON.stringify([member.teamGroupId, member.teamMembershipId]))))))) {
            // A newly created lifetime was never locked by this attempt.
            // Replay the prepared transaction rather than borrowing its access.
            throw new TransactionReplayRequiredError('transaction-account-audience-changed');
        }
    }
    const teams = params.qualifiedTeamIds ? [] : teamsFromFacts(rows);
    const qualifications = teams.length ? await qualifySessionTeamAuthenticationsInTx(tx, { accountId: params.accountId,
        teams, authentication: params.authentication }) : undefined;
    const qualified = params.qualifiedTeamIds ?? new Set(teams.flatMap(team =>
        qualifications?.get(team.id)?.status === 'satisfied' ? [team.id] : []));
    const signInTeams = teams.filter(team => qualifications?.get(team.id)?.status === 'authentication_required');
    const { itemAccess, itemSignInTeamIds, itemAudiences, lostItemRowIds } = await resolveDiscussionCommentedItemAccessInTx(tx, params, rows);
    const taskRefs = new Map(rows.flatMap(row => {
        if (taskRowIdForDiscussion(row.id) === null) return [];
        const anchor = DiscussionAnchorV1Schema.safeParse(row.anchorV1);
        return anchor.success && anchor.data.kind === 'task' && isInternalTaskReferenceV1(anchor.data.entry)
            ? [[row.id, anchor.data.entry] as const] : [];
    }));
    const unresolvedTaskRefs = [...taskRefs].filter(([id]) => !params.taskAdmissions?.has(id)).map(([, ref]) => ref);
    const taskAdmissions = unresolvedTaskRefs.length ? await resolveTaskAnchorsInTx(tx, {
        refs: unresolvedTaskRefs, actorAccountId: params.accountId, authentication: params.authentication,
        includeAudience: params.includeActorAudience, includeKey: true,
    }) : undefined;
    // Resolve a signed Account binding only when a granted encrypted Discussion has an OTHER envelope.
    let otherRecipient: Awaited<ReturnType<typeof readOtherRecipient>> | undefined;
    async function readOtherRecipient() {
        return (await readCurrentAccountResourceRecipientsInTx(tx, [params.accountId])).get(params.accountId) ?? null;
    }
    const waitingForItemKey: Array<Readonly<{ context: DiscussionContext; artifactId: string; wrappedKey: Uint8Array }>> = [];
    for (const row of rows) {
        if (scopedSessionId && !row.participants?.length) continue;
        const itemSignInTeamId = row.anchorArtifactId === null ? undefined : itemSignInTeamIds.get(row.anchorArtifactId);
        if (lostItemRowIds.has(row.id)) {
            if (itemSignInTeamId) params.refusals?.set(row.id, discussionFailure('team_authentication_required', itemSignInTeamId));
            continue;
        }
        const taskId = taskRowIdForDiscussion(row.id);
        if (taskId !== null) {
            const ref = taskRefs.get(row.id);
            const admitted = ref && (params.taskAdmissions?.get(row.id) ?? taskAdmissions?.get(ref));
            if (!admitted?.ok) {
                if (admitted?.error === 'team_authentication_required') params.refusals?.set(row.id, discussionFailure(admitted.error));
                else if (admitted?.error === 'task_content_unavailable') params.refusals?.set(row.id, discussionFailure('discussion_content_unavailable'));
                continue;
            }
            const { row: taskRow, access, key, audienceAccountIds, audienceGrantFacts } = admitted.value;
            if (taskRow.id !== taskId || admitted.value.address.ownerAccountId !== row.ownerAccountId || access.encryptionMode !== row.encryptionMode) continue;
            const wrapped = access.encryptionMode === 'e2ee' ? DiscussionWrappedKeyV1Schema.safeParse(new TextDecoder().decode(row.dataEncryptionKey)) : undefined;
            const taskKey = wrapped?.success && key?.kind === 'task' && key.encryptedDataKey ? {
                wrappedDiscussionKey: wrapped.data, encryptedTaskKey: key.encryptedDataKey,
            } : undefined;
            if (access.encryptionMode === 'plain' && privacyKit.encodeBase64(row.dataEncryptionKey) !== ARTIFACT_PLAIN_DATA_KEY_MARKER) continue;
            contexts.set(row.id, { discussionId: row.id, ownerAccountId: row.ownerAccountId, viewerAccountMode, storageMode: access.encryptionMode,
                access: scopedSessionId && access.level !== 'view' ? { ...access, level: 'edit' } : access,
                keyReadiness: access.encryptionMode === 'plain' || taskKey !== undefined, dataEncryptionKey: null,
                ...(taskKey ? { taskKey } : {}), ...(audienceAccountIds ? { audienceAccountIds } : {}),
                ...(audienceGrantFacts ? { taskAudienceGrantFacts: audienceGrantFacts } : {}),
                ...(params.includeDiscussionRow ? { discussionRow: row } : {}) });
            continue;
        }
        const ownAccess = resolveResourceGrantAccessFromFacts(discussionGrantFacts(row, qualified), params.accountId);
        const access = resolveResourceGrantAccessFromFacts(discussionGrantFacts(row, qualified,
            row.anchorArtifactId !== null && itemAccess?.has(row.anchorArtifactId) ? [params.accountId] : undefined), params.accountId);
        if (!access?.encryptionMode) {
            // Only the sign-in of a Team this active member belongs to is missing: say which one.
            const signInTeamId = access ? undefined : signInTeams.find(team =>
                resolveResourceGrantAccessFromFacts(discussionGrantFacts(row, new Set([team.id])), params.accountId))?.id ?? itemSignInTeamId;
            if (signInTeamId) params.refusals?.set(row.id, discussionFailure('team_authentication_required', signInTeamId));
            continue;
        }
        const throughItem = ownAccess ? {} : { throughItem: true as const };
        const itemId = row.anchorArtifactId;
        const commentedArtifactId = itemId !== null && (itemAccess?.has(itemId) || itemAudiences?.has(itemId)) ? itemId : null;
        const admittedAccess = scopedSessionId && access.level !== "view" ? { ...access, level: "edit" as const } : access;
        const actorAudience = params.includeActorAudience && itemAudiences ? {
            audienceAccountIds: projectDiscussionAudienceFromFacts(row, commentedItemReaders(row, itemAudiences)), explicitGrantFacts: discussionGrantFacts(row),
        } : {};
        if (access.encryptionMode === "plain") {
            if (privacyKit.encodeBase64(new Uint8Array(row.dataEncryptionKey)) !== ARTIFACT_PLAIN_DATA_KEY_MARKER) continue;
            const plainReplyBlockedByItemMode = account.encryptionMode === 'e2ee'
                && row.anchorArtifactId !== null && itemAccess?.get(row.anchorArtifactId)?.encryptionMode === 'e2ee';
            contexts.set(row.id, { discussionId: row.id, ownerAccountId: row.ownerAccountId, viewerAccountMode, storageMode: "plain",
                ...(plainReplyBlockedByItemMode ? { plainReplyBlockedByItemMode: true } : {}),
                access: admittedAccess, keyReadiness: true, dataEncryptionKey: null, commentedArtifactId, ...throughItem, ...actorAudience,
                ...(params.includeDiscussionRow ? { discussionRow: row } : {}) });
            continue;
        }
        const isOwner = params.accountId === row.ownerAccountId;
        const stored = isOwner ? { encryptedDataKey: row.dataEncryptionKey } : row.keyEnvelopes?.[0];
        const isOther = stored && readEncryptedDataKeyEnvelopeV1Tag(stored.encryptedDataKey) === ENCRYPTED_DATA_KEY_OTHER_TAG;
        if (isOther && otherRecipient === undefined) otherRecipient = await readOtherRecipient();
        const ownerFingerprint = isOther ? otherRecipient?.recipient.bindingFingerprint
            : readiness.status === 'available' ? readiness.binding.contentPublicKeyFingerprint : undefined;
        const envelope = isOwner ? ownerFingerprint && { encryptedDataKey: row.dataEncryptionKey,
            recipientContentPublicKeyFingerprint: ownerFingerprint } : row.keyEnvelopes?.[0];
        const key = envelope ? projectResourceRecipientEnvelope(account, envelope, readiness, otherRecipient ?? undefined) : null;
        const context: DiscussionContext = { discussionId: row.id, ownerAccountId: row.ownerAccountId, viewerAccountMode, storageMode: "e2ee", access: admittedAccess,
            keyReadiness: key !== null, dataEncryptionKey: key ? privacyKit.encodeBase64(key) : null, commentedArtifactId, ...throughItem, ...actorAudience,
            ...(params.includeDiscussionRow ? { discussionRow: row } : {}) };
        contexts.set(row.id, context);
        if (!key && row.anchorArtifactId !== null && row.artifactWrappedKey && itemAccess?.has(row.anchorArtifactId)) {
            waitingForItemKey.push({ context, artifactId: row.anchorArtifactId, wrappedKey: row.artifactWrappedKey });
        }
    }
    const itemKeys = waitingForItemKey.length ? await readArtifactCallerKeysInTx(tx, { actorAccountId: params.accountId,
        access: new Map(waitingForItemKey.map(({ artifactId }) => [artifactId, itemAccess!.get(artifactId)!])) }) : undefined;
    for (const { context, artifactId, wrappedKey } of waitingForItemKey) {
        const itemKey = itemKeys?.get(artifactId);
        if (!itemKey) continue;
        context.artifactKey = { wrappedDiscussionKey: privacyKit.encodeBase64(new Uint8Array(wrappedKey)), encryptedArtifactKey: privacyKit.encodeBase64(new Uint8Array(itemKey)) };
        context.keyReadiness = true;
    }
    if (attentionRows) for (const row of rows) {
        if (contexts.get(row.id)?.keyReadiness) attentionRows.set(row.id, row);
    }
    return contexts;
}

/**
 * Narrow ordinary ORM lists before paging; shared policy subsequently admits every row.
 * Keep this relation filter alongside discussionCandidateSql: Prisma cannot embed a
 * raw predicate in findMany, while attention/Doc/key-readiness queries need correlated
 * EXISTS inside SQL before their LIMIT. Resolving IDs first would add a query and an
 * inventory-sized IN list; translating arbitrary Prisma filters would add a second
 * query compiler. Both adapters only discover candidates; neither grants access.
 */
export function discussionCandidateWhere(accountId: string): Prisma.DiscussionWhereInput {
    return { OR: [
        { ownerAccountId: accountId },
        { grants: { some: { principalKind: 'account', accountId } } },
        { grants: { some: { principalKind: 'team', team: { memberships: { some: { accountId } } } } } },
        { grants: { some: { principalKind: 'group', teamGroup: { memberships: { some: { teamMembership: { accountId } } } } } } },
    ] };
}

/** Count and ordered pages share exact selected-Team grant admission, without
 * opening content or treating Team administration as Group membership.
 */
export async function readDiscussionTeamScopedIdsInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; sharedWithTeamId: string; authentication: SessionAccessAuthentication;
    admittedTeamActor?: TeamActorContext;
}>) {
    const actor = input.admittedTeamActor ?? await resolveTeamActorContextInTx(tx, { actorAccountId: input.actorAccountId, teamId: input.sharedWithTeamId });
    if (!actor?.capabilities.viewTeam) return { ok: false as const, error: 'discussion_not_found' as const };
    const qualification = await qualifyTeamOperationAuthenticationInTx(tx, { context: actor,
        authenticationAuthority: input.authentication.authority, authenticationEvidence: input.authentication.authenticationEvidence,
        env: input.authentication.env });
    if (!qualification.ok) return qualification;
    const arms = resourceGrantArmWheres(input.actorAccountId, input.sharedWithTeamId);
    const independent = { OR: [{ ownerAccountId: input.actorAccountId }, { grants: { some: arms.account } }] };
    const teams = await tx.discussionGrant.findMany({ where: { principalKind: 'team', teamId: input.sharedWithTeamId,
        OR: [arms.team, { discussion: independent }] }, select: { discussionId: true } });
    const groups = await tx.discussionGrant.findMany({ where: { principalKind: 'group', teamGroup: {
        teamId: input.sharedWithTeamId, archivedAt: null, team: { archivedAt: null },
    }, OR: [arms.group, { discussion: independent }] }, select: { discussionId: true } });
    const teamIds = new Set(teams.map(row => row.discussionId)), groupIds = new Set(groups.map(row => row.discussionId));
    const resourceIds = [...new Set([...teamIds, ...groupIds])];
    const shareScopes = new Map(resourceIds.map(id => [id,
        resourceTeamShareScopeV1({ team: teamIds.has(id), group: groupIds.has(id) })!]));
    return { ok: true as const, resourceIds, shareScopes };
}

/** Indexed structural discovery for raw Discussion readers. Live admission still owns access. */
export function discussionCandidateSql(accountId: string, includeTaskGrants = false, directOnly = false): Prisma.Sql {
    return sql.sql`d.${name('id')} IN (${discussionCandidateIdsSql(accountId, includeTaskGrants, undefined, false, directOnly)})`;
}

export function discussionCandidateIdsSql(accountId: string, includeTaskGrants: boolean, discussionId?: string, sharedOnly = false,
    directOnly = false): Prisma.Sql {
    // Each discovery arm has a leading Account, Team or Group index. UNION
    // collapses overlapping grants before any message joins.
    const memberScope = (principal: 'team' | 'member') => resourceGrantMembershipSqlPredicate({
        actorAccountId: accountId, membershipAlias: 'm', accountAlias: 'c', teamAlias: 't', principal,
    });
    const membershipAuthority = sql.sql`JOIN ${name('Account')} c ON c.${name('id')} = m.${name('accountId')}
        JOIN ${name('Team')} t ON t.${name('id')} = m.${name('teamId')}`;
    const grants = (table: 'DiscussionGrant' | 'TaskGrant', id: 'discussionId' | 'taskId', target?: string) => {
        const scope = target === undefined ? sql.empty : sql.sql`AND g.${name(id)} = ${target}`;
        const account = sql.sql`SELECT g.${name(id)} AS id FROM ${name(table)} g WHERE g.${name('accountId')} = ${accountId} ${scope}`;
        if (directOnly) return [sql.sql`${account} AND g.${name('principalKind')} = 'account'`];
        return [
            account,
            sql.sql`SELECT g.${name(id)} AS id FROM ${name('TeamMembership')} m
                ${membershipAuthority}
                JOIN ${name(table)} g ON g.${name('teamId')} = m.${name('teamId')}
                WHERE ${memberScope('team')} ${scope}`,
            sql.sql`SELECT g.${name(id)} AS id FROM ${name('TeamMembership')} m
                ${membershipAuthority}
                JOIN ${name('TeamGroupMembership')} gm ON gm.${name('teamMembershipId')} = m.${name('id')}
                JOIN ${name('TeamGroup')} r ON r.${name('id')} = gm.${name('teamGroupId')}
                JOIN ${name(table)} g ON g.${name('teamGroupId')} = r.${name('id')}
                WHERE ${memberScope('member')} AND r.${name('archivedAt')} IS NULL ${scope}`,
        ];
    };
    const targetTask = discussionId === undefined ? undefined : taskRowIdForDiscussion(discussionId);
    const taskId = getDbProviderFromEnv(process.env, 'postgres') === 'mysql'
        ? sql.sql`CONCAT(${TASK_DISCUSSION_ID_PREFIX}, task_ids.id)`
        : sql.sql`${TASK_DISCUSSION_ID_PREFIX} || task_ids.id`;
    const taskArms = !directOnly && includeTaskGrants && targetTask !== null
        ? [sql.sql`SELECT ${taskId} AS id
            FROM (${sql.join(grants('TaskGrant', 'taskId', targetTask), ' UNION ALL ')}) task_ids`]
        : [];
    // A comment's readers come from its item. Those it can demand attention from already hold a read position,
    // so that index finds them without expanding every item each Account can open.
    const commentArm = sql.sql`SELECT d.${name('id')} AS id FROM ${name('DiscussionReadState')} s
        JOIN ${name('Discussion')} d ON d.${name('id')} = s.${name('discussionId')}
        WHERE s.${name('accountId')} = ${accountId} AND d.${name('anchorArtifactId')} IS NOT NULL
            AND d.${name('ownerAccountId')} <> ${accountId}
            ${discussionId === undefined ? sql.empty : sql.sql`AND d.${name('id')} = ${discussionId}`}`;
    return sql.join([
        ...(sharedOnly ? [] : [sql.sql`SELECT d.${name('id')} AS id FROM ${name('Discussion')} d WHERE d.${name('ownerAccountId')} = ${accountId}
            ${discussionId === undefined ? sql.empty : sql.sql`AND d.${name('id')} = ${discussionId}`}`]),
        ...grants('DiscussionGrant', 'discussionId', discussionId),
        commentArm,
        ...taskArms,
    ], ' UNION ');
}

/** Hold the admitted viewer and the result for each Discussion for this snapshot. */
export async function readDiscussionAttentionAccessInTx(tx: Tx, input: DiscussionViewer & Readonly<{ discussionId?: string }>) {
    const account = await readDiscussionViewerInTx(tx, input);
    if (!account) return null;
    const readiness = deriveAccountRecipientEnvelopeReadinessFromRow(account);
    const checked = new Set<string>();
    const contexts = new Map<string, DiscussionContext>();
    const discussions = new Map<string, DiscussionRow>();
    const resolve = async (ids: readonly string[]) => {
        const unseen = [...new Set(ids)].filter(id => !checked.has(id));
        if (!unseen.length) return;
        const admitted = await resolveDiscussionContextsForViewerInTx(tx,
            { ...input, discussionIds: unseen, includeActorAudience: true }, account, readiness, discussions);
        for (const id of unseen) checked.add(id);
        for (const [id, context] of admitted) contexts.set(id, context);
    };
    const incomplete = await hasDiscussionWithUnavailableKeyInTx(tx, input, readiness, resolve, contexts);
    const keylessDiscussionIds = [...contexts.values()].filter(context => !context.keyReadiness).map(context => context.discussionId);
    return { incomplete, resolve, contexts, discussions, keylessDiscussionIds };
}

/** Preserve the requested Account-wide or exact Discussion incomplete fact without loading every ready resource.
 * SQL only selects structurally unusable envelope candidates; ordinary live
 * grant/credential/mode admission still decides whether any is visible.
 */
async function hasDiscussionWithUnavailableKeyInTx(tx: Tx, input: DiscussionViewer & Readonly<{ discussionId?: string }>,
    readiness: ReturnType<typeof deriveAccountRecipientEnvelopeReadinessFromRow>, resolve: (ids: readonly string[]) => Promise<void>,
    contexts: ReadonlyMap<string, DiscussionContext>,
): Promise<boolean> {
    if (input.discussionId && taskRowIdForDiscussion(input.discussionId) !== null) {
        await resolve([input.discussionId]);
        return contexts.get(input.discussionId)?.keyReadiness === false;
    }
    const sqlite = getDbProviderFromEnv(process.env, 'postgres') === 'sqlite';
    const envelopeShape = (column: Prisma.Sql) => {
        const byteLength = sqlite ? sql.sql`LENGTH(${column})` : sql.sql`OCTET_LENGTH(${column})`;
        const firstByte = sql.sql`SUBSTR(${column}, 1, 1)`;
        const variants = Object.entries(ENCRYPTED_DATA_KEY_ENVELOPE_SUITES).map(([tag, { bytes }]) =>
            sql.sql`(${byteLength} = ${bytes} AND ${firstByte} = ${new Uint8Array([Number(tag)])})`);
        return sql.sql`(${column} IS NOT NULL AND (${sql.join(variants, ' OR ')}))`;
    };
    const ready = readiness.status === 'available' ? sql.sql`(
        (d.${name('ownerAccountId')} = ${input.accountId} AND ${envelopeShape(sql.sql`d.${name('dataEncryptionKey')}`)})
        OR (d.${name('ownerAccountId')} <> ${input.accountId} AND EXISTS (
            SELECT 1 FROM ${name('DiscussionKeyEnvelope')} k WHERE k.${name('discussionId')} = d.${name('id')}
            AND k.${name('recipientAccountId')} = ${input.accountId}
            AND k.${name('recipientContentPublicKeyFingerprint')} = ${readiness.binding.contentPublicKeyFingerprint}
            AND ${envelopeShape(sql.sql`k.${name('encryptedDataKey')}`)}))
        OR d.${name('artifactWrappedKey')} IS NOT NULL)` : sql.sql`1 = 0`;
    // Ordinary owned Discussions must match the owner's mode. A plain viewer
    // can still hold a direct, Team or Group grant to an encrypted Discussion.
    const sharedOnly = readiness.status === 'unavailable' && readiness.reason === 'plain_account';
    let after: string | null = null;
    for (;;) {
        const rows: { id: string }[] = await tx.$queryRaw(sql.sql`SELECT ids.id FROM (
            ${discussionCandidateIdsSql(input.accountId, false, input.discussionId, sharedOnly)}
        ) ids
            WHERE (SELECT d.${name('archivedAt')} IS NULL AND d.${name('encryptionMode')} = 'e2ee' AND NOT (${ready})
                FROM ${name('Discussion')} d WHERE d.${name('id')} = ids.id)
            AND ids.id NOT LIKE ${`${TASK_DISCUSSION_ID_PREFIX}%`}
            ${after === null ? sql.empty : sql.sql`AND ids.id > ${after}`}
            ORDER BY ids.id ASC LIMIT ${DISCUSSION_DEFAULT_PAGE_SIZE_V1}`);
        if (!rows.length) return false;
        await resolve(rows.map(row => row.id));
        if (rows.some(({ id }) => contexts.get(id)?.keyReadiness === false)) return true;
        if (rows.length < DISCUSSION_DEFAULT_PAGE_SIZE_V1) return false;
        after = rows.at(-1)!.id;
    }
}

/** Disclosure audiences describe entitlement, independently of one request's credentials. */
export async function resolveDiscussionAudiencesInTx(tx: Tx, discussionIds: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>> {
    const ids = [...new Set(discussionIds)];
    const result = new Map<string, readonly string[]>(ids.map(id => [id, []]));
    if (ids.length === 0) return result;
    const rows: DiscussionAccessFacts[] = [];
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1 })) {
        rows.push(...await readDiscussionAccessFactsBatchInTx(tx, chunk));
    }
    const itemAudiences = await readCommentedItemAudiencesInTx(tx, rows);
    const taskIds = rows.flatMap(row => taskRowIdForDiscussion(row.id) ?? []);
    const taskFacts = taskIds.length ? await taskGrantStorageAdapter.readAccessFactsBatchInTx(tx, taskIds) : new Map<string, ResourceGrantAccessFacts>();
    for (const row of rows) {
        const taskId = taskRowIdForDiscussion(row.id);
        if (taskId === null) result.set(row.id, projectDiscussionAudienceFromFacts(row, commentedItemReaders(row, itemAudiences)));
        else {
            const facts = taskFacts.get(taskId);
            if (facts?.ownerAccountId === row.ownerAccountId && facts.encryptionMode === row.encryptionMode) {
                result.set(row.id, resolveResourceGrantAudienceFromFacts(facts).filter(accountId => accountId !== row.ownerAccountId
                    || isActiveHomeAccountStatus(row.ownerAccount.status)));
            }
        }
    }
    return result;
}

/** The single-resource seam delegates to the same bounded set-wise owner. */
export async function resolveDiscussionAudienceInTx(tx: Tx, discussionId: string): Promise<string[]> {
    const audiences = await resolveDiscussionAudiencesInTx(tx, [discussionId]);
    return [...audiences.get(discussionId) ?? []];
}

function projectDiscussionAudienceFromFacts(row: DiscussionAccessFacts, itemReaders?: readonly string[]): string[] {
    const facts = discussionGrantFacts(row, undefined, itemReaders);
    const candidates = facts.encryptionMode ? resolveResourceGrantAudienceFromFacts(facts) : [];
    // Grant/member facts already carry Account status. Ownership is the only
    // unconditional resource arm, so qualify it from the same selected row.
    // Whoever wrote a comment stops hearing about it once they can't open its item.
    return candidates.filter(accountId => accountId !== row.ownerAccountId
        || isActiveHomeAccountStatus(row.ownerAccount.status) && (!itemReaders || itemReaders.includes(accountId)));
}

/** Startup hint for a recipient still missing a copy. Exact admission happens before delivery. */
export async function hasDiscussionEnvelopeRepairCandidatesInTx(tx: Tx, accountId: string): Promise<boolean> {
    const effectiveMembership = (principal: 'team' | 'member') => resourceGrantMembershipSqlPredicate({
        actorAccountId: sql.sql`recipient.${name('id')}`, membershipAlias: 'm',
        accountAlias: 'recipient', teamAlias: 't', principal,
    });
    const membershipAccounts = sql.sql`
        JOIN ${name('Account')} recipient ON recipient.${name('id')} = m.${name('accountId')}
        JOIN ${name('Team')} t ON t.${name('id')} = m.${name('teamId')}`;
    const missingCopy = sql.sql`
        recipient.${name('id')} <> d.${name('ownerAccountId')}
        AND (recipient.${name('contentPublicKey')} IS NOT NULL OR recipient.${name('xWingContentPublicKey')} IS NOT NULL)
        AND NOT EXISTS (
            SELECT 1 FROM ${name('DiscussionKeyEnvelope')} envelope
            WHERE envelope.${name('discussionId')} = d.${name('id')}
                AND envelope.${name('recipientAccountId')} = recipient.${name('id')}
        )`;
    const rows = await tx.$queryRaw<{ candidate: number }[]>(sql.sql`
        SELECT 1 AS candidate
        FROM (
            SELECT grant_row.${name('id')}
            FROM ${name('Discussion')} owned
            JOIN ${name('DiscussionGrant')} grant_row ON grant_row.${name('discussionId')} = owned.${name('id')}
            WHERE owned.${name('ownerAccountId')} = ${accountId}
            UNION ALL
            SELECT invitation.${name('id')}
            FROM ${name('DiscussionGrant')} invitation
            WHERE invitation.${name('createdByAccountId')} = ${accountId}
        ) candidate_grants
        JOIN ${name('DiscussionGrant')} g ON g.${name('id')} = candidate_grants.${name('id')}
        JOIN ${name('Discussion')} d ON d.${name('id')} = g.${name('discussionId')}
        WHERE d.${name('encryptionMode')} = 'e2ee'
            AND (
                (g.${name('principalKind')} = 'account' AND EXISTS (
                    SELECT 1 FROM ${name('Account')} recipient
                    WHERE recipient.${name('id')} = g.${name('accountId')} AND ${missingCopy}
                )) OR (g.${name('principalKind')} = 'team' AND EXISTS (
                    SELECT 1 FROM ${name('TeamMembership')} m ${membershipAccounts}
                    WHERE m.${name('teamId')} = g.${name('teamId')}
                        AND ${effectiveMembership('team')} AND ${missingCopy}
                )) OR (g.${name('principalKind')} = 'group' AND EXISTS (
                    SELECT 1 FROM ${name('TeamGroup')} r
                    JOIN ${name('TeamGroupMembership')} gm ON gm.${name('teamGroupId')} = r.${name('id')}
                        AND gm.${name('teamId')} = r.${name('teamId')}
                    JOIN ${name('TeamMembership')} m ON m.${name('id')} = gm.${name('teamMembershipId')}
                        AND m.${name('teamId')} = gm.${name('teamId')}
                    ${membershipAccounts}
                    WHERE r.${name('id')} = g.${name('teamGroupId')} AND r.${name('archivedAt')} IS NULL
                        AND ${effectiveMembership('member')} AND ${missingCopy}
                ))
            )
        LIMIT 1
    `);
    return rows.length > 0;
}

/**
 * Demand for the existing recipient preparer: the people a Discussion was shared with. Whoever only reads the
 * commented item opens the comment with the item's key. This is projected
 * only for Discussions whose current key the caller has opened; unavailable
 * Account bindings are not actionable and therefore do not create demand.
 */
export async function readDiscussionsRequiringRecipientKeyPreparationInTx(tx: Tx,
    contexts: ReadonlyMap<string, DiscussionContext>): Promise<ReadonlySet<string>> {
    const opened = [...contexts.values()].filter(context => taskRowIdForDiscussion(context.discussionId) === null
        && context.storageMode === 'e2ee' && context.keyReadiness && context.explicitGrantFacts);
    const required = new Set<string>();
    if (opened.length === 0) return required;
    const recipientsByDiscussion = new Map(opened.map(context => [context.discussionId,
        resolveResourceGrantAudienceFromFacts(context.explicitGrantFacts!).filter(accountId => accountId !== context.ownerAccountId)]));
    const recipientIds = [...new Set([...recipientsByDiscussion.values()].flat())];
    if (recipientIds.length === 0) return required;
    const accounts = new Map<string, Prisma.AccountGetPayload<{ select: typeof RECIPIENT_READINESS_SELECT }>>();
    for (const ids of portableQueryChunks({ values: recipientIds, bindingsPerValue: 1 })) {
        for (const account of await tx.account.findMany({ where: { id: { in: [...ids] } }, select: RECIPIENT_READINESS_SELECT })) accounts.set(account.id, account);
    }
    const envelopes = new Map((await tx.discussionKeyEnvelope.findMany({ where: { discussionId: { in: opened.map(context => context.discussionId) } }, select: {
        discussionId: true, recipientAccountId: true, encryptedDataKey: true, recipientContentPublicKeyFingerprint: true,
    } })).map(envelope => [JSON.stringify([envelope.discussionId, envelope.recipientAccountId]), envelope]));
    const current = await readCurrentAccountResourceRecipientsInTx(tx, recipientIds);
    for (const [discussionId, recipients] of recipientsByDiscussion) {
        if (recipients.some(accountId => {
            const account = accounts.get(accountId), recipient = current.get(accountId);
            if (!account || !recipient) return false;
            const envelope = envelopes.get(JSON.stringify([discussionId, accountId]));
            return envelope === undefined || projectCurrentResourceRecipientEnvelope(account, envelope,
                deriveAccountRecipientEnvelopeReadinessFromRow(account), recipient) === null;
        })) required.add(discussionId);
    }
    return required;
}

/**
 * Set-wise admission serves mentions, private attention and grant-entry cursors. Keys are separate.
 * With `teamReachAuthentication` it answers who may be told, never who may read.
 */
export async function filterDiscussionsWithCurrentReadAccessInTx(tx: Tx, params: Readonly<{
    discussionIds: readonly string[]; accountIds: readonly string[]; authentication: SessionAccessAuthentication;
}>): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    const accountIds = [...new Set(params.accountIds)];
    const result = new Map(accountIds.map(accountId => [accountId, new Set<string>()]));
    if (accountIds.length === 0 || params.discussionIds.length === 0) return result;
    const { authentication } = params;
    if (authentication.apiTokenGrant?.targets != null
        || ((authentication.authenticationEvidence?.length ?? 0) > 0 && accountIds.length !== 1)) return result;
    const principal = authentication.sessionRuntimePrincipal;
    if (principal && (accountIds.length !== 1 || accountIds[0] !== principal.accountId
        || !await verifyCurrentMaterializedRunnerPrincipalInTx(tx, principal))) return result;
    if (authentication.signedSession && (accountIds.length !== 1 || accountIds[0] !== authentication.signedSession.accountId)) return result;
    const scopedSessionId = await readDiscussionSessionScopeInTx(tx, authentication);
    const rows = (await tx.discussion.findMany({ where: { id: { in: [...params.discussionIds] } }, select: {
        ...discussionAccessFactsSelect(),
        ...(scopedSessionId ? { participants: { where: { sessionId: scopedSessionId, removedAt: null }, select: { sessionId: true } } } : {}),
    } })).map(row => ({ ...row, ...projectResourceGrantRows(row.grants) }));
    const accounts = await tx.account.findMany({ where: { id: { in: accountIds }, status: "active",
        ...(authentication.tokenEpoch === undefined ? {} : { tokenEpoch: authentication.tokenEpoch }) }, select: { id: true } });
    const qualifiedFor = await resolveQualifiedSessionTeamIdsByAccountInTx(tx, { accountIds, teams: teamsFromFacts(rows), authentication });
    const itemAudiences = await readCommentedItemAudiencesInTx(tx, rows);
    // An item belongs to its audience, and the Team that owns it has a sign-in rule of its own.
    const itemsReadBy = new Map<string, ReadonlyMap<string, unknown>>();
    if (itemAudiences.size > 0) {
        for (const account of accounts) itemsReadBy.set(account.id, await resolveArtifactAccessBatchInTx(tx, {
            actorAccountId: account.id, authentication, artifactIds: [...itemAudiences.keys()] }));
    }
    const taskRowIds = rows.flatMap(row => taskRowIdForDiscussion(row.id) ?? []);
    const taskAccess = taskRowIds.length ? await resolveTaskGrantAccessForAccountsInTx(tx, {
        resourceIds: taskRowIds, accountIds: accounts.map(account => account.id), authentication,
    }) : undefined;
    for (const row of rows) {
        if (scopedSessionId && !row.participants?.length) continue;
        const taskRowId = taskRowIdForDiscussion(row.id);
        if (taskRowId !== null) {
            for (const [id, decision] of taskAccess?.get(taskRowId) ?? []) {
                if (decision.ok && decision.value.ownerAccountId === row.ownerAccountId && decision.value.encryptionMode === row.encryptionMode) {
                    result.get(id)?.add(row.id);
                }
            }
            continue;
        }
        const itemAudience = commentedItemReaders(row, itemAudiences);
        const itemReaders = itemAudience?.filter(accountId => itemsReadBy.get(accountId)?.has(row.anchorArtifactId!));
        const factsByTeams = new Map<ReadonlySet<string>, ResourceGrantAccessFacts>();
        for (const account of accounts) {
            const qualified = qualifiedFor(account.id);
            const facts = factsByTeams.get(qualified) ?? discussionGrantFacts(row, qualified, itemReaders);
            factsByTeams.set(qualified, facts);
            if (!facts.encryptionMode) break;
            if (account.id === row.ownerAccountId && itemReaders && !itemReaders.includes(account.id)) continue;
            if (resolveResourceGrantAccessFromFacts(facts, account.id)) result.get(account.id)?.add(row.id);
        }
    }
    return result;
}

export async function filterAccountsWithCurrentDiscussionReadAccessInTx(tx: Tx, params: Readonly<{
    discussionId: string; accountIds: readonly string[]; authentication: SessionAccessAuthentication;
}>): Promise<ReadonlySet<string>> {
    const result = await filterDiscussionsWithCurrentReadAccessInTx(tx, { ...params, discussionIds: [params.discussionId] });
    return new Set([...result].filter(([, ids]) => ids.has(params.discussionId)).map(([accountId]) => accountId));
}
