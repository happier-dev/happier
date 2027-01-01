import { DISCUSSION_DEFAULT_PAGE_SIZE_V1, DISCUSSION_MAX_PAGE_SIZE_V1, DiscussionListQueryV1Schema, isDiscussionMessagesSelectionValidV1, type DiscussionReviewedArtifactResponseV1, type DiscussionReadBatchResponseV1, type DiscussionExactMessagesRequestV1, type DiscussionExactMessagesResponseV1, type DiscussionListQueryV1, type DiscussionListResponseV1, type DiscussionMessagesResponseV1 } from '@happier-dev/protocol/discussions/api';
import { DISCUSSION_ITEM_COMMENT_ANCHOR_KINDS_V1 } from '@happier-dev/protocol/discussions/listing/discussionListFilterV1';
import { DiscussionAnchorV1Schema, DiscussionReplyTargetV1Schema } from '@happier-dev/protocol/discussions/replyTargets';
import type { DiscussionSummaryV1, DiscussionMessageV1 } from '@happier-dev/protocol/discussions/models';
import { discussionArtifactSource, readCurrentDiscussionDocProposalsInTx, validateDiscussionDocContentSource, type DiscussionArtifactSource } from './docPassages';
import { admitDiscussionQuoteSourcesInTx, discussionQuoteSourceKey, resolveDiscussionQuoteReadabilityInTx, resolveDiscussionQuoteSourcesInTx, type DiscussionQuoteSource } from './quoteReadAdmission';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { resolveDiscussionContextInTx, resolveDiscussionContextsInTx, discussionCandidateWhere, discussionCandidateSql,
    readDiscussionsRequiringRecipientKeyPreparationInTx, isDiscussionCredentialCurrentInTx, readDiscussionTeamScopedIdsInTx, type DiscussionContext } from './access';
import { buildDiscussionListCursorPredicate, decodeDiscussionListCursorV1, encodeDiscussionListCursorV1 } from './pagination';
import { DISCUSSION_MESSAGE_SELECT, DISCUSSION_SELECT, loadDiscussionViewerFactsInTx, projectDiscussionAccountActorsInTx, projectDiscussionCapabilitiesV1, projectDiscussionMessageV1, projectDiscussionSummaryV1, validateDiscussionStoredContent, admitDiscussionStoredContent, admitDiscussionStoredMessage, type AdmittedDiscussionMessageRow, type DiscussionRow, type DiscussionMessageActors, type DiscussionMessageRow } from './projection';
import type { DiscussionCursorRow } from './projection';
import { readDeliveryMuteScopesInTx } from '@/app/session/follow/sessionDeliveryMuteService';
import { discussionFailure, discussionSuccess, type DiscussionFailure, type DiscussionResult } from './serviceTypes';
import { readDiscussionMessageDeliveriesByMessageIdInTx } from './deliveryProjection';
import { prismaRuntime as sql } from '@/storage/prisma';
import { discussionJsonText, discussionSqlName as name, discussionSqlTimestamp } from './readSql';
import { isServerFeatureEnabledForHome } from '@/app/features/catalog/serverFeatureGate';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { EXTERNAL_TASK_DISCUSSION_ID_PREFIX, isExternalTaskDiscussionId } from '@happier-dev/protocol/discussions/references';
import { isInternalTaskReferenceV1, type TriageEntryRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { resolveTaskAnchorInTx, type TaskAnchorAdmission } from '@/app/todos/taskGrantStorageAdapter';
import { isManagedTaskDiscussionId, matchesExternalTaskAnchor, readTaskDiscussionIdForAnchorInTx, taskDiscussionId } from './taskDiscussionIdentity';
import { readOwnedReviewDiscussionLinksInTx } from '@/app/share/ownedArtifactReviewShare';
import { projectPublicShareReviewReactions, readMessageReactionsForTargetsInTx, readPublicShareGuestReactionsForTargetsInTx } from '@/app/expressions/messageReactions';

/** Only the authenticated runtime/original supplies an executable destination. */
function contentDestination(authentication: SessionAccessAuthentication) {
    return authentication.contentDisclosureSessionId
        ? { kind: 'session' as const, sessionId: authentication.contentDisclosureSessionId } : undefined;
}

function pageSize(limit?: number): number {
    return limit === undefined || !Number.isSafeInteger(limit) || limit < 1
        ? DISCUSSION_DEFAULT_PAGE_SIZE_V1 : Math.min(limit, DISCUSSION_MAX_PAGE_SIZE_V1);
}

type ArtifactAnchorSelection = Readonly<{ kind: 'doc' | 'canvas'; artifactId: string }>;

/** Mutation and read responses project the same live grant, key and private cursor facts. */
export async function projectDiscussionForViewerInTx(tx: Tx, input: Readonly<{
    context: DiscussionContext; viewerAccountId: string; authentication: SessionAccessAuthentication; discussion: DiscussionRow;
    messageAdmissions?: Map<string, AdmittedDiscussionMessageRow>;
}>): Promise<DiscussionResult<DiscussionSummaryV1>> {
    const result = await projectDiscussionsForViewerInTx(tx, { viewerAccountId: input.viewerAccountId, authentication: input.authentication,
        discussions: [input.discussion], contexts: new Map([[input.discussion.id, input.context]]), messageAdmissions: input.messageAdmissions });
    if (!result.ok) return result;
    const [summary] = result.value;
    return summary ? discussionSuccess(summary) : discussionFailure('discussion_not_found');
}

/** Summary pages keep latest rows, actors, authors and private cursor reads set-oriented. */
export async function projectDiscussionsForViewerInTx(tx: Tx, input: Readonly<{
    viewerAccountId: string; authentication: SessionAccessAuthentication;
    discussions: readonly DiscussionRow[]; contexts: ReadonlyMap<string, DiscussionContext>;
    artifactAnchor?: ArtifactAnchorSelection;
    includeCurrentDocProposal?: boolean;
    docSourceAdmissions?: DiscussionDocSourceAdmissions;
    messageAdmissions?: Map<string, AdmittedDiscussionMessageRow>;
    messages?: readonly DiscussionMessageRow[];
    messageActors?: Map<string, DiscussionMessageActors>;
    readCursors?: readonly DiscussionCursorRow[];
    filterLatestByDeliveryMute?: boolean;
    readDeliveryMutes?: () => ReturnType<typeof readDeliveryMuteScopesInTx>;
}>): Promise<DiscussionResult<DiscussionSummaryV1[]>> {
    const firstMessages = new Map<string, DiscussionMessageV1 | null>();
    const newestOpenCanvasProposals = new Map<string, DiscussionMessageV1 | null>();
    const docArtifactId = input.includeCurrentDocProposal && input.artifactAnchor?.kind === 'doc' ? input.artifactAnchor.artifactId : undefined;
    const currentDocProposals = new Map<string, DiscussionMessageV1 | null>();
    const includeCanvasProposal = input.artifactAnchor?.kind === 'canvas';
    const unavailableLatestContent = new Set<string>();
    const docSourceAdmissions: DiscussionDocSourceAdmissions = input.docSourceAdmissions ?? new Map();
    const latestSources = new Map<string, DiscussionQuoteSource | null>();
    const latestGroups: Array<{ discussionId: string; rows: AdmittedDiscussionMessageRow[]; discussion: DiscussionRow }> = [];
    const scopedMessages: ReadableDiscussionMessageGroup[] = [];
    const messageAdmissions = input.messageAdmissions ?? new Map<string, AdmittedDiscussionMessageRow>();
    const knownMessages = new Map<string, AdmittedDiscussionMessageRow[]>();
    // Attention already holds these rows. Admit the complete supplied set before
    // resolving latest-message ancestry, so a known parent never re-enters storage.
    for (const row of input.messages ?? []) {
        const context = input.contexts.get(row.discussionId);
        if (!context) return discussionFailure('discussion_invalid_content');
        const admitted = admitDiscussionStoredMessage(row, context.storageMode, messageAdmissions);
        if (!admitted.ok) return admitted;
        const known = knownMessages.get(row.discussionId) ?? [];
        known.push(admitted.value);
        knownMessages.set(row.discussionId, known);
    }
    const facts = await loadDiscussionViewerFactsInTx(tx, { viewerAccountId: input.viewerAccountId, discussions: input.discussions, tracked: true,
        includeFirstMessage: input.artifactAnchor !== undefined, includeNewestOpenCanvasProposal: includeCanvasProposal,
        messages: input.messages, messageAdmissions, readCursors: input.readCursors,
        contexts: input.contexts, filterLatestByDeliveryMute: input.filterLatestByDeliveryMute,
        readDeliveryMutes: input.readDeliveryMutes });
    // A public link's Discussion whose guests took back every comment has nothing to show until the next one.
    const discussions = input.discussions.filter(row => row.publicReviewArtifactId === null || facts.has(row.id));
    for (const discussion of discussions) {
        const context = input.contexts.get(discussion.id), current = facts.get(discussion.id);
        if (!context || !current) return discussionFailure('discussion_invalid_content');
        const failure = validateDiscussionStoredContent(discussion.titleContent, context.storageMode, 'title');
        if (failure) return discussionFailure(failure);
        const latest = admitDiscussionStoredMessage(current.latestMessage, context.storageMode, messageAdmissions);
        if (!latest.ok) return latest;
        if (input.artifactAnchor) {
            const root = current.firstMessage;
            if (!root || root.discussionId !== discussion.id || root.seq !== 1) return discussionFailure('discussion_invalid_content');
            const admittedRoot = admitDiscussionStoredMessage(root, context.storageMode, messageAdmissions);
            if (!admittedRoot.ok) return admittedRoot;
            const source = discussionArtifactSource(admittedRoot.value.replyTargetV1);
            if (!source || (source.kind ?? 'doc') !== input.artifactAnchor.kind
                || source.ref.artifactId !== input.artifactAnchor.artifactId
                || !validateDiscussionDocContentSource({ content: admittedRoot.value.content, source, root: true })) {
                return discussionFailure('discussion_invalid_content');
            }
            if (!context.keyReadiness) firstMessages.set(discussion.id, null);
            else {
                const proposal = current.newestOpenCanvasProposal;
                const rows = proposal && proposal.id !== root.id ? [root, proposal] : [root];
                scopedMessages.push({ discussionId: discussion.id, context, rows, discussion });
            }
            // Scoped summaries disclose the admitted root and the selected proposal for that artifact.
            continue;
        }
        if (current.latestMessageMuted) continue;
        const known = (knownMessages.get(discussion.id) ?? []).filter(row => row.id !== latest.value.id);
        latestGroups.push({ discussionId: discussion.id, rows: [latest.value, ...known], discussion });
    }
    const latestQuotes = await resolveDiscussionQuoteSourcesInTx(tx, latestGroups);
    if (!latestQuotes.ok) return latestQuotes;
    for (const group of latestGroups) latestSources.set(group.discussionId, latestQuotes.value.get(group.discussionId)!.get(group.rows[0]!.id) ?? null);
    await admitDiscussionQuoteSourcesInTx(tx, { actorAccountId: input.viewerAccountId, authentication: input.authentication,
        sources: latestSources.values(), admissions: docSourceAdmissions });
    for (const [discussionId, source] of latestSources) {
        if (source && !docSourceAdmissions.get(discussionQuoteSourceKey(source))!.ok) unavailableLatestContent.add(discussionId);
    }
    if (scopedMessages.length) {
        const currentDocIds = new Map<string, string>();
        if (docArtifactId !== undefined) {
            const selected = await readCurrentDiscussionDocProposalsInTx(tx, scopedMessages.map(group => group.discussionId));
            if (!selected.ok) return selected;
            const extraIds: string[] = [];
            for (const group of scopedMessages) {
                const proposal = selected.value.get(group.discussionId)?.get(docArtifactId);
                if (!proposal) continue;
                currentDocIds.set(group.discussionId, proposal.id);
                if (group.rows[0]?.id !== proposal.id) extraIds.push(proposal.id);
            }
            const byDiscussion = new Map<string, DiscussionMessageRow>();
            for (const ids of portableQueryChunks({ values: extraIds, bindingsPerValue: 1 })) {
                const rows = await tx.discussionMessage.findMany({ where: { id: { in: [...ids] } }, select: DISCUSSION_MESSAGE_SELECT });
                for (const row of rows) byDiscussion.set(row.discussionId, row);
            }
            for (const [index, group] of scopedMessages.entries()) {
                const proposal = byDiscussion.get(group.discussionId);
                if (proposal) scopedMessages[index] = { ...group, rows: [...group.rows, proposal] };
            }
        }
        const readable = await projectReadableMessageGroupsInTx(tx, { actorAccountId: input.viewerAccountId,
            authentication: input.authentication, groups: scopedMessages, unavailableDocSources: 'omit', docSourceAdmissions, messageAdmissions });
        if (!readable.ok && readable.error !== 'discussion_content_unavailable' && readable.error !== 'discussion_access_forbidden') return readable;
        for (const { discussionId, rows } of scopedMessages) {
            const messages = readable.ok ? readable.value.get(discussionId)!.messages : [];
            firstMessages.set(discussionId, messages.find(message => message.id === rows[0]!.id) ?? null);
            const proposalId = facts.get(discussionId)?.newestOpenCanvasProposal?.id;
            if (proposalId) newestOpenCanvasProposals.set(discussionId, messages.find(message => message.id === proposalId) ?? null);
            const docProposalId = currentDocIds.get(discussionId);
            if (docProposalId) currentDocProposals.set(discussionId, messages.find(message => message.id === docProposalId) ?? null);
        }
    }
    const actorAudiences = new Map([...input.contexts].flatMap(([discussionId, context]) => context.audienceAccountIds
        ? [[discussionId, context.audienceAccountIds] as const] : []));
    const participantSubjects = discussions.flatMap(row => facts.get(row.id)!.participantAccountSubjects);
    const latestRows = discussions.map(row => messageAdmissions.get(facts.get(row.id)!.latestMessage.id)!);
    const actorRows = new Map(latestRows.map(row => [row.id, row]));
    if (input.messageActors) {
        for (const row of input.messages ?? []) actorRows.set(row.id, messageAdmissions.get(row.id)!);
    }
    const actors = await projectDiscussionAccountActorsInTx(tx, [...actorRows.values()], participantSubjects, actorAudiences);
    if (input.messageActors) {
        const messageActors = input.messageActors;
        [...actorRows.keys()].forEach((id, index) => messageActors.set(id, actors.messages[index]!));
    }
    const participantActorsByDiscussion = new Map<string, Map<string, NonNullable<(typeof actors.participants)[number]>>>();
    participantSubjects.forEach((subject, index) => {
        const actor = actors.participants[index];
        if (!actor) return;
        const byAccountId = participantActorsByDiscussion.get(subject.discussionId) ?? new Map();
        byAccountId.set(actor.accountId, actor);
        participantActorsByDiscussion.set(subject.discussionId, byAccountId);
    });
    const ownsReview = (discussion: DiscussionRow) => discussion.publicReviewArtifactId !== null
        && discussion.ownerAccountId === input.viewerAccountId;
    const reviewLinks = await readOwnedReviewDiscussionLinksInTx(tx, { accountId: input.viewerAccountId,
        discussionIds: discussions.filter(ownsReview).map(row => row.id) });
    return discussionSuccess(discussions.map((discussion, i) => {
        const context = input.contexts.get(discussion.id)!;
        const current = facts.get(discussion.id)!;
        const summary = projectDiscussionSummaryV1({ context, discussion, viewerAccountId: input.viewerAccountId,
            facts: { ...current, latestMessage: messageAdmissions.get(current.latestMessage.id)! },
            includeLatestMessageContent: input.artifactAnchor === undefined && !current.latestMessageMuted && !unavailableLatestContent.has(discussion.id),
            latestMessageAccountActor: actors.messages[i]?.accountActor ?? null,
            latestMessageRequesterAccountActor: actors.messages[i]?.requesterAccountActor ?? null,
            participantAccounts: [...(participantActorsByDiscussion.get(discussion.id)?.values() ?? [])],
            ...(ownsReview(discussion) ? { publicReviewLink: reviewLinks.get(discussion.id) ?? null } : {}),
            capabilities: projectDiscussionCapabilitiesV1({ access: context.access, keyReadiness: context.keyReadiness,
                discussionArchived: discussion.archivedAt !== null, inheritedAudience: isManagedTaskDiscussionId(discussion.id),
                throughItem: context.throughItem }) });
        if (input.artifactAnchor === undefined) return summary;
        return { ...summary, firstMessage: firstMessages.get(discussion.id)!,
            ...(docArtifactId === undefined ? {} : { currentDocProposal: currentDocProposals.get(discussion.id) ?? null }),
            ...(includeCanvasProposal && discussion.archivedAt === null
                ? { newestOpenCanvasProposal: newestOpenCanvasProposals.get(discussion.id) ?? null } : {}) };
    }));
}

export async function readDiscussionRowInTx(tx: Tx, input: Readonly<{ discussionId: string }>): Promise<DiscussionRow | null> {
    return tx.discussion.findUnique({ where: { id: input.discussionId }, select: DISCUSSION_SELECT });
}

type Reader = Readonly<{ actorAccountId: string; authentication: SessionAccessAuthentication }>;

// These results belong only to one snapshot and one caller/disclosure destination.
type DiscussionDocSourceAdmissions = Map<string, DiscussionResult<void>>;

type ReadableDiscussionMessageGroup = Readonly<{
    discussionId: string; context: DiscussionContext; rows: readonly DiscussionMessageRow[];
    discussion?: Pick<DiscussionRow, 'anchorV1'>;
}>;
type ReadableDiscussionMessages = Readonly<{
    messages: DiscussionMessageV1[]; docSources: ReadonlyMap<string, DiscussionArtifactSource | null>;
}>;

/** Exact and paged reads share admission; pages may withhold independently unavailable Doc rows. */
export async function projectReadableMessagesInTx(tx: Tx, input: Reader & ReadableDiscussionMessageGroup & Readonly<{
    unavailableDocSources?: 'omit';
}>): Promise<DiscussionResult<ReadableDiscussionMessages>> {
    const projected = await projectReadableMessageGroupsInTx(tx, { ...input, groups: [input] });
    return projected.ok ? discussionSuccess(projected.value.get(input.discussionId)!) : projected;
}

/** Resolve group inheritance, then admit distinct sources and project all readable actors once. */
export async function projectReadableMessageGroupsInTx(tx: Tx, input: Reader & Readonly<{
    groups: readonly ReadableDiscussionMessageGroup[]; unavailableDocSources?: 'omit';
    docSourceAdmissions?: DiscussionDocSourceAdmissions;
    messageAdmissions?: Map<string, AdmittedDiscussionMessageRow>;
    messageActors?: ReadonlyMap<string, DiscussionMessageActors>;
}>): Promise<DiscussionResult<ReadonlyMap<string, ReadableDiscussionMessages>>> {
    const destination = contentDestination(input.authentication);
    const sourcesByDiscussion = new Map<string, ReadonlyMap<string, DiscussionArtifactSource | null>>();
    const groups: Array<{ discussionId: string; rows: AdmittedDiscussionMessageRow[]; discussion?: Pick<DiscussionRow, 'anchorV1'> }> = [];
    const messageAdmissions = input.messageAdmissions ?? new Map<string, AdmittedDiscussionMessageRow>();
    for (const group of input.groups) {
        const admittedRows: AdmittedDiscussionMessageRow[] = [];
        for (const row of group.rows) {
            const admitted = admitDiscussionStoredMessage(row, group.context.storageMode, messageAdmissions);
            if (!admitted.ok) return admitted;
            admittedRows.push(admitted.value);
        }
        groups.push({ discussionId: group.discussionId, rows: admittedRows, discussion: group.discussion });
    }
    const quotes = await resolveDiscussionQuoteReadabilityInTx(tx, { ...input, groups, admissions: input.docSourceAdmissions });
    if (!quotes.ok) return quotes;
    const { sources, failures } = quotes.value;
    for (const [discussionId, group] of sources) sourcesByDiscussion.set(discussionId,
        new Map([...group].map(([id, source]) => [id, source?.kind === 'doc' ? source.doc : null])));
    // Human history can omit unavailable quoted rows. Executable disclosure must report the refusal.
    const firstFailure = failures.values().next().value;
    if (firstFailure && (destination || input.unavailableDocSources !== 'omit')) return discussionFailure(firstFailure);
    const readable = input.groups.flatMap(group => group.rows
        .filter(row => !failures.has(row.id)).map(row => messageAdmissions.get(row.id)!));
    const messageActors = input.messageActors;
    const actors = messageActors
        ? readable.map(row => messageActors.get(row.id))
        : (await projectDiscussionAccountActorsInTx(tx, readable, [], new Map(input.groups.flatMap(group => group.context.audienceAccountIds
            ? [[group.discussionId, group.context.audienceAccountIds] as const] : [])))).messages;
    const deliveriesByMessageId = await readDiscussionMessageDeliveriesByMessageIdInTx(tx, readable);
    const projected = readable.map((row, index) => {
        const message = projectDiscussionMessageV1(row, input.actorAccountId,
            actors[index]?.accountActor ?? null, actors[index]?.requesterAccountActor ?? null);
        const deliveries = deliveriesByMessageId.get(message.id);
        return deliveries?.length ? { ...message, participantDeliveryV1: deliveries } : message;
    });
    const byDiscussion = new Map<string, ReadableDiscussionMessages>(input.groups.map(group => [group.discussionId,
        { docSources: sourcesByDiscussion.get(group.discussionId)!, messages: [] }]));
    for (const message of projected) byDiscussion.get(message.discussionId)!.messages.push(message);
    return discussionSuccess(byDiscussion);
}

type ExactDiscussionMessageSelection = Readonly<{ messageId: string; localId?: never } | { localId: string; messageId?: never }>;

type ExactMessageReference = DiscussionExactMessagesRequestV1['messages'][number];

async function readExactDiscussionMessageRowsInTx(
    tx: Tx, references: readonly ExactMessageReference[], throughSeq?: number,
): Promise<DiscussionMessageRow[]> {
    const rows: DiscussionMessageRow[] = [];
    // Reserve Prisma's paging operands in addition to the optional sequence bound.
    const fixedBindings = 2 + (throughSeq === undefined ? 0 : 1);
    for (const chunk of portableQueryChunks({ values: references, bindingsPerValue: 2, fixedBindings })) {
        rows.push(...await tx.discussionMessage.findMany({ where: {
            OR: chunk.map(({ discussionId, messageId }) => ({ discussionId, id: messageId })),
            ...(throughSeq === undefined ? {} : { seq: { lte: throughSeq } }),
        }, select: DISCUSSION_MESSAGE_SELECT }));
    }
    return rows;
}

function discussionMessageKeyContext(context: DiscussionContext): NonNullable<DiscussionMessagesResponseV1['keyContext']> {
    return { encryptionMode: context.storageMode, keyReadiness: context.keyReadiness, dataEncryptionKey: context.dataEncryptionKey,
        ...(context.taskKey ? { taskKey: context.taskKey } : {}), ...(context.artifactKey ? { artifactKey: context.artifactKey } : {}) };
}

/** The same exact-row query and disclosure admission serve internal and public reads. */
async function readSelectedDiscussionMessageInTx(tx: Tx, input: Reader & ExactDiscussionMessageSelection & Readonly<{
    discussionId: string; throughSeq?: number; context: DiscussionContext;
}>): Promise<DiscussionResult<Readonly<{ message: DiscussionMessageV1; docSource: DiscussionArtifactSource | null }> | null>> {
    const row = input.messageId !== undefined
        ? (await readExactDiscussionMessageRowsInTx(tx, [{ discussionId: input.discussionId, messageId: input.messageId }], input.throughSeq))[0]
        : await tx.discussionMessage.findFirst({ where: {
            discussionId: input.discussionId, localId: input.localId, authorAccountId: input.actorAccountId,
            ...(input.throughSeq === undefined ? {} : { seq: { lte: input.throughSeq } }),
        }, select: DISCUSSION_MESSAGE_SELECT });
    if (!row) return discussionSuccess(null);
    const projected = await projectReadableMessagesInTx(tx, { ...input, rows: [row] });
    return projected.ok
        ? discussionSuccess({ message: projected.value.messages[0]!, docSource: projected.value.docSources.get(row.id) ?? null })
        : projected;
}

/** Exact message disclosure and its admitted resource facts share one context acquisition. */
export async function readDiscussionMessageWithContextInTx(tx: Tx, input: Reader & Readonly<{
    discussionId: string; messageId: string; throughSeq?: number;
    lockMembershipAuthority?: boolean;
    includeDiscussionRow?: boolean;
}>): Promise<DiscussionResult<Readonly<{ message: DiscussionMessageV1; context: DiscussionContext; docSource: DiscussionArtifactSource | null }>>> {
    const refusals = new Map<string, DiscussionFailure>();
    const context = await resolveDiscussionContextInTx(tx, { discussionId: input.discussionId,
        accountId: input.actorAccountId, authentication: input.authentication, includeActorAudience: true,
        lockMembershipAuthority: input.lockMembershipAuthority, includeDiscussionRow: input.includeDiscussionRow, refusals });
    if (!context) return refusals.get(input.discussionId) ?? discussionFailure('discussion_not_found');
    const selected = await readSelectedDiscussionMessageInTx(tx, { ...input, context });
    if (!selected.ok) return selected;
    return selected.value === null
        ? discussionFailure('discussion_not_found')
        : discussionSuccess({ message: selected.value.message, context, docSource: selected.value.docSource });
}

/** Internal exact read retains its typed absence result and supplied transaction. */
export async function readDiscussionMessageInTx(tx: Tx, input: Reader & Readonly<{
    discussionId: string; messageId: string;
}>): Promise<DiscussionResult<DiscussionMessageV1>> {
    const read = await readDiscussionMessageWithContextInTx(tx, input);
    return read.ok ? discussionSuccess(read.value.message) : read;
}

/** Read exact messages and their title envelopes without refreshing Discussion history. */
export async function readExactDiscussionMessages(input: Reader & Readonly<DiscussionExactMessagesRequestV1 & { includeReactions?: boolean }>):
    Promise<DiscussionResult<DiscussionExactMessagesResponseV1>> {
    return inReadSnapshot(async tx => {
        const refusals = new Map<string, DiscussionFailure>();
        const contexts = await resolveDiscussionContextsInTx(tx, {
            discussionIds: [...new Set(input.messages.map(reference => reference.discussionId))],
            accountId: input.actorAccountId, authentication: input.authentication, includeActorAudience: true, includeDiscussionRow: true, refusals,
        });
        const readableReferences = new Map<string, ExactMessageReference>();
        for (const reference of input.messages) {
            if (contexts.get(reference.discussionId)?.keyReadiness) {
                readableReferences.set(JSON.stringify([reference.discussionId, reference.messageId]), reference);
            }
        }
        if (readableReferences.size === 0 && refusals.size > 0) return refusals.values().next().value!;
        const rows = await readExactDiscussionMessageRowsInTx(tx, [...readableReferences.values()]);
        if (rows.length === 0) return discussionSuccess({ discussions: [] });

        const byDiscussion = new Map<string, DiscussionMessageRow[]>();
        for (const row of rows) {
            const group = byDiscussion.get(row.discussionId);
            if (group) group.push(row);
            else byDiscussion.set(row.discussionId, [row]);
        }
        const discussions: DiscussionRow[] = [];
        for (const discussionId of byDiscussion.keys()) {
            const discussionRow = contexts.get(discussionId)?.discussionRow;
            if (discussionRow) discussions.push(discussionRow);
        }
        const projected = await projectReadableMessageGroupsInTx(tx, { ...input, unavailableDocSources: 'omit',
            groups: discussions.map(discussion => ({
                discussionId: discussion.id, context: contexts.get(discussion.id)!, discussion, rows: byDiscussion.get(discussion.id)!,
            })),
        });
        if (!projected.ok) return projected;
        const reactionGroups = input.includeReactions ? await projectDiscussionPageReactionsInTx(tx, discussions.map(discussion => ({
            discussion, messages: projected.value.get(discussion.id)!.messages,
        })), input.actorAccountId) : undefined;
        const readable: DiscussionExactMessagesResponseV1['discussions'] = [];
        for (const discussion of discussions) {
            const { messages } = projected.value.get(discussion.id)!;
            if (messages.length === 0) continue;
            const context = contexts.get(discussion.id)!;
            const title = admitDiscussionStoredContent(discussion.titleContent, context.storageMode, 'title');
            if (!title.ok) return title;
            readable.push({ discussionId: discussion.id, titleContent: title.value, keyContext: discussionMessageKeyContext(context),
                messages: reactionGroups?.get(discussion.id) ?? messages });
        }
        return discussionSuccess({ discussions: readable });
    });
}

/** Summary counts active admitted identities without title, message or key reads. */
export async function countDiscussionsInTx(tx: Tx, input: Parameters<typeof readDiscussionTeamScopedIdsInTx>[1]) {
    if (!await isServerFeatureEnabledForHome('sessions.conversations', { tx })) {
        return { ok: false as const, error: 'discussions_unavailable' as const };
    }
    if (!await isDiscussionCredentialCurrentInTx(tx, { accountId: input.actorAccountId, authentication: input.authentication })) {
        return { ok: false as const, error: 'discussion_not_found' as const };
    }
    const scoped = await readDiscussionTeamScopedIdsInTx(tx, input);
    if (!scoped.ok) return scoped;
    let count = 0;
    for (const ids of portableQueryChunks({ values: scoped.resourceIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        count += await tx.discussion.count({ where: { id: { in: [...ids] }, archivedAt: null,
            ...(input.authentication.sessionRuntimePrincipal ? { participants: { some: {
                sessionId: input.authentication.sessionRuntimePrincipal.sessionId, removedAt: null,
            } } } : {}) } });
    }
    return { ok: true as const, count };
}

/** Candidate prefilter for external Internal threads anchored on one exact TriageEntryRefV1. */
async function findExternalTaskDiscussionCandidateIdsInTx(tx: Tx, input: Readonly<{
    accountId: string; ref: TriageEntryRefV1; state?: 'active' | 'archived';
}>): Promise<string[]> {
    const anchor = sql.sql`d.${name('anchorV1')}`;
    const statePredicate = input.state === undefined ? sql.empty
        : sql.sql`AND d.${name('archivedAt')} ${input.state === 'archived' ? sql.sql`IS NOT NULL` : sql.sql`IS NULL`}`;
    const rows = await tx.$queryRaw<{ id: string }[]>(sql.sql`
        SELECT d.${name('id')} AS id FROM ${name('Discussion')} d
        WHERE ${discussionCandidateSql(input.accountId)}
            AND d.${name('id')} LIKE ${`${EXTERNAL_TASK_DISCUSSION_ID_PREFIX}%`}
            ${statePredicate}
            AND ${discussionJsonText(anchor, ['kind'])} = 'task'
            AND ${discussionJsonText(anchor, ['entry', 'source', 'pluginId'])} = ${input.ref.source.pluginId}
            AND ${discussionJsonText(anchor, ['entry', 'source', 'localId'])} = ${input.ref.source.localId}
            AND ${discussionJsonText(anchor, ['entry', 'kindId'])} = ${input.ref.kindId}
            AND ${discussionJsonText(anchor, ['entry', 'collisionScope'])} = ${input.ref.collisionScope}
            AND ${discussionJsonText(anchor, ['entry', 'entryId'])} = ${input.ref.entryId}
        ORDER BY d.${name('lastMessageAt')} DESC, d.${name('id')} DESC`);
    return rows.map(row => row.id);
}

/** Admitted external Internal thread ids on one exact external ref (owned or shared via DiscussionGrant). */
export async function findAdmittedExternalTaskDiscussionIdsInTx(tx: Tx, input: Reader & Readonly<{
    ref: TriageEntryRefV1; state?: 'active' | 'archived';
}>): Promise<string[]> {
    if (!await isDiscussionCredentialCurrentInTx(tx, { accountId: input.actorAccountId, authentication: input.authentication })) return [];
    const candidateIds = await findExternalTaskDiscussionCandidateIdsInTx(tx, {
        accountId: input.actorAccountId, ref: input.ref, state: input.state,
    });
    if (candidateIds.length === 0) return [];
    const contexts = await resolveDiscussionContextsInTx(tx, {
        discussionIds: candidateIds,
        accountId: input.actorAccountId,
        authentication: input.authentication,
        includeDiscussionRow: true,
    });
    return candidateIds.filter(id => {
        const row = contexts.get(id)?.discussionRow;
        return row !== undefined && matchesExternalTaskAnchor(row.anchorV1, input.ref);
    });
}

/** Verify that a requested Discussion id is admitted for the given Task or external anchor ref. */
export async function readAdmittedTaskDiscussionIdForAnchorInTx(tx: Tx, input: Reader & Readonly<{
    ref: TriageEntryRefV1; requestedDiscussionId?: string;
}>): Promise<string | null> {
    if (isInternalTaskReferenceV1(input.ref)) {
        return readTaskDiscussionIdForAnchorInTx(tx, input.actorAccountId, input.ref);
    }
    const requestedId = input.requestedDiscussionId;
    if (!requestedId || !isExternalTaskDiscussionId(requestedId)) return null;
    const row = await tx.discussion.findUnique({ where: { id: requestedId }, select: { id: true, anchorV1: true } });
    if (!row || !matchesExternalTaskAnchor(row.anchorV1, input.ref)) return null;
    const context = await resolveDiscussionContextInTx(tx, {
        discussionId: row.id, accountId: input.actorAccountId, authentication: input.authentication,
    });
    return context ? row.id : null;
}

/** Candidate grants narrow before paging; current admission still decides every returned row. */
async function listExactTaskDiscussionInTx(tx: Tx, input: Reader & Readonly<{ anchorTask: TriageEntryRefV1; state?: 'active' | 'archived' }>):
    Promise<DiscussionResult<DiscussionListResponseV1>> {
    const empty = discussionSuccess({ discussions: [], nextCursor: null });
    if (!await isDiscussionCredentialCurrentInTx(tx, { accountId: input.actorAccountId, authentication: input.authentication })) return empty;
    const ref = input.anchorTask;
    if (isInternalTaskReferenceV1(ref)) {
        const admitted = await resolveTaskAnchorInTx(tx, { ...input, ref, includeKey: true, includeAudience: true });
        if (!admitted.ok) return admitted.error === 'team_authentication_required' ? discussionFailure(admitted.error) : empty;
        const discussionId = taskDiscussionId(admitted.value.row.id);
        const taskAdmissions = new Map<string, TaskAnchorAdmission>([[discussionId, admitted]]);
        const context = await resolveDiscussionContextInTx(tx, { discussionId, accountId: input.actorAccountId, authentication: input.authentication,
            includeActorAudience: true, includeDiscussionRow: true, taskAdmissions });
        const discussion = context?.discussionRow;
        if (!context || !discussion || (input.state !== undefined && (discussion.archivedAt !== null) !== (input.state === 'archived'))) return empty;
        const projected = await projectDiscussionForViewerInTx(tx, { context, discussion, viewerAccountId: input.actorAccountId,
            authentication: input.authentication });
        return projected.ok ? discussionSuccess({ discussions: [projected.value], nextCursor: null }) : projected;
    }
    const candidateIds = await findExternalTaskDiscussionCandidateIdsInTx(tx, {
        accountId: input.actorAccountId, ref, state: input.state,
    });
    if (candidateIds.length === 0) return empty;
    const contexts = await resolveDiscussionContextsInTx(tx, {
        discussionIds: candidateIds,
        accountId: input.actorAccountId,
        authentication: input.authentication,
        includeActorAudience: true,
        includeDiscussionRow: true,
    });
    const admitted = candidateIds.flatMap(id => {
        const row = contexts.get(id)?.discussionRow;
        return row && matchesExternalTaskAnchor(row.anchorV1, ref) ? [row] : [];
    });
    if (admitted.length === 0) return empty;
    const projected = await projectDiscussionsForViewerInTx(tx, {
        contexts,
        discussions: admitted,
        viewerAccountId: input.actorAccountId,
        authentication: input.authentication,
    });
    return projected.ok ? discussionSuccess({ discussions: projected.value, nextCursor: null }) : projected;
}

export async function listDiscussions(input: Reader & Readonly<DiscussionListQueryV1 & { includeArchivedExistence?: boolean; includeCurrentDocProposal?: boolean }>): Promise<DiscussionResult<DiscussionListResponseV1>> {
    if (input.anchorTask !== undefined) {
        const anchorTask = input.anchorTask;
        return inReadSnapshot(tx => listExactTaskDiscussionInTx(tx, { ...input, anchorTask }));
    }
    const artifactAnchor: ArtifactAnchorSelection | undefined = input.anchorDocArtifactId !== undefined
        ? { kind: 'doc', artifactId: input.anchorDocArtifactId }
        : input.anchorCanvasArtifactId === undefined ? undefined : { kind: 'canvas', artifactId: input.anchorCanvasArtifactId };
    if ((artifactAnchor || input.producerRunId !== undefined) && !DiscussionListQueryV1Schema.safeParse({
        anchorDocArtifactId: input.anchorDocArtifactId, anchorCanvasArtifactId: input.anchorCanvasArtifactId,
        producerRunId: input.producerRunId, state: input.state,
    }).success) return discussionFailure('discussion_invalid_content');
    const cursor = input.cursor === undefined ? null : decodeDiscussionListCursorV1(input.cursor);
    if (input.cursor !== undefined && !cursor) return discussionFailure('discussion_invalid_content');
    const directOnly = input.scope === 'myWork';
    return inReadSnapshot(async tx => {
        const scope = input.sharedWithTeamId === undefined ? null : await readDiscussionTeamScopedIdsInTx(tx, {
            ...input, sharedWithTeamId: input.sharedWithTeamId,
        });
        if (scope && !scope.ok) return scope;
        let deliveryMutes: ReturnType<typeof readDeliveryMuteScopesInTx> | undefined;
        const readDeliveryMutes = () => deliveryMutes ??= readDeliveryMuteScopesInTx(tx, {
            accountId: input.actorAccountId, receiver: { kind: 'account' },
        });
        const readPage = async (state: DiscussionListQueryV1['state'], take: number,
            initialCursor: typeof cursor, existenceOnly = false): Promise<DiscussionResult<DiscussionListResponseV1>> => {
            const docSourceAdmissions: DiscussionDocSourceAdmissions = new Map();
            const discussions: DiscussionSummaryV1[] = [];
            const anchorKind = discussionJsonText(sql.sql`d.${name('anchorV1')}`, ['kind']);
            const exactSelector = artifactAnchor !== undefined || input.anchorSessionId !== undefined
                || input.publicReviewArtifactId !== undefined
                || input.creationLocalId !== undefined || input.sharedWithTeamId !== undefined;
            const kindPredicate = input.anchorKinds !== undefined
                ? sql.sql`AND ${anchorKind} IN (${sql.join(input.anchorKinds)})`
                : exactSelector ? sql.empty
                    : sql.sql`AND COALESCE(${anchorKind}, '') NOT IN (${sql.join([...DISCUSSION_ITEM_COMMENT_ANCHOR_KINDS_V1])})`;
            const rootProducer = sql.sql`root.${name('producerV1')}`;
            const runProducerPredicate = input.producerRunId === undefined ? sql.empty : sql.sql`AND EXISTS (
                SELECT 1 FROM ${name('DiscussionMessage')} root
                WHERE root.${name('discussionId')} = d.${name('id')} AND root.${name('seq')} = 1
                    AND ${discussionJsonText(rootProducer, ['kind'])} = 'workflow'
                    AND ${discussionJsonText(rootProducer, ['runId'])} = ${input.producerRunId}
            )`;
            const usesJsonWindow = artifactAnchor !== undefined || input.anchorKinds !== undefined || !exactSelector;
            let frontier = initialCursor;
            // Access may disappear between candidate discovery and read. Continue
            // keyset traversal rather than making a denied row hide later results.
            for (;;) {
                // A public link opens its review Discussion before anyone writes. It has no
                // latest message to summarize, so it joins the list with its first comment.
                // SQLite's Prisma connector has no JSON-path filter. Narrow the
                // bounded candidate window before reading full rows or admitting content.
                const position = frontier ? discussionSqlTimestamp(new Date(frontier.at)) : sql.empty;
                const toRawTimestampMs = (value: Date | bigint | number | string): number => (
                    value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : Number(value)
                );
                const readJsonWindow = (candidateIds?: readonly string[]) => tx.$queryRaw<{ id: string; lastMessageAt: Date | bigint | number | string }[]>(sql.sql`
                    SELECT d.${name('id')} AS id, d.${name('lastMessageAt')} AS ${name('lastMessageAt')} FROM ${name('Discussion')} d
                    WHERE ${candidateIds ? sql.sql`d.${name('id')} IN (${sql.join([...candidateIds])})`
                        : input.creationLocalId ? sql.sql`d.${name('createdByAccountId')} = ${input.actorAccountId}`
                            : artifactAnchor ? sql.sql`d.${name('anchorArtifactId')} = ${artifactAnchor.artifactId}`
                            : discussionCandidateSql(input.actorAccountId, input.anchorKinds?.includes('task') === true, directOnly)}
                        AND d.${name('archivedAt')} ${state === 'archived' ? sql.sql`IS NOT NULL` : sql.sql`IS NULL`}
                        AND d.${name('messageSeq')} > 0
                        ${kindPredicate}
                        ${artifactAnchor === undefined ? sql.empty : sql.sql`AND ${anchorKind} = ${artifactAnchor.kind}`}
                        ${runProducerPredicate}
                        ${input.anchorSessionId ? sql.sql`AND d.${name('anchorSessionId')} = ${input.anchorSessionId}` : sql.empty}
                        ${input.publicReviewArtifactId ? sql.sql`AND d.${name('ownerAccountId')} = ${input.actorAccountId} AND d.${name('publicReviewArtifactId')} = ${input.publicReviewArtifactId}` : sql.empty}
                        ${input.creationLocalId ? sql.sql`AND d.${name('createdByAccountId')} = ${input.actorAccountId} AND d.${name('creationLocalId')} = ${input.creationLocalId}` : sql.empty}
                        ${frontier ? sql.sql`AND (d.${name('lastMessageAt')} < ${position} OR (d.${name('lastMessageAt')} = ${position} AND d.${name('id')} < ${frontier.id}))` : sql.empty}
                    ORDER BY d.${name('lastMessageAt')} DESC, d.${name('id')} DESC LIMIT ${take + 1}`);
                let window: Awaited<ReturnType<typeof readJsonWindow>> = [];
                if (usesJsonWindow) {
                    if (scope?.ok) {
                        for (const ids of portableQueryChunks({ values: scope.resourceIds, bindingsPerValue: 1,
                            fixedBindings: take + 1 + (input.anchorKinds?.length ?? DISCUSSION_ITEM_COMMENT_ANCHOR_KINDS_V1.length) + 16 })) {
                            window = await readJsonWindow([...ids, ...window.map(row => row.id)]);
                        }
                    } else window = await readJsonWindow();
                } else {
                    const readWindow = (candidateIds?: readonly string[]) => tx.discussion.findMany({
                        where: {
                            AND: [candidateIds ? { id: { in: [...candidateIds] } } : input.creationLocalId === undefined ? discussionCandidateWhere(input.actorAccountId) : {},
                                ...(frontier ? [buildDiscussionListCursorPredicate(frontier)] : [])],
                            archivedAt: state === 'archived' ? { not: null } : null,
                            messageSeq: { gt: 0 },
                            ...(input.anchorSessionId ? { anchorSessionId: input.anchorSessionId } : {}),
                            ...(input.publicReviewArtifactId ? { ownerAccountId: input.actorAccountId, publicReviewArtifactId: input.publicReviewArtifactId } : {}),
                            ...(input.creationLocalId ? { createdByAccountId: input.actorAccountId, creationLocalId: input.creationLocalId } : {}),
                        }, select: { id: true, lastMessageAt: true }, orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }], take: take + 1,
                    });
                    if (scope?.ok) {
                        // The next window merges each identity chunk with the current
                        // leading window. Its bind budget includes both that window
                        // and the optional Doc/cursor filters; valid large Teams page
                        // without exceeding SQLite's portable parameter boundary.
                        for (const ids of portableQueryChunks({ values: scope.resourceIds, bindingsPerValue: 1,
                            fixedBindings: take + 1 + 12 })) {
                            window = await readWindow([...ids, ...window.map(row => row.id)]);
                        }
                    } else window = await readWindow();
                }
                if (window.length === 0) return discussionSuccess({ discussions, nextCursor: null });
                const contexts = await resolveDiscussionContextsInTx(tx, {
                    discussionIds: window.map(row => row.id),
                    accountId: input.actorAccountId,
                    authentication: input.authentication,
                    includeActorAudience: !existenceOnly,
                    includeDiscussionRow: !existenceOnly,
                    ...(input.sharedWithTeamId === undefined ? {} : { qualifiedTeamIds: new Set([input.sharedWithTeamId]) }),
                });
                // Presence is only requested for non-Artifact lists. Their windows
                // already apply the anchor and archive filters, so admission is enough.
                if (existenceOnly && contexts.size > 0) {
                    return discussionSuccess({ discussions, nextCursor: null, hasArchived: true });
                }
                const admitted = window.flatMap(entry => {
                    const row = contexts.get(entry.id)?.discussionRow;
                    if (!row) return [];
                    if (!artifactAnchor) return [row];
                    const anchor = DiscussionAnchorV1Schema.safeParse(row.anchorV1);
                    if ((artifactAnchor.kind === 'doc' && row.archivedAt !== null) || !anchor.success) return [];
                    const value = anchor.data;
                    if (value.kind !== artifactAnchor.kind) return [];
                    const candidate = value.kind === 'doc' ? value.doc : value.canvas;
                    return candidate.ref.artifactId === artifactAnchor.artifactId ? [row] : [];
                });
                const selected = admitted.slice(0, take - discussions.length);
                if (selected.length > 0) {
                    const projected = await projectDiscussionsForViewerInTx(tx, { contexts, discussions: selected, docSourceAdmissions,
                        viewerAccountId: input.actorAccountId, authentication: input.authentication, artifactAnchor,
                        includeCurrentDocProposal: input.includeCurrentDocProposal, filterLatestByDeliveryMute: directOnly, readDeliveryMutes });
                    if (!projected.ok) return projected;
                    discussions.push(...projected.value.map(row => scope?.ok
                        ? { ...row, sharedWithTeamScope: scope.shareScopes.get(row.id) } : row));
                }
                const lastSelected = selected[selected.length - 1];
                if (lastSelected) frontier = { v: 1, at: lastSelected.lastMessageAt.getTime(), id: lastSelected.id };
                if (admitted.length > selected.length) return discussionSuccess({ discussions, nextCursor: frontier ? encodeDiscussionListCursorV1(frontier) : null });
                const lastEntry = window[window.length - 1]!;
                const lastRow = contexts.get(lastEntry.id)?.discussionRow;
                frontier = { v: 1, at: lastRow ? lastRow.lastMessageAt.getTime() : toRawTimestampMs(lastEntry.lastMessageAt), id: lastEntry.id };
                if (window.length <= take) return discussionSuccess({ discussions, nextCursor: null });
            }
        };
        const page = await readPage(input.state, pageSize(input.limit), cursor);
        if (!page.ok || !input.includeArchivedExistence || cursor || input.state === 'archived'
            || artifactAnchor !== undefined || input.creationLocalId !== undefined) return page;
        const archived = await readPage('archived', 1, null, true);
        return archived.ok ? discussionSuccess({ ...page.value, hasArchived: archived.value.hasArchived === true }) : archived;
    });
}

/** Exact reads never confirm identity to an unauthorized principal. */
function readSummaryContextsInTx(tx: Tx, input: Reader, discussionIds: readonly string[], refusals: Map<string, DiscussionFailure>) {
    return resolveDiscussionContextsInTx(tx, { discussionIds, accountId: input.actorAccountId,
        authentication: input.authentication, includeActorAudience: true, includeDiscussionRow: true, refusals });
}

/** Read exact summaries under the same access admission as a Discussion detail read. */
export async function readDiscussionSummaries(input: Reader & Readonly<{ discussionIds: readonly string[] }>):
    Promise<DiscussionResult<DiscussionReadBatchResponseV1>> {
    return inReadSnapshot(async tx => {
        const summaries: DiscussionSummaryV1[] = [];
        const refusals = new Map<string, DiscussionFailure>();
        for (const ids of portableQueryChunks({ values: [...new Set(input.discussionIds)], bindingsPerValue: 1 })) {
            const contexts = await readSummaryContextsInTx(tx, input, ids, refusals);
            const discussions = [...contexts.values()].flatMap(context => context.discussionRow ? [context.discussionRow] : []);
            if (discussions.length === 0) continue;
            const projected = await projectDiscussionsForViewerInTx(tx, { contexts, discussions,
                viewerAccountId: input.actorAccountId, authentication: input.authentication });
            if (!projected.ok) return projected;
            summaries.push(...projected.value);
        }
        return discussionSuccess({ discussions: summaries, ...(refusals.size === 0 ? {} : {
            refusals: [...refusals].map(([discussionId, { ok: _ok, ...refusal }]) => ({ discussionId, ...refusal })),
        }) });
    });
}

export async function getDiscussion(input: Reader & Readonly<{ discussionId: string; includeReviewedArtifact?: boolean }>): Promise<DiscussionResult<DiscussionReviewedArtifactResponseV1>> {
    return inReadSnapshot(async tx => {
        const refusals = new Map<string, DiscussionFailure>();
        const contexts = await readSummaryContextsInTx(tx, input, [input.discussionId], refusals);
        const context = contexts.get(input.discussionId);
        if (!context) return refusals.get(input.discussionId) ?? discussionFailure('discussion_not_found');
        const discussion = context.discussionRow;
        if (!discussion) return discussionFailure('discussion_not_found');
        const recipientKeyPreparationRequired = context.storageMode === 'e2ee' && context.keyReadiness
            ? (await readDiscussionsRequiringRecipientKeyPreparationInTx(tx, contexts)).has(discussion.id)
            : undefined;
        const projected = await projectDiscussionForViewerInTx(tx, { context, discussion,
            viewerAccountId: input.actorAccountId, authentication: input.authentication });
        if (!projected.ok) return projected;
        const publicReviewHasGuestReaders = projected.value.publicReviewLinkV1 !== undefined
            ? projected.value.publicReviewLinkV1 !== null
            : discussion.publicReviewArtifactId !== null && (await readOwnedReviewDiscussionLinksInTx(tx, {
                accountId: discussion.ownerAccountId, discussionIds: [discussion.id],
            })).has(discussion.id);
        return discussionSuccess({
            discussion: { ...projected.value, publicReviewHasGuestReaders,
                ...(recipientKeyPreparationRequired === undefined ? {} : { recipientKeyPreparationRequired }) },
            // The projection above names a link, or null, only to the review's owner.
            ...(input.includeReviewedArtifact && projected.value.publicReviewLinkV1 !== undefined && discussion.publicReviewArtifactId !== null
                ? { publicReviewArtifactId: discussion.publicReviewArtifactId } : {}),
        });
    });
}

/** Exact and ordered cursor-neutral reads apply the sequence ceiling before disclosure. */
export async function readDiscussionMessages(input: Reader & Readonly<{
    discussionId: string; beforeSeq?: number; afterSeq?: number; throughSeq?: number; limit?: number;
    messageId?: string; localId?: string; includeKeyContext?: boolean; includeReactions?: boolean;
}>): Promise<DiscussionResult<DiscussionMessagesResponseV1>> {
    if (!isDiscussionMessagesSelectionValidV1(input)) return discussionFailure('discussion_invalid_content');
    return inReadSnapshot(async tx => {
        const refusals = new Map<string, DiscussionFailure>();
        const context = await resolveDiscussionContextInTx(tx, { discussionId: input.discussionId, accountId: input.actorAccountId,
            authentication: input.authentication, includeActorAudience: true, includeDiscussionRow: true, refusals });
        if (!context) return refusals.get(input.discussionId) ?? discussionFailure('discussion_not_found');
        const discussion = context.discussionRow;
        if (!discussion) return discussionFailure('discussion_not_found');
        const selection = input.messageId !== undefined ? { messageId: input.messageId }
            : input.localId !== undefined ? { localId: input.localId } : null;
        if (selection) {
            const selected = await readSelectedDiscussionMessageInTx(tx, { ...selection, context,
                actorAccountId: input.actorAccountId, authentication: input.authentication, discussionId: discussion.id,
                ...(input.throughSeq === undefined ? {} : { throughSeq: input.throughSeq }) });
            if (!selected.ok) return selected;
            const messages = selected.value ? [selected.value.message] : [];
            return discussionSuccess({ messages: input.includeReactions ? (await projectDiscussionPageReactionsInTx(tx, [{ discussion, messages }], input.actorAccountId)).get(discussion.id)! : messages, hasMoreOlder: false,
                messageSeq: input.throughSeq === undefined ? discussion.messageSeq : Math.min(discussion.messageSeq, input.throughSeq),
                ...(input.includeKeyContext && input.messageId !== undefined && selected.value
                    ? { keyContext: discussionMessageKeyContext(context) } : {}),
            });
        }
        const ascending = input.afterSeq !== undefined;
        const take = pageSize(input.limit);
        const messages: DiscussionMessageV1[] = [];
        let frontier = input.afterSeq ?? input.beforeSeq;
        // On descending pages, fetching remaining + 1 determines hasMoreOlder without a
        // trailing findFirst whenever no row in the page was withheld.
        let knownHasMoreOlder: boolean | undefined = ascending ? undefined : false;
        // Withheld Doc rows must not consume a visible slot or strand the caller
        // on an empty page before independently authorized conversation history.
        while (messages.length < take) {
            const remaining = take - messages.length;
            const rows = await tx.discussionMessage.findMany({
                where: { discussionId: discussion.id, seq: {
                    ...(frontier === undefined ? {} : ascending ? { gt: frontier } : { lt: frontier }),
                    ...(input.throughSeq === undefined ? {} : { lte: input.throughSeq }),
                } }, select: DISCUSSION_MESSAGE_SELECT, orderBy: { seq: ascending ? 'asc' : 'desc' },
                take: ascending ? remaining : remaining + 1,
            });
            if (rows.length === 0) break;
            const hasExtraOlderRow = !ascending && rows.length > remaining;
            const batch = hasExtraOlderRow ? rows.slice(0, remaining) : rows;
            const projected = await projectReadableMessagesInTx(tx, { ...input, context, rows: batch, discussion, unavailableDocSources: 'omit' });
            if (!projected.ok) return projected;
            messages.push(...projected.value.messages);
            if (projected.value.messages.length < batch.length) {
                knownHasMoreOlder = undefined;
            } else if (knownHasMoreOlder !== undefined) {
                knownHasMoreOlder = hasExtraOlderRow;
            }
            frontier = batch[batch.length - 1]!.seq;
            if (batch.length < remaining) break;
        }
        const ordered = ascending ? messages : messages.reverse();
        const first = ordered[0];
        const hasMoreOlder = first !== undefined && (knownHasMoreOlder !== undefined
            ? knownHasMoreOlder
            : await tx.discussionMessage.findFirst({
                where: { discussionId: discussion.id, seq: { lt: first.seq } }, select: { id: true },
            }) !== null);
        return discussionSuccess({ messages: input.includeReactions ? (await projectDiscussionPageReactionsInTx(tx, [{ discussion, messages: ordered }], input.actorAccountId)).get(discussion.id)! : ordered,
            hasMoreOlder, messageSeq: input.throughSeq === undefined ? discussion.messageSeq : Math.min(discussion.messageSeq, input.throughSeq),
            ...(input.includeKeyContext && first ? { keyContext: discussionMessageKeyContext(context) } : {}),
        });
    });
}

export function projectDiscussionReactionFacts(input: Parameters<typeof projectPublicShareReviewReactions>[0]) {
    const { reactions } = projectPublicShareReviewReactions(input);
    return reactions?.map(({ mine: _mine, ...fact }) => fact);
}

async function projectDiscussionPageReactionsInTx(tx: Tx, groups: readonly Readonly<{
    discussion: DiscussionRow; messages: readonly DiscussionMessageV1[];
}>[], accountId: string) {
    const messageIds = groups.flatMap(({ messages }) => messages.map(message => message.id));
    const reviewMessageIds = groups.flatMap(({ discussion, messages }) =>
        discussion.publicReviewArtifactId !== null ? messages.map(message => message.id) : []);
    const [accountFacts, guestFacts] = await Promise.all([
        readMessageReactionsForTargetsInTx(tx, 'discussion_message', messageIds),
        readPublicShareGuestReactionsForTargetsInTx(tx, reviewMessageIds, { ownedArtifactReviewAccountId: accountId }),
    ]);
    return new Map(groups.map(({ discussion, messages }) => [discussion.id, messages.map(message => {
        const reactions = projectDiscussionReactionFacts({
            accountFacts: accountFacts.get(message.id), guestFacts: guestFacts.get(message.id), contentKind: message.content.t,
        });
        return reactions ? { ...message, reactions } : message;
    })]));
}
