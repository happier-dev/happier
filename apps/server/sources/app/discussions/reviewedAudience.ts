import { createHash } from 'node:crypto';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { z } from 'zod/mini';
import type { DiscussionAccessGrantsListResponseV1 } from '@happier-dev/protocol/discussions/access';
import type { DiscussionAudiencePreviewV1 } from '@happier-dev/protocol/discussions/participants';
import type { TaskAnchorContext } from '@/app/todos/taskGrantStorageAdapter';

import { resolveAccountDisplayLabelV1 } from '@/app/account/profile/accountDisplayProfile';
import { artifactGrantContributionFacts, readArtifactHintSharedFactsInTx, resolveArtifactAudienceFromFacts, resolveArtifactOwnerFromFacts } from '@/app/artifacts/artifactGrantStorageAdapter';
import { readOwnedReviewDiscussionLinksInTx } from '@/app/share/ownedArtifactReviewShare';
import { decryptString, encryptString } from '@/modules/encrypt';
import type { Tx } from '@/storage/inTx';
import { resolveResourceGrantContributedAudienceLevelsFromFacts, type ResourceGrantAccessFacts } from '@/app/teams/resourceGrantAccess';
import { discussionGrantStorageAdapter, type DiscussionContext } from './access';
import type { DiscussionRow } from './discussionRow';
import { taskDiscussionId } from './taskDiscussionIdentity';

const AudienceReceipt = z.strictObject({
    homeReadable: z.boolean(),
    knownAccountScopes: z.array(z.string()),
    hiddenAccountsDigest: z.string(),
    knownCollectives: z.array(z.string()),
    hiddenCollectivesDigest: z.string(),
    sessionIds: z.array(z.string()),
    reviewLinkDigest: z.string(),
});

function digest(ids: readonly string[]): string {
    return createHash('sha256').update(JSON.stringify([...ids].sort())).digest('base64');
}

// One fixed-length digest per state keeps link presence and visibility private.
const reviewLinkDigests = {
    closed: digest(['closed']),
    author_and_owner: digest(['author_and_owner']),
    everyone: digest(['everyone']),
};

function sealPath(discussionId: string, accountId: string): string[] {
    return ['discussion-reviewed-audience-v1', discussionId, accountId];
}

function collectiveScopes(facts: Pick<ResourceGrantAccessFacts, 'teamGrants' | 'groupGrants'>): string[] {
    return [
        ...facts.teamGrants.flatMap(grant => grant.teamId && grant.team.archivedAt === null
            ? ['team:' + grant.teamId] : []),
        ...facts.groupGrants.flatMap(grant => grant.teamGroupId && grant.teamGroup.archivedAt === null && grant.teamGroup.team.archivedAt === null
            ? ['group:' + grant.teamGroupId] : []),
    ];
}

/** Task-granted Account identities are already visible to admitted Task readers. */
export function taskDiscussionNamedReaderIds(audience: ReadonlySet<string>, facts: ResourceGrantAccessFacts | undefined): string[] {
    return facts?.accountGrants.flatMap(({ accountId }) => audience.has(accountId) ? [accountId] : []) ?? [];
}

type AudienceContext = Pick<DiscussionContext, 'audienceAccountIds' | 'explicitGrantFacts' | 'storageMode' | 'taskAudienceGrantFacts'>;

function taskAudienceContext(task: TaskAnchorContext): AudienceContext {
    return { audienceAccountIds: task.audienceAccountIds, storageMode: task.access.encryptionMode,
        taskAudienceGrantFacts: task.audienceGrantFacts };
}

async function readAudienceInTx(tx: Tx, context: AudienceContext, row?: DiscussionRow) {
    if (!context.audienceAccountIds) return null;
    const direct = context.taskAudienceGrantFacts ?? context.explicitGrantFacts
        ?? (row && await discussionGrantStorageAdapter.readAccessFactsInTx(tx, row.id));
    if (!direct?.encryptionMode) return null;
    const collectives = new Set<string>();
    const individualReaders = new Set([direct.ownerAccountId]);
    const collectiveReaders = new Set<string>();
    function includeGrants(facts: Pick<ResourceGrantAccessFacts, 'accountGrants' | 'teamGrants' | 'groupGrants'>) {
        for (const scope of collectiveScopes(facts)) collectives.add(scope);
        for (const grant of facts.accountGrants) if (grant.account.status === 'active') individualReaders.add(grant.accountId);
        for (const id of resolveResourceGrantContributedAudienceLevelsFromFacts({ ...facts, accountGrants: [] }).keys()) {
            collectiveReaders.add(id);
        }
    }
    includeGrants(direct);
    if (row && row.anchorArtifactId !== null) {
        const [item] = await readArtifactHintSharedFactsInTx(tx, [row.anchorArtifactId]);
        const owner = item && resolveArtifactOwnerFromFacts(item);
        if (!item || !owner) return null;
        if (owner.kind === 'account') individualReaders.add(owner.accountId);
        if (owner.kind === 'team' && item.ownerTeam?.archivedAt === null) {
            collectives.add('team:' + owner.teamId);
            const ownershipReaders = resolveArtifactAudienceFromFacts({ ...item, grants: [], folderPath: undefined, sourceReaderAccounts: [] });
            for (const id of ownershipReaders) collectiveReaders.add(id);
        }
        includeGrants(artifactGrantContributionFacts(item));
    }
    // A collective covers its members now and later. Independently granted
    // readers still need to have been reviewed in their own right.
    const individualAccountIds = context.audienceAccountIds.filter(id => individualReaders.has(id) || !collectiveReaders.has(id));
    const reviewLink = !row || row.publicReviewArtifactId === null ? undefined
        : (await readOwnedReviewDiscussionLinksInTx(tx, {
            accountId: row.ownerAccountId, discussionIds: [row.id],
        })).get(row.id);
    const reviewLinkState = reviewLink === undefined ? 'closed' as const
        : reviewLink.everyoneSeesComments ? 'everyone' as const : 'author_and_owner' as const;
    return {
        accountIds: context.audienceAccountIds, individualAccountIds, homeReadable: context.storageMode === 'plain',
        collectives: [...collectives], reviewLinkState,
    };
}

export async function projectDiscussionAudiencePreviewInTx(tx: Tx, context: DiscussionContext, row: DiscussionRow,
    accountId: string, actors: DiscussionAccessGrantsListResponseV1['accountActors'], sessionIds: string[], reviewedToken?: string):
    Promise<DiscussionAudiencePreviewV1> {
    return projectAudiencePreview({
        discussionId: row.id, ownerAccountId: row.ownerAccountId, homeReadable: context.storageMode === 'plain',
        current: await readAudienceInTx(tx, context, row),
        visibleCollectives: context.explicitGrantFacts ? collectiveScopes(context.explicitGrantFacts) : [],
    }, accountId, actors, sessionIds, reviewedToken);
}

export async function projectFirstTaskDiscussionAudiencePreviewInTx(tx: Tx, task: TaskAnchorContext, accountId: string,
    actors: DiscussionAccessGrantsListResponseV1['accountActors'], reviewedToken?: string): Promise<DiscussionAudiencePreviewV1> {
    return projectAudiencePreview({
        discussionId: taskDiscussionId(task.row.id), ownerAccountId: task.address.ownerAccountId,
        homeReadable: task.access.encryptionMode === 'plain', current: await readAudienceInTx(tx, taskAudienceContext(task)),
        visibleCollectives: [],
    }, accountId, actors, [], reviewedToken);
}

type CurrentAudience = Awaited<ReturnType<typeof readAudienceInTx>>;

function projectAudiencePreview(input: Readonly<{
    discussionId: string; ownerAccountId: string; homeReadable: boolean; current: CurrentAudience; visibleCollectives: readonly string[];
}>, accountId: string, actors: DiscussionAccessGrantsListResponseV1['accountActors'], sessionIds: string[], reviewedToken?: string):
    DiscussionAudiencePreviewV1 {
    const { current } = input;
    const reviewLinkState = input.ownerAccountId === accountId ? current?.reviewLinkState : undefined;
    const audience = new Set(current?.accountIds ?? []);
    const visibleActors = (actors ?? []).filter(actor => audience.has(actor.accountId));
    const knownAccountIds = new Set(visibleActors.map(actor => actor.accountId));
    const individualAccountIds = new Set(current?.individualAccountIds ?? []);
    const namedReaders = visibleActors.flatMap(actor => {
        const name = actor.profile && resolveAccountDisplayLabelV1(actor.profile);
        return name ? [{ accountId: actor.accountId, name }] : [];
    });
    const namedReaderIds = new Set(namedReaders.map(reader => reader.accountId));
    const direct = new Set(input.visibleCollectives);
    const knownCollectives = current?.collectives.filter(id => direct.has(id)) ?? [];
    const hiddenCollectives = current?.collectives.filter(id => !direct.has(id)) ?? [];
    return {
        reviewedAudience: current ? encodeBase64(encryptString(sealPath(input.discussionId, accountId), JSON.stringify({
            homeReadable: current.homeReadable,
            // One same-length entry per visible actor, regardless of how that actor reads.
            knownAccountScopes: [...knownAccountIds].map(id => (individualAccountIds.has(id) ? 'a:' : 'c:') + id),
            hiddenAccountsDigest: digest(current.individualAccountIds.filter(id => !knownAccountIds.has(id))),
            knownCollectives,
            hiddenCollectivesDigest: digest(hiddenCollectives),
            sessionIds,
            reviewLinkDigest: reviewLinkDigests[current.reviewLinkState],
        } satisfies z.infer<typeof AudienceReceipt>))) : null,
        ...(reviewedToken !== undefined ? {
            matchesReviewedAudience: allowsReviewedAudience(current, openReviewedAudience(input.discussionId, accountId, reviewedToken), []),
        } : {}),
        homeReadable: input.homeReadable,
        namedReaders,
        ...(reviewLinkState && reviewLinkState !== 'closed' ? { publicReviewReplies: reviewLinkState } : {}),
        hasUnnamedReaders: [...audience].some(id => id !== accountId && !namedReaderIds.has(id)),
        includesFutureTeamMembers: (current?.collectives.length ?? 0) > 0,
    };
}

function hasNoUnreviewedMembers(current: readonly string[], known: readonly string[], reviewedHiddenDigest: string): boolean {
    const visible = new Set(known);
    const hidden = current.filter(id => !visible.has(id));
    // Hidden IDs stay behind a fixed-length digest. A changed nonempty hidden
    // set could have added a reader, so it needs a fresh review.
    return hidden.length === 0 || digest(hidden) === reviewedHiddenDigest;
}

function openReviewedAudience(discussionId: string, accountId: string, token: string): z.infer<typeof AudienceReceipt> | null {
    try {
        return AudienceReceipt.parse(JSON.parse(decryptString(sealPath(discussionId, accountId), decodeBase64(token))));
    } catch {
        return null;
    }
}

export async function allowsReviewedDiscussionAudienceInTx(tx: Tx, context: DiscussionContext, row: DiscussionRow,
    accountId: string, token: string, addressedSessionIds: readonly string[]): Promise<boolean> {
    const reviewed = openReviewedAudience(row.id, accountId, token);
    return reviewed !== null && allowsReviewedAudience(await readAudienceInTx(tx, context, row), reviewed, addressedSessionIds);
}

export async function allowsReviewedFirstTaskDiscussionAudienceInTx(tx: Tx, task: TaskAnchorContext,
    accountId: string, token: string, addressedSessionIds: readonly string[]): Promise<boolean> {
    const reviewed = openReviewedAudience(taskDiscussionId(task.row.id), accountId, token);
    return reviewed !== null && allowsReviewedAudience(await readAudienceInTx(tx, taskAudienceContext(task)), reviewed, addressedSessionIds);
}

function allowsReviewedAudience(current: CurrentAudience, reviewed: ReturnType<typeof openReviewedAudience>,
    addressedSessionIds: readonly string[]): boolean {
    if (!current || !reviewed || (current.homeReadable && !reviewed.homeReadable)) return false;
    if (current.reviewLinkState !== 'closed' && reviewLinkDigests[current.reviewLinkState] !== reviewed.reviewLinkDigest
        && (current.reviewLinkState === 'everyone' || reviewLinkDigests.everyone !== reviewed.reviewLinkDigest)) return false;
    const reviewedSessions = new Set(reviewed.sessionIds);
    const reviewedIndividualIds = reviewed.knownAccountScopes.flatMap(scope => scope.startsWith('a:') ? [scope.slice(2)] : []);
    return addressedSessionIds.every(id => reviewedSessions.has(id))
        && hasNoUnreviewedMembers(current.individualAccountIds, reviewedIndividualIds, reviewed.hiddenAccountsDigest)
        && hasNoUnreviewedMembers(current.collectives, reviewed.knownCollectives, reviewed.hiddenCollectivesDigest);
}
