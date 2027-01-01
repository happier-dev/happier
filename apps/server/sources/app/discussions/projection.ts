import { isFollowDeliveryMutedV1, type FollowDeliveryMuteScopeV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { readAccountDeliveryMuteScopesInTx, readDeliveryMuteScopesInTx, type AccountDeliveryMuteScopes } from '@/app/session/follow/sessionDeliveryMuteService';
import { DISCUSSION_RECENT_AUTHOR_AVATAR_STACK_V1, DiscussionRoundOutcomeV1StoredSchema, DocEditProposalDispositionV1Schema, type DiscussionCapabilitiesV1, type DiscussionMessageV1, type DiscussionPublicReviewLinkV1, type DiscussionSummaryV1 } from '@happier-dev/protocol/discussions/models';
import { DiscussionMessageContentV1Schema, DiscussionProducerV1StoredSchema, DiscussionTitleV1Schema } from '@happier-dev/protocol/discussions/content';
import { StoredDiscussionMessageAddressingSchema } from './discussionMessageAddressingStorage';
import { StrictSessionStoredMessageContentEnvelopeSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { type SessionMessageAccountActorV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';

import { resolveDiscussionAudiencesInTx, type DiscussionContext } from './access';
import { DiscussionAnchorV1Schema, DiscussionReplyTargetV1Schema } from '@happier-dev/protocol/discussions/replyTargets';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { getDbProviderFromEnv, prismaRuntime as sql } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { discussionJsonText, discussionSqlName as name } from './readSql';
import type { Tx } from "@/storage/inTx";
import type { Prisma } from '@prisma/client';
import { projectAuthenticatedAccountActorsById } from '@/app/session/messages/projectSessionMessageAccountActors';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { discussionFailure, discussionSuccess, type DiscussionResult } from './serviceTypes';
import type { DiscussionRow } from './discussionRow';

export { DISCUSSION_SELECT, type DiscussionRow } from './discussionRow';

export type DiscussionStoredContentFailure =
    | "discussion_encryption_mode_mismatch"
    | "discussion_invalid_content";

/**
 * Validates an opaque persisted envelope before any caller can receive it.
 *
 * The resource mode, admitted against its owner's Account mode, is authoritative. A structurally valid envelope
 * of the opposite mode is therefore a typed consistency failure, while an
 * envelope that is not part of the strict wire union is invalid content. The
 * message admission carries its parsed envelope into projections in the same
 * transaction.
 */
export function validateDiscussionStoredContent(
    value: unknown,
    storageMode: "plain" | "e2ee",
    semanticKind: "title" | "message",
): DiscussionStoredContentFailure | null {
    const admitted = admitDiscussionStoredContent(value, storageMode, semanticKind);
    return admitted.ok ? null : admitted.error;
}

export function admitDiscussionStoredContent(
    value: unknown,
    storageMode: 'plain' | 'e2ee',
    semanticKind: 'title' | 'message',
): Readonly<{ ok: true; value: DiscussionMessageV1['content'] }> | Readonly<{ ok: false; error: DiscussionStoredContentFailure }> {
    const parsed = createStoredReadSchema(StrictSessionStoredMessageContentEnvelopeSchema).safeParse(value);
    if (!parsed.success) return { ok: false, error: 'discussion_invalid_content' };
    const expectedKind = storageMode === "e2ee" ? "encrypted" : "plain";
    if (parsed.data.t !== expectedKind) return { ok: false, error: 'discussion_encryption_mode_mismatch' };
    if (parsed.data.t === "plain") {
        const semanticSchema = semanticKind === "title"
            ? DiscussionTitleV1Schema
            : DiscussionMessageContentV1Schema;
        if (!createStoredReadSchema(semanticSchema).safeParse(parsed.data.v).success) {
            return { ok: false, error: 'discussion_invalid_content' };
        }
    }
    return { ok: true, value: parsed.data };
}

export const DISCUSSION_MESSAGE_SELECT = {
    id: true,
    discussionId: true,
    localId: true,
    seq: true,
    authorAccountId: true,
    producerV1: true,
    replyTargetV1: true,
    addressingV1: true,
    docEditProposalDispositionV1: true,
    content: true,
    createdAt: true,
    mentions: { select: { accountId: true }, orderBy: { accountId: "asc" } },
    attachments: { where: { removedByAccountId: { not: null } }, select: { blobId: true, removedByAccountId: true } },
} as const;

export type DiscussionMessageRow = Readonly<{
    id: string;
    discussionId: string;
    localId: string;
    seq: number;
    authorAccountId: string | null;
    producerV1: unknown;
    replyTargetV1: unknown;
    addressingV1?: unknown;
    docEditProposalDispositionV1?: unknown;
    content: unknown;
    createdAt: Date;
    mentions: readonly Readonly<{ accountId: string }>[];
    attachments?: readonly Readonly<{ blobId: string; removedByAccountId: string | null }>[];
}>;

export type AdmittedDiscussionMessageRow = Omit<DiscussionMessageRow,
    'content' | 'producerV1' | 'replyTargetV1' | 'addressingV1' | 'docEditProposalDispositionV1'> & Readonly<{
    content: DiscussionMessageV1['content'];
    producerV1: DiscussionMessageV1['producerV1'];
    replyTargetV1: NonNullable<DiscussionMessageV1['replyTarget']> | null;
    addressingV1: DiscussionMessageV1['addressingV1'];
    docEditProposalDispositionV1: DiscussionMessageV1['docEditProposalDispositionV1'];
}>;

/** Admit storage once; every downstream actor/content projection consumes these validated fields. */
export function admitDiscussionStoredMessage(row: DiscussionMessageRow, storageMode: 'plain' | 'e2ee',
    admissions?: Map<string, AdmittedDiscussionMessageRow>):
    DiscussionResult<AdmittedDiscussionMessageRow> {
    // Shared only within one response's read snapshot, never across access checks or reads.
    const admitted = admissions?.get(row.id);
    if (admitted) return discussionSuccess(admitted);
    const content = admitDiscussionStoredContent(row.content, storageMode, 'message');
    if (!content.ok) return content;
    const disposition = row.docEditProposalDispositionV1 == null ? null : DocEditProposalDispositionV1Schema.safeParse(row.docEditProposalDispositionV1);
    if (disposition && !disposition.success) return discussionFailure('discussion_invalid_content');
    const reply = row.replyTargetV1 == null ? null : DiscussionReplyTargetV1Schema.safeParse(row.replyTargetV1);
    if (reply && !reply.success) return discussionFailure('discussion_invalid_content');
    const addressing = row.addressingV1 == null ? null : StoredDiscussionMessageAddressingSchema.safeParse(row.addressingV1);
    if (addressing && (!addressing.success || addressing.data.throughSeq !== row.seq)) return discussionFailure('discussion_invalid_content');

    const producer = row.producerV1 == null ? null : admitDiscussionStoredProducer(row.producerV1);
    if (producer && !producer.success) return discussionFailure('discussion_invalid_content');
    const value: AdmittedDiscussionMessageRow = { ...row, content: content.value, producerV1: producer?.data ?? null,
        replyTargetV1: reply?.data ?? null, addressingV1: addressing ? {
            throughSeq: addressing.data.throughSeq, participantSessionIds: addressing.data.participantSessionIds,
            ...(addressing.data.watcherSessionIds ? { watcherSessionIds: addressing.data.watcherSessionIds } : {}),
        } : null,
        docEditProposalDispositionV1: disposition?.data };
    admissions?.set(row.id, value);
    return discussionSuccess(value);
}

function readEnvelope(value: unknown) {
    return createStoredReadSchema(StrictSessionStoredMessageContentEnvelopeSchema).parse(value);
}

function admitDiscussionStoredProducer(value: unknown) {
    return DiscussionProducerV1StoredSchema.safeParse(value);
}

export type DiscussionAccountActorSubject = Readonly<{ discussionId: string; accountId: string; serverId?: string }>;
export type DiscussionMessageActors = Readonly<{
    accountActor: SessionMessageAccountActorV1 | null;
    requesterAccountActor: SessionMessageAccountActorV1 | null;
}>;

function addDiscussionAccountActorSubject(bucket: Map<string, DiscussionAccountActorSubject>, subject: DiscussionAccountActorSubject): void {
    const existing = bucket.get(subject.accountId);
    if (subject.serverId !== undefined && existing && existing.serverId === undefined) return;
    bucket.set(subject.accountId, subject);
}

/** One sanitized, batched projection for admitted message rows and their explicit roster. */
export async function projectDiscussionAccountActorsInTx(tx: Tx, rows: readonly AdmittedDiscussionMessageRow[], participants: readonly DiscussionAccountActorSubject[] = [],
    admittedAudiences?: ReadonlyMap<string, readonly string[]>): Promise<{
    messages: DiscussionMessageActors[];
    participants: (SessionMessageAccountActorV1 | null)[];
}> {
    const discussionIds = [...new Set([...rows.map(row => row.discussionId), ...participants.map(participant => participant.discussionId)])];
    const missingDiscussionIds = discussionIds.filter(discussionId => !admittedAudiences?.has(discussionId));
    const loadedAudiences = await resolveDiscussionAudiencesInTx(tx, missingDiscussionIds);
    const audiences = new Map<string, readonly string[]>([...(admittedAudiences ?? []), ...loadedAudiences]);
    const audienceByDiscussionId = new Map([...audiences].map(([discussionId, accountIds]) => [discussionId, new Set(accountIds)]));
    const accessibility = (discussionId: string, accountId: string | null | undefined): SessionMessageAccountActorV1['accessibility'] =>
        accountId && audienceByDiscussionId.get(discussionId)?.has(accountId) ? 'current' : 'former';
    const requesters = rows.map(row => {
        const producer = row.producerV1;
        return producer?.kind === 'agent' ? producer.actionRequestAttributionV1?.requester : undefined;
    });
    const home = requesters.some(requester => requester != null) || participants.some(participant => participant.serverId !== undefined)
        ? await readCurrentServerIdentityId(undefined, tx) : null;
    // A matching Account id on another Home is not this Home's person.
    const requesterIds = requesters.map(requester => home && requester?.serverId === home ? requester.accountId : null);
    const participantIds = participants.map(participant => participant.serverId === undefined || participant.serverId === home
        ? participant.accountId : null);
    const actors = await projectAuthenticatedAccountActorsById(tx, [
        ...rows.map(row => row.authorAccountId), ...requesterIds, ...participantIds,
    ], [
        ...rows.map(row => accessibility(row.discussionId, row.authorAccountId)),
        ...rows.map((row, index) => accessibility(row.discussionId, requesterIds[index])),
        ...participants.map((participant, index) => accessibility(participant.discussionId, participantIds[index])),
    ]);
    return {
        messages: rows.map((_, index) => ({ accountActor: actors[index] ?? null, requesterAccountActor: actors[rows.length + index] ?? null })),
        participants: actors.slice(rows.length * 2),
    };
}

/** Reactor identities are only needed by the demanded grant roster, not previews or message pages. */
export async function loadDiscussionReactionActorIdsInTx(tx: Tx, discussionId: string): Promise<string[]> {
    const rows = await tx.$queryRaw<{ actorId: string }[]>(sql.sql`
        SELECT DISTINCT r.${name('actorId')} AS ${name('actorId')}
        FROM ${name('DiscussionMessage')} m
        JOIN ${name('MessageReaction')} r ON r.${name('targetId')} = m.${name('id')}
            AND r.${name('targetKind')} = ${'discussion_message'}
        WHERE m.${name('discussionId')} = ${discussionId}`);
    return rows.map(({ actorId }) => actorId);
}

/**
 * Known actors use server-written authorship and canonically admitted producers inside the viewer's admitted Discussion;
 * message-content validity does not gate authorship, so this owner never reads historical bodies or ciphertext.
 */
export async function loadDiscussionKnownAccountActorFactsInTx(tx: Tx, discussionIds: readonly string[],
    messageAdmissions?: ReadonlyMap<string, AdmittedDiscussionMessageRow>): Promise<Readonly<{
    subjectsByDiscussion: ReadonlyMap<string, readonly DiscussionAccountActorSubject[]>;
    recentAuthorAccountIdsByDiscussion: ReadonlyMap<string, readonly string[]>;
}>> {
    const subjectBuckets = new Map(discussionIds.map(discussionId => [discussionId, new Map<string, DiscussionAccountActorSubject>()]));
    const recentAuthors = new Map(discussionIds.map(discussionId => [discussionId, new Map<string, number>()]));
    if (discussionIds.length === 0) return { subjectsByDiscussion: new Map(), recentAuthorAccountIdsByDiscussion: new Map() };
    const producer = sql.sql`m.${name('producerV1')}`;
    const authorGroups = await tx.discussionMessage.groupBy({
        by: ['discussionId', 'authorAccountId'],
        where: { discussionId: { in: [...discussionIds] }, NOT: { authorAccountId: null } },
        _max: { seq: true },
    });
    // This path is only a candidate filter. Stored producer admission still owns attribution validity.
    const producerRows = await tx.$queryRaw<Pick<DiscussionMessageRow, 'id' | 'discussionId' | 'producerV1'>[]>(sql.sql`
        SELECT m.${name('id')}, m.${name('discussionId')}, ${producer}
        FROM ${name('DiscussionMessage')} m
        WHERE m.${name('discussionId')} IN (${sql.join(discussionIds)})
            AND ${discussionJsonText(producer, ['kind'])} = 'agent'
            AND ${discussionJsonText(producer, ['actionRequestAttributionV1', 'requester', 'accountId'])} IS NOT NULL`);
    for (const group of authorGroups) {
        if (group.authorAccountId === null) continue;
        const subjects = subjectBuckets.get(group.discussionId);
        const authors = recentAuthors.get(group.discussionId);
        if (!subjects || !authors) continue;
        addDiscussionAccountActorSubject(subjects, { discussionId: group.discussionId, accountId: group.authorAccountId });
        authors.set(group.authorAccountId, group._max.seq ?? 0);
    }
    for (const row of producerRows) {
        const subjects = subjectBuckets.get(row.discussionId);
        if (!subjects) continue;
        const admitted = messageAdmissions?.get(row.id);
        const parsed = admitted || row.producerV1 == null ? undefined : admitDiscussionStoredProducer(row.producerV1);
        const producer = admitted ? admitted.producerV1 : parsed?.success ? parsed.data : null;
        const requester = producer?.kind === 'agent' ? producer.actionRequestAttributionV1?.requester : undefined;
        if (requester) addDiscussionAccountActorSubject(subjects, {
            discussionId: row.discussionId, accountId: requester.accountId, serverId: requester.serverId,
        });
    }
    return {
        subjectsByDiscussion: new Map([...subjectBuckets].map(([discussionId, subjects]) => [discussionId, [...subjects.values()]])),
        recentAuthorAccountIdsByDiscussion: new Map([...recentAuthors].map(([discussionId, authors]) => [discussionId,
            [...authors].sort((left, right) => right[1] - left[1]).slice(0, DISCUSSION_RECENT_AUTHOR_AVATAR_STACK_V1).map(([accountId]) => accountId)])),
    };
}

/**
 * Effective, server-evaluated discussion capabilities.
 *
 * Capabilities project the shared resource grant and current key readiness;
 * they are not a second ACL or inherited source-Session permissions.
 */
export function projectDiscussionCapabilitiesV1(params: Readonly<{
    access: DiscussionContext['access'];
    discussionArchived: boolean;
    keyReadiness?: boolean;
    inheritedAudience?: boolean;
    /** Reads the comments of an item they can open; leaving the thread alone would change nothing. */
    throughItem?: boolean;
}>): DiscussionCapabilitiesV1 {
    const canSubmit = params.access.level !== 'view' && params.keyReadiness !== false;
    const canManage = params.access.level === 'owner' || params.access.level === 'admin';
    return {
        postMessages: canSubmit && !params.discussionArchived,
        rename: canManage && !params.discussionArchived,
        archive: canManage && !params.discussionArchived,
        restore: canManage && params.discussionArchived,
        askAgent: canSubmit && !params.discussionArchived,
        sendToSession: canSubmit && !params.discussionArchived,
        manageAccess: canManage && !params.inheritedAudience,
        leave: params.access.level !== 'owner' && !params.inheritedAudience && !params.throughItem,
    };
}

/**
 * A client-chosen local request identity is projected only back to its author. The one that started a comment thread
 * also goes to the thread's readers: with it their devices check that the thread was started on this Document.
 */
export function projectDiscussionMessageV1(
    row: AdmittedDiscussionMessageRow,
    viewerAccountId: string,
    accountActor: SessionMessageAccountActorV1 | null,
    requesterAccountActor: SessionMessageAccountActorV1 | null = null,
): DiscussionMessageV1 {
    const removedAttachments = row.attachments?.flatMap(({ blobId, removedByAccountId }) =>
        removedByAccountId === null ? [] : [{ blobId, removedByAccountId }]);
    return {
        id: row.id,
        discussionId: row.discussionId,
        localId: row.authorAccountId === viewerAccountId ? row.localId : null,
        seq: row.seq,
        authorAccountId: row.authorAccountId,
        accountActor,
        requesterAccountActor,
        producerV1: row.producerV1,
        ...(row.replyTargetV1 == null ? {} : { replyTarget: row.replyTargetV1 }),
        content: row.content,
        mentionedAccountIds: row.mentions.map((mention) => mention.accountId),
        ...(removedAttachments?.length ? { removedAttachments } : {}),
        addressingV1: row.addressingV1 ?? null,
        ...(row.docEditProposalDispositionV1 == null ? {} : { docEditProposalDispositionV1: row.docEditProposalDispositionV1 }),
        createdAt: row.createdAt.getTime(),
    };
}

export type DiscussionViewerFacts = Readonly<{
    lastReadSeq: number | null;
    unreadCount: number;
    unreadMentionCount: number;
    recentAuthorAccountIds: readonly string[];
    participantAccountSubjects: readonly DiscussionAccountActorSubject[];
    participantSessionIds: readonly string[];
    latestMessage: DiscussionMessageRow;
    firstMessage?: DiscussionMessageRow;
    newestOpenCanvasProposal?: DiscussionMessageRow;
    latestMessageMuted: boolean;
}>;

/**
 * Loads every viewer-dependent summary fact for one page of discussions.
 *
 * All of it is derived, never stored: unread comes from the viewer's private
 * cursor, mentions from the sparse attention rows, and recent authors from the
 * actual message authors. Roster display reads the explicit grants and active
 * Session bindings; there is no separate summary or human-membership store.
 */
export async function loadDiscussionViewerFactsInTx(tx: Tx, params: Readonly<{
    viewerAccountId: string;
    discussions: readonly DiscussionRow[];
    tracked: boolean;
    includeFirstMessage?: boolean;
    includeNewestOpenCanvasProposal?: boolean;
    filterLatestByDeliveryMute?: boolean;
    readDeliveryMutes?: () => Promise<readonly FollowDeliveryMuteScopeV1[] | null>;
    messages?: readonly DiscussionMessageRow[];
    messageAdmissions?: ReadonlyMap<string, AdmittedDiscussionMessageRow>;
    // Complete private cursor rows for these Discussions in this read snapshot.
    readCursors?: readonly DiscussionCursorRow[];
    contexts?: ReadonlyMap<string, Pick<DiscussionContext, 'explicitGrantFacts'>>;
}>): Promise<ReadonlyMap<string, DiscussionViewerFacts>> {
    const facts = new Map<string, DiscussionViewerFacts>();
    if (params.discussions.length === 0) return facts;
    const discussionIds = params.discussions.map((discussion) => discussion.id);

    const newestOpenSeqByDiscussion = new Map<string, number>();
    if (params.includeNewestOpenCanvasProposal) {
        const activeIds = params.discussions.filter(row => row.archivedAt === null).map(row => row.id);
        if (activeIds.length) {
            const newest = await tx.discussionMessage.groupBy({ by: ['discussionId'],
                where: { discussionId: { in: activeIds }, docEditProposalDispositionV1: { equals: { state: 'open' } } },
                _max: { seq: true } });
            for (const row of newest) if (row._max.seq !== null) newestOpenSeqByDiscussion.set(row.discussionId, row._max.seq);
        }
    }

    // Attention already holds some exact rows in this snapshot. Reuse them;
    // fetch only missing tuples, never the same message twice.
    const required = params.discussions.flatMap(discussion => {
        const sequences = new Set([discussion.messageSeq]);
        if (params.includeFirstMessage) sequences.add(1);
        const newestOpen = newestOpenSeqByDiscussion.get(discussion.id);
        if (newestOpen !== undefined) sequences.add(newestOpen);
        return [...sequences].map(seq => ({ discussionId: discussion.id, seq }));
    });
    const supplied = new Map((params.messages ?? []).map(row => [JSON.stringify([row.discussionId, row.seq]), row]));
    const summaryMessages: DiscussionMessageRow[] = [];
    const missing = required.filter(tuple => {
        const row = supplied.get(JSON.stringify([tuple.discussionId, tuple.seq]));
        if (row) summaryMessages.push(row);
        return row === undefined;
    });

    // Collective grants do not disclose membership. Add direct grants in the
    // snapshot's roster order, including a complete empty set from admission.
    const missingGrantFacts: string[] = [];
    const accountSubjectsByDiscussion = new Map(params.discussions.map(discussion => {
        const subjects = new Map<string, DiscussionAccountActorSubject>();
        const discussionId = discussion.id;
        addDiscussionAccountActorSubject(subjects, { discussionId, accountId: discussion.ownerAccountId });
        const grantFacts = params.contexts?.get(discussionId)?.explicitGrantFacts;
        if (grantFacts) {
            for (const { accountId } of grantFacts.accountGrants) addDiscussionAccountActorSubject(subjects, { discussionId, accountId });
        } else {
            missingGrantFacts.push(discussionId);
        }
        return [discussionId, subjects] as const;
    }));
    for (const ids of portableQueryChunks({ values: missingGrantFacts, bindingsPerValue: 1, fixedBindings: 1 })) {
        const grants = await tx.discussionGrant.findMany({ where: { principalKind: 'account', discussionId: { in: [...ids] } },
            select: { discussionId: true, accountId: true }, orderBy: { accountId: 'asc' } });
        for (const grant of grants) {
            const subjects = accountSubjectsByDiscussion.get(grant.discussionId);
            if (subjects) addDiscussionAccountActorSubject(subjects, { discussionId: grant.discussionId, accountId: grant.accountId! });
        }
    }
    const participants = await tx.discussionParticipant.findMany({ where: { discussionId: { in: discussionIds }, removedAt: null, sessionId: { not: null } },
        select: { discussionId: true, sessionId: true }, orderBy: { participantSlotId: 'asc' } });
    const knownActors = await loadDiscussionKnownAccountActorFactsInTx(tx, discussionIds, params.messageAdmissions);
    const missingMessages: DiscussionMessageRow[] = missing.length
        ? await tx.discussionMessage.findMany({ where: { OR: missing }, select: DISCUSSION_MESSAGE_SELECT })
        : [];
    const cursors: readonly DiscussionCursorRow[] = params.tracked
        ? params.readCursors ?? await tx.discussionReadState.findMany({
            where: { accountId: params.viewerAccountId, discussionId: { in: discussionIds } },
            select: { discussionId: true, lastReadSeq: true },
        })
        : [];
    summaryMessages.push(...missingMessages);
    for (const [discussionId, known] of knownActors.subjectsByDiscussion) {
        const subjects = accountSubjectsByDiscussion.get(discussionId);
        if (subjects) for (const subject of known) addDiscussionAccountActorSubject(subjects, subject);
    }
    const sessionsByDiscussion = new Map<string, string[]>();
    for (const participant of participants) {
        if (participant.sessionId === null) continue;
        const sessions = sessionsByDiscussion.get(participant.discussionId) ?? [];
        sessions.push(participant.sessionId);
        sessionsByDiscussion.set(participant.discussionId, sessions);
    }

    const latestSeqByDiscussion = new Map(params.discussions.map(discussion => [discussion.id, discussion.messageSeq]));
    const latestByDiscussion = new Map(summaryMessages.filter(row => latestSeqByDiscussion.get(row.discussionId) === row.seq)
        .map(row => [row.discussionId, row as DiscussionMessageRow]));
    // A public link's guest can take back the last comment; the one before it is then the latest.
    for (const { id, publicReviewArtifactId } of params.discussions) {
        if (publicReviewArtifactId === null || latestByDiscussion.has(id)) continue;
        const latest = await tx.discussionMessage.findFirst({ where: { discussionId: id }, orderBy: { seq: 'desc' }, select: DISCUSSION_MESSAGE_SELECT });
        if (latest) latestByDiscussion.set(id, latest);
    }
    const firstByDiscussion = new Map(summaryMessages.filter(row => row.seq === 1).map(row => [row.discussionId, row as DiscussionMessageRow]));

    const newestOpenByDiscussion = new Map(summaryMessages.filter(row => newestOpenSeqByDiscussion.get(row.discussionId) === row.seq)
        .map(row => [row.discussionId, row]));
    const cursorByDiscussion = new Map(cursors.map((row) => [row.discussionId, row.lastReadSeq]));

    const behind = cursors.filter(cursor => isDiscussionCursorBehind(cursor, latestSeqByDiscussion));
    const scopes = behind.length || params.filterLatestByDeliveryMute
        ? await (params.readDeliveryMutes?.() ?? readDeliveryMuteScopesInTx(tx, {
            accountId: params.viewerAccountId, receiver: { kind: 'account' },
        })) : null;
    const unreadByDiscussion = scopes?.some(scope => scope.kind === 'sender_session')
        || behind.some(cursor => isDiscussionDeliveryMuted(scopes, cursor.discussionId, null))
        ? (await countDiscussionAttentionUnreadForAccountsInTx(tx,
            behind.map(cursor => ({ ...cursor, accountId: params.viewerAccountId })),
            async () => new Map([[params.viewerAccountId, scopes]]))).get(params.viewerAccountId)
        : await countUnreadSummaryInTx(tx, params.viewerAccountId, behind);
    const mutedLatestIds = params.filterLatestByDeliveryMute
        ? await replaceMutedDiscussionPreviewsInTx(tx, latestByDiscussion, scopes)
        : new Set<string>();

    for (const discussion of params.discussions) {
        const latestMessage = latestByDiscussion.get(discussion.id);
        if (!latestMessage) continue;
        const unread = unreadByDiscussion?.get(discussion.id);
        facts.set(discussion.id, {
            lastReadSeq: cursorByDiscussion.get(discussion.id) ?? null,
            unreadCount: unread?.unreadCount ?? 0,
            unreadMentionCount: unread?.unreadMentionCount ?? 0,
            recentAuthorAccountIds: knownActors.recentAuthorAccountIdsByDiscussion.get(discussion.id) ?? [],
            participantAccountSubjects: [...accountSubjectsByDiscussion.get(discussion.id)!.values()],
            participantSessionIds: sessionsByDiscussion.get(discussion.id) ?? [],
            latestMessage,
            latestMessageMuted: mutedLatestIds.has(discussion.id),
            ...(params.includeFirstMessage ? { firstMessage: firstByDiscussion.get(discussion.id) } : {}),
            ...(params.includeNewestOpenCanvasProposal ? { newestOpenCanvasProposal: newestOpenByDiscussion.get(discussion.id) } : {}),
        });
    }
    return facts;
}

export type DiscussionCursorRow = Readonly<{ discussionId: string; lastReadSeq: number }>;

/** Only cursors behind the Discussion's head can contribute unread messages. */
export function isDiscussionCursorBehind(cursor: DiscussionCursorRow, latestSeqByDiscussion: ReadonlyMap<string, number>): boolean {
    return cursor.lastReadSeq < (latestSeqByDiscussion.get(cursor.discussionId) ?? 0);
}

/** Exclude the viewer's direct posts while retaining Agent posts and erased authors. */
export function discussionUnreadMessageAuthorSql(viewerAccountId: string | Prisma.Sql): Prisma.Sql {
    return sql.sql`(m.${name('authorAccountId')} <> ${viewerAccountId} OR m.${name('authorAccountId')} IS NULL
        OR m.${name('producerV1')} IS NOT NULL)`;
}

/** The protected append-owner producer distinguishes Agent answers from other messages. */
export function discussionAttentionSenderSql(): Prisma.Sql {
    const producer = sql.sql`m.${name('producerV1')}`;
    return sql.sql`CASE WHEN ${discussionJsonText(producer, ['kind'])} = 'agent'
        THEN ${discussionJsonText(producer, ['sessionId'])} END`;
}

export function isDiscussionDeliveryMuted(
    scopes: readonly FollowDeliveryMuteScopeV1[] | null | undefined,
    discussionId: string,
    senderSessionId: string | null,
): boolean {
    return !!scopes && isFollowDeliveryMutedV1(scopes, {
        source: { kind: 'discussion', discussionId }, senderSessionId: senderSessionId ?? undefined,
    });
}

/** Replace only muted heads, using one candidate per sender before loading full message rows. */
async function replaceMutedDiscussionPreviewsInTx(
    tx: Tx,
    latestByDiscussion: Map<string, DiscussionMessageRow>,
    scopes: readonly FollowDeliveryMuteScopeV1[] | null | undefined,
): Promise<Set<string>> {
    const hidden = new Set<string>();
    const needsCandidate: string[] = [];
    if (!scopes?.length) return hidden;
    for (const [discussionId, latest] of latestByDiscussion) {
        const producer = latest.producerV1 == null ? null : admitDiscussionStoredProducer(latest.producerV1);
        const senderSessionId = producer?.success && producer.data.kind === 'agent' ? producer.data.sessionId : null;
        if (!isDiscussionDeliveryMuted(scopes, discussionId, senderSessionId)) continue;
        hidden.add(discussionId);
        if (!isDiscussionDeliveryMuted(scopes, discussionId, null)) needsCandidate.push(discussionId);
    }
    for (const ids of portableQueryChunks({ values: needsCandidate, bindingsPerValue: 3, fixedBindings: 2 })) {
        const candidates = await tx.$queryRaw<{ discussionId: string; senderSessionId: string | null; seq: bigint | number }[]>(sql.sql`
            SELECT m.${name('discussionId')}, ${discussionAttentionSenderSql()} AS ${name('senderSessionId')},
                MAX(m.${name('seq')}) AS ${name('seq')}
            FROM ${name('DiscussionMessage')} m
            WHERE m.${name('discussionId')} IN (${sql.join([...ids])})
            GROUP BY m.${name('discussionId')}, ${name('senderSessionId')}`);
        const latestVisibleSeq = new Map<string, number>();
        for (const { discussionId, senderSessionId, seq } of candidates) {
            const candidateSeq = Number(seq);
            if (!isDiscussionDeliveryMuted(scopes, discussionId, senderSessionId)
                && candidateSeq > (latestVisibleSeq.get(discussionId) ?? 0)) latestVisibleSeq.set(discussionId, candidateSeq);
        }
        if (!latestVisibleSeq.size) continue;
        const rows = await tx.discussionMessage.findMany({
            where: { OR: [...latestVisibleSeq].map(([discussionId, seq]) => ({ discussionId, seq })) },
            select: DISCUSSION_MESSAGE_SELECT,
        });
        for (const row of rows) {
            latestByDiscussion.set(row.discussionId, row);
            hidden.delete(row.discussionId);
        }
    }
    return hidden;
}

type DiscussionUnreadCounts = Readonly<{ unreadCount: number; unreadMentionCount: number }>;
type DiscussionUnreadCountRow = { discussionId: string; unreadCount: bigint | number; unreadMentionCount: bigint | number };

function discussionUnreadCountsSql(viewerAccountId: string | Prisma.Sql): Prisma.Sql {
    return sql.sql`COUNT(*) AS ${name('unreadCount')},
        COUNT(CASE WHEN EXISTS (
            SELECT 1 FROM ${name('DiscussionMessageMention')} mention
            WHERE mention.${name('messageId')} = m.${name('id')} AND mention.${name('accountId')} = ${viewerAccountId}
        ) THEN 1 END) AS ${name('unreadMentionCount')}`;
}

function projectDiscussionUnreadCounts(row: DiscussionUnreadCountRow): DiscussionUnreadCounts {
    return { unreadCount: Number(row.unreadCount), unreadMentionCount: Number(row.unreadMentionCount) };
}

/** The summary's two counters share the same admitted cursor ranges and message scan. */
export async function countUnreadSummaryInTx(tx: Tx, viewerAccountId: string, cursors: readonly DiscussionCursorRow[]) {
    const result = new Map<string, DiscussionUnreadCounts>();
    for (const chunk of portableQueryChunks({ values: cursors, bindingsPerValue: 2, fixedBindings: 2 })) {
        const ranges = chunk.map(({ discussionId, lastReadSeq }) =>
            sql.sql`(m.${name('discussionId')} = ${discussionId} AND m.${name('seq')} > ${lastReadSeq})`);
        const groups = await tx.$queryRaw<DiscussionUnreadCountRow[]>(sql.sql`
            SELECT m.${name('discussionId')}, ${discussionUnreadCountsSql(viewerAccountId)}
            FROM ${name('DiscussionMessage')} m
            WHERE (${sql.join(ranges, ' OR ')}) AND ${discussionUnreadMessageAuthorSql(viewerAccountId)}
            GROUP BY m.${name('discussionId')}`);
        for (const group of groups) result.set(group.discussionId, projectDiscussionUnreadCounts(group));
    }
    return result;
}

/** These cursors have already passed current read access for their exact Account and Discussion. */
export async function countDiscussionAttentionUnreadForAccountsInTx(
    tx: Tx,
    cursors: readonly (DiscussionCursorRow & { accountId: string })[],
    readDeliveryMutes?: () => Promise<AccountDeliveryMuteScopes>,
) {
    const result = new Map<string, Map<string, DiscussionUnreadCounts>>();
    if (!cursors.length) return result;
    const scopes = await (readDeliveryMutes?.()
        ?? readAccountDeliveryMuteScopesInTx(tx, cursors.map(cursor => cursor.accountId)));
    const groupBySender = [...scopes.values()].some(accountScopes => accountScopes?.some(scope => scope.kind === 'sender_session'));
    const sender = groupBySender ? discussionAttentionSenderSql() : sql.sql`NULL`;
    const account = sql.sql`tracked.${name('accountId')}`;
    const cursorType = sql.raw(getDbProviderFromEnv(process.env, 'postgres') === 'mysql' ? 'SIGNED' : 'BIGINT');
    for (const chunk of portableQueryChunks({ values: cursors, bindingsPerValue: 3, fixedBindings: groupBySender ? 2 : 0, compoundSelectsPerValue: 1 })) {
        const ranges = chunk.map(({ accountId, discussionId, lastReadSeq }) =>
            sql.sql`SELECT ${accountId}, ${discussionId}, CAST(${lastReadSeq} AS ${cursorType})`);
        const groups = await tx.$queryRaw<(DiscussionUnreadCountRow & { accountId: string; senderSessionId: string | null })[]>(sql.sql`
            WITH tracked (${name('accountId')}, ${name('discussionId')}, ${name('lastReadSeq')}) AS (
                ${sql.join(ranges, ' UNION ALL ')}
            )
            SELECT ${account}, m.${name('discussionId')}, ${sender} AS ${name('senderSessionId')}, ${discussionUnreadCountsSql(account)}
            FROM ${name('DiscussionMessage')} m
            JOIN tracked ON m.${name('discussionId')} = tracked.${name('discussionId')}
                AND m.${name('seq')} > tracked.${name('lastReadSeq')}
            WHERE ${discussionUnreadMessageAuthorSql(account)}
            GROUP BY ${account}, m.${name('discussionId')}${groupBySender ? sql.sql`, ${name('senderSessionId')}` : sql.empty}`);
        for (const group of groups) {
            if (isDiscussionDeliveryMuted(scopes.get(group.accountId), group.discussionId, group.senderSessionId)) continue;
            let counts = result.get(group.accountId);
            if (!counts) {
                counts = new Map();
                result.set(group.accountId, counts);
            }
            const previous = counts.get(group.discussionId);
            const current = projectDiscussionUnreadCounts(group);
            counts.set(group.discussionId, previous ? {
                unreadCount: previous.unreadCount + current.unreadCount,
                unreadMentionCount: previous.unreadMentionCount + current.unreadMentionCount,
            } : current);
        }
    }
    return result;
}

export function projectDiscussionSummaryV1(params: Readonly<{
    context: DiscussionContext;
    discussion: DiscussionRow;
    viewerAccountId: string;
    includeLatestMessageContent: boolean;
    facts: Omit<DiscussionViewerFacts, 'latestMessage'> & Readonly<{ latestMessage: AdmittedDiscussionMessageRow }>;
    latestMessageAccountActor: SessionMessageAccountActorV1 | null;
    latestMessageRequesterAccountActor?: SessionMessageAccountActorV1 | null;
    participantAccounts: readonly SessionMessageAccountActorV1[];
    capabilities: DiscussionCapabilitiesV1;
    /** Undefined unless the viewer owns this link review; null once the link is closed. */
    publicReviewLink?: DiscussionPublicReviewLinkV1 | null;
}>): DiscussionSummaryV1 {
    const { discussion, facts, viewerAccountId } = params;
    const latest = facts.latestMessage;
    const round = DiscussionRoundOutcomeV1StoredSchema.safeParse(discussion.roundOutcomeV1);
    const anchor = discussion.anchorV1 == null ? null : DiscussionAnchorV1Schema.parse(discussion.anchorV1);
    return {
        id: discussion.id,
        ownerAccountId: discussion.ownerAccountId,
        encryptionMode: params.context.storageMode,
        anchor,
        commentedArtifactId: params.context.commentedArtifactId ?? null,
        roundOutcomeV1: round.success ? round.data : null,
        openCommentCount: anchor?.kind === 'doc' ? discussion.archivedAt === null ? discussion.openCommentCount : 0 : null,
        access: params.context.access.level,
        keyReadiness: params.context.keyReadiness,
        dataEncryptionKey: params.context.dataEncryptionKey,
        ...(params.context.taskKey ? { taskKey: params.context.taskKey } : {}),
        ...(params.context.artifactKey ? { artifactKey: params.context.artifactKey } : {}),
        creationLocalId: discussion.createdByAccountId === viewerAccountId ? discussion.creationLocalId : null,
        titleContent: readEnvelope(discussion.titleContent),
        latestMessage: {
            id: latest.id,
            localId: latest.authorAccountId === viewerAccountId ? latest.localId : null,
            seq: latest.seq,
            authorAccountId: latest.authorAccountId,
            accountActor: params.latestMessageAccountActor,
            requesterAccountActor: params.latestMessageRequesterAccountActor ?? null,
            producerV1: latest.producerV1,
            ...(params.includeLatestMessageContent ? { content: latest.content } : {}),
            createdAt: latest.createdAt.getTime(),
        },
        messageSeq: discussion.messageSeq,
        lastReadSeq: facts.lastReadSeq,
        unreadCount: facts.unreadCount,
        unreadMentionCount: facts.unreadMentionCount,
        recentAuthorAccountIds: [...facts.recentAuthorAccountIds],
        participantAccounts: [...params.participantAccounts],
        participantSessionIds: [...facts.participantSessionIds],
        archivedAt: discussion.archivedAt ? discussion.archivedAt.getTime() : null,
        ...(params.publicReviewLink === undefined ? {} : { publicReviewLinkV1: params.publicReviewLink }),
        capabilities: params.capabilities,
    };
}
