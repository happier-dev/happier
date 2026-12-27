import type { AccountStatus, Prisma } from "@prisma/client";
import { selectCurrentDocEditProposalsV1 } from '@happier-dev/protocol/artifacts/artifactPassageV1';
import type { DiscussionAttentionFactsV1 } from '@happier-dev/protocol/discussions/models';
import { ENCRYPTED_DATA_KEY_ENVELOPE_SUITES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { isActiveHomeAccountStatus } from '@happier-dev/protocol/home/governance';

import { db, getActivePrismaRuntime } from "@/storage/db";
import { inReadSnapshot, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { deriveAccountRecipientEnvelopeReadinessFromRow } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { filterDiscussionsWithCurrentReadAccessInTx } from "./access";
import { TASK_DISCUSSION_ID_PREFIX, taskRowIdForDiscussion } from './taskDiscussionIdentity';
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { DISCUSSION_DEFAULT_PAGE_SIZE_V1, DISCUSSION_MAX_PAGE_SIZE_V1, type DiscussionAttentionQueryV1,
    type DiscussionAttentionResponseV1 } from '@happier-dev/protocol/discussions/api';
import { resolveDiscussionDocSourcesBatchInTx, type DiscussionArtifactSource } from './docPassages';
import { discussionCandidateIdsSql, readDiscussionAttentionAccessInTx } from './access';
import { countDiscussionAttentionUnreadForAccountsInTx, DISCUSSION_MESSAGE_SELECT, discussionAttentionSenderSql, discussionUnreadMessageAuthorSql, isDiscussionCursorBehind, isDiscussionDeliveryMuted, type AdmittedDiscussionMessageRow, type DiscussionCursorRow, type DiscussionMessageActors, type DiscussionMessageRow } from './projection';
import { projectDiscussionsForViewerInTx, projectReadableMessageGroupsInTx } from './queries';
import { decodeDiscussionListCursorV1, encodeDiscussionListCursorV1 } from './pagination';
import { admitArtifactEditProposalDecisionInTx } from '@/app/artifacts/artifactEditProposalService';
import { discussionFailure, discussionSuccess, type DiscussionResult } from './serviceTypes';
import { prismaRuntime as sql, getDbProviderFromEnv } from '@/storage/prisma';
import { discussionSqlName as name, discussionSqlTimestamp } from './readSql';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { readDeliveryMuteScopesInTx, type AccountDeliveryMuteScopes } from '@/app/session/follow/sessionDeliveryMuteService';

type PostgresAttentionEmptyProbeRow = Readonly<{
    viewerId: string;
    viewerStatus: AccountStatus;
    viewerTokenEpoch: number | bigint;
    viewerPublicKey: string | null;
    viewerEncryptionMode: string;
    viewerContentPublicKey: Uint8Array | Buffer | null;
    viewerContentPublicKeySig: Uint8Array | Buffer | null;
    hasSharedE2ee: boolean;
    hasOwnedE2eeKeyless: boolean;
    hasOwnedE2eeAny: boolean;
    hasAttentionCandidate: boolean;
}>;

/**
 * Single-statement PostgreSQL MVCC probe (`tx = 0, sql = 1, orm = 1`) for the
 * overwhelmingly common empty/caught-up `GET /v1/discussions/attention` case.
 * Combines viewer admission, conservative E2EE keyless detection, and unread /
 * open-proposal existence into one atomic snapshot; returns `null` whenever any
 * candidate or keyless E2EE discussion requires the full `inReadSnapshot` path.
 */
async function tryReadEmptyDiscussionAttentionPostgres(params: Readonly<{
    actorAccountId: string;
    authentication: SessionAccessAuthentication;
    discussionId?: string;
    cursor: ReturnType<typeof decodeDiscussionListCursorV1>;
    afterCursor: ReturnType<typeof decodeDiscussionListCursorV1>;
}>): Promise<DiscussionResult<DiscussionAttentionResponseV1> | null> {
    if (
        resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) !== 'postgres'
        || typeof (db as { $queryRaw?: unknown }).$queryRaw !== 'function'
        || params.authentication.sessionRuntimePrincipal !== undefined
        || (params.discussionId !== undefined && taskRowIdForDiscussion(params.discussionId) !== null)
    ) {
        return null;
    }
    if (params.authentication.apiTokenGrant?.targets != null) {
        return discussionSuccess({ discussions: [], nextCursor: null, incomplete: false });
    }
    const position = params.cursor ? discussionSqlTimestamp(new Date(params.cursor.at)) : sql.empty;
    const oldestPosition = params.afterCursor ? discussionSqlTimestamp(new Date(params.afterCursor.at)) : sql.empty;
    const window = sql.sql`
        ${params.afterCursor ? sql.sql`AND (m.${name('createdAt')} > ${oldestPosition} OR (m.${name('createdAt')} = ${oldestPosition} AND m.${name('id')} >= ${params.afterCursor.id}))` : sql.empty}
        ${params.cursor ? sql.sql`AND (m.${name('createdAt')} < ${position} OR (m.${name('createdAt')} = ${position} AND m.${name('id')} < ${params.cursor.id}))` : sql.empty}`;
    const disposition = sql.sql`m.${name('docEditProposalDispositionV1')}`;
    const open = sql.sql`${disposition} = '{"state":"open"}'::jsonb`;
    const envelopeVariants = Object.entries(ENCRYPTED_DATA_KEY_ENVELOPE_SUITES).map(([tag, { bytes }]) =>
        sql.sql`(OCTET_LENGTH(d.${name('dataEncryptionKey')}) = ${bytes} AND SUBSTR(d.${name('dataEncryptionKey')}, 1, 1) = ${new Uint8Array([Number(tag)])})`);
    const validOwnedEnvelope = sql.sql`(d.${name('dataEncryptionKey')} IS NOT NULL AND (${sql.join(envelopeVariants, ' OR ')}))`;
    const candidateDiscussions = discussionCandidateIdsSql(params.actorAccountId, true, params.discussionId);

    const rows = await inReadSnapshot(
        tx => tx.$queryRaw<PostgresAttentionEmptyProbeRow[]>(sql.sql`
            WITH viewer AS (
                SELECT a.${name('id')}, CAST(a.${name('status')} AS TEXT) AS ${name('status')}, a.${name('tokenEpoch')},
                    a.${name('publicKey')}, a.${name('encryptionMode')}, a.${name('contentPublicKey')}, a.${name('contentPublicKeySig')}
                FROM ${name('Account')} a
                WHERE a.${name('id')} = ${params.actorAccountId}
            ),
            candidate_discussions AS (
                SELECT d.${name('id')}, d.${name('ownerAccountId')}, d.${name('encryptionMode')}, d.${name('dataEncryptionKey')}
                FROM (${candidateDiscussions}) ids
                INNER JOIN ${name('Discussion')} d ON d.${name('id')} = ids.id
                WHERE d.${name('archivedAt')} IS NULL
            )
            SELECT
                v.${name('id')} AS ${name('viewerId')},
                v.${name('status')} AS ${name('viewerStatus')},
                v.${name('tokenEpoch')} AS ${name('viewerTokenEpoch')},
                v.${name('publicKey')} AS ${name('viewerPublicKey')},
                v.${name('encryptionMode')} AS ${name('viewerEncryptionMode')},
                v.${name('contentPublicKey')} AS ${name('viewerContentPublicKey')},
                v.${name('contentPublicKeySig')} AS ${name('viewerContentPublicKeySig')},
                EXISTS (
                    SELECT 1 FROM candidate_discussions d
                    WHERE d.${name('encryptionMode')} = 'e2ee'
                      AND d.${name('id')} NOT LIKE ${`${TASK_DISCUSSION_ID_PREFIX}%`}
                      AND d.${name('ownerAccountId')} <> v.${name('id')}
                ) AS ${name('hasSharedE2ee')},
                EXISTS (
                    SELECT 1 FROM candidate_discussions d
                    WHERE d.${name('encryptionMode')} = 'e2ee'
                      AND d.${name('id')} NOT LIKE ${`${TASK_DISCUSSION_ID_PREFIX}%`}
                      AND d.${name('ownerAccountId')} = v.${name('id')}
                      AND NOT (${validOwnedEnvelope})
                ) AS ${name('hasOwnedE2eeKeyless')},
                EXISTS (
                    SELECT 1 FROM candidate_discussions d
                    WHERE d.${name('encryptionMode')} = 'e2ee'
                      AND d.${name('id')} NOT LIKE ${`${TASK_DISCUSSION_ID_PREFIX}%`}
                      AND d.${name('ownerAccountId')} = v.${name('id')}
                ) AS ${name('hasOwnedE2eeAny')},
                EXISTS (
                    SELECT 1
                    FROM candidate_discussions d
                    LEFT JOIN ${name('DiscussionReadState')} c
                        ON c.${name('discussionId')} = d.${name('id')} AND c.${name('accountId')} = ${params.actorAccountId}
                    WHERE EXISTS (
                        SELECT 1 FROM ${name('DiscussionMessage')} m
                        WHERE m.${name('discussionId')} = d.${name('id')}
                          AND m.${name('seq')} > c.${name('lastReadSeq')}
                          AND ${discussionUnreadMessageAuthorSql(params.actorAccountId)}
                          AND (${open}) IS NOT TRUE ${window}
                    )
                    OR EXISTS (
                        SELECT 1 FROM ${name('DiscussionMessage')} m
                        WHERE m.${name('discussionId')} = d.${name('id')}
                          AND ${open} ${window}
                    )
                ) AS ${name('hasAttentionCandidate')}
            FROM viewer v
        `),
        { singleStatementRead: true },
    );

    const row = rows[0];
    if (!row || !isActiveHomeAccountStatus(row.viewerStatus)
        || (params.authentication.tokenEpoch !== undefined && params.authentication.tokenEpoch !== Number(row.viewerTokenEpoch))) {
        return discussionSuccess({ discussions: [], nextCursor: null, incomplete: false });
    }
    const readiness = deriveAccountRecipientEnvelopeReadinessFromRow({
        publicKey: row.viewerPublicKey,
        encryptionMode: row.viewerEncryptionMode,
        contentPublicKey: row.viewerContentPublicKey === null ? null : new Uint8Array(row.viewerContentPublicKey),
        contentPublicKeySig: row.viewerContentPublicKeySig === null ? null : new Uint8Array(row.viewerContentPublicKeySig),
    });
    const mayHaveKeyless = row.hasSharedE2ee
        || (readiness.status === 'available'
            ? row.hasOwnedE2eeKeyless
            : readiness.reason !== 'plain_account' && row.hasOwnedE2eeAny);
    if (mayHaveKeyless || row.hasAttentionCandidate) {
        return null;
    }
    return discussionSuccess({ discussions: [], nextCursor: null, incomplete: false });
}

/** Suggestions on one Doc passage replace each other; proposals for Canvas nodes stand side by side. */
function isDocSource(source: DiscussionArtifactSource | null | undefined): boolean {
    return source != null && source.kind !== 'canvas';
}

/**
 * One Home/Account attention page over original messages, private read cursors and
 * C5's live proposal authority. Reading is never a proposal disposition.
 */
export async function readDiscussionAttention(input: Readonly<{
    actorAccountId: string; authentication: SessionAccessAuthentication;
}> & DiscussionAttentionQueryV1): Promise<DiscussionResult<DiscussionAttentionResponseV1>> {
    const cursor = input.cursor === undefined ? null : decodeDiscussionListCursorV1(input.cursor);
    if (input.cursor !== undefined && !cursor) return discussionFailure('discussion_invalid_content');
    const afterCursor = input.afterCursor === undefined ? null : decodeDiscussionListCursorV1(input.afterCursor);
    if (input.afterCursor !== undefined && (!afterCursor || input.discussionId === undefined)) {
        return discussionFailure('discussion_invalid_content');
    }
    const fastEmpty = await tryReadEmptyDiscussionAttentionPostgres({
        actorAccountId: input.actorAccountId,
        authentication: input.authentication,
        discussionId: input.discussionId,
        cursor,
        afterCursor,
    });
    if (fastEmpty) return fastEmpty;
    return inReadSnapshot(async tx => {
        const access = await readDiscussionAttentionAccessInTx(tx, { accountId: input.actorAccountId,
            authentication: input.authentication, discussionId: input.discussionId });
        if (!access) return discussionSuccess({ discussions: [], nextCursor: null, incomplete: false });
        const { contexts, discussions } = access;
        let { incomplete } = access;
        const take = Math.min(input.limit ?? DISCUSSION_DEFAULT_PAGE_SIZE_V1, DISCUSSION_MAX_PAGE_SIZE_V1);
        const disposition = sql.sql`m.${name('docEditProposalDispositionV1')}`;
        const provider = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
        const openState = JSON.stringify({ state: 'open' });
        const open = provider === 'sqlite' ? sql.sql`json(${disposition}) = ${openState}`
            : provider === 'mysql' ? sql.sql`${disposition} = CAST(${openState} AS JSON)`
            // Match the partial-index predicate even in a generic prepared plan.
            : sql.sql`${disposition} = '{"state":"open"}'::jsonb`;
        const candidateDiscussions = discussionCandidateIdsSql(input.actorAccountId, true, input.discussionId);
        const available = access.keylessDiscussionIds.length
            ? sql.sql`AND ids.id NOT IN (${sql.join(access.keylessDiscussionIds)})` : sql.empty;
        const scopes = await readDeliveryMuteScopesInTx(tx, { accountId: input.actorAccountId, receiver: { kind: 'account' } });
        const sender = scopes?.some(scope => scope.kind === 'sender_session') ? discussionAttentionSenderSql() : sql.sql`NULL`;
        const fields = sql.sql`m.${name('id')} AS id, m.${name('discussionId')} AS ${name('discussionId')},
            m.${name('createdAt')} AS ${name('createdAt')}, c.${name('lastReadSeq')} AS ${name('lastReadSeq')},
            ${sender} AS ${name('senderSessionId')}, ${discussionUnreadMessageAuthorSql(input.actorAccountId)} AS ${name('byOther')}`;
        type Candidate = { id: string; discussionId: string; createdAt: Date | bigint | number;
            lastReadSeq: number | bigint | null; senderSessionId: string | null;
            byOther: boolean | number | bigint; openProposal: boolean | number | bigint };
        // Open proposals that may ask for a decision but are no news: muted ones, and the viewer's own.
        const decisionOnlyProposals = new Set<string>();
        const rows: Candidate[] = [];
        const discussionOrder = new Set<string>();
        let frontier = cursor;
        for (;;) {
            const position = frontier ? discussionSqlTimestamp(new Date(frontier.at)) : sql.empty;
            const oldestPosition = afterCursor ? discussionSqlTimestamp(new Date(afterCursor.at)) : sql.empty;
            const window = sql.sql`
                ${afterCursor ? sql.sql`AND (m.${name('createdAt')} > ${oldestPosition} OR (m.${name('createdAt')} = ${oldestPosition} AND m.${name('id')} >= ${afterCursor.id}))` : sql.empty}
                ${frontier ? sql.sql`AND (m.${name('createdAt')} < ${position} OR (m.${name('createdAt')} = ${position} AND m.${name('id')} < ${frontier.id}))` : sql.empty}`;
            const demand = take + 1 - rows.length;
            // Unread starts at the private cursor and uses the message sequence
            // range. Open proposals are a separate arm because they need no cursor.
            const unread = sql.sql`SELECT ${fields}, FALSE AS ${name('openProposal')} FROM ${name('DiscussionMessage')} m
                WHERE m.${name('discussionId')} = d.id AND m.${name('seq')} > c.${name('lastReadSeq')}
                AND ${discussionUnreadMessageAuthorSql(input.actorAccountId)} AND (${open}) IS NOT TRUE ${window}`;
            const proposals = sql.sql`SELECT ${fields}, TRUE AS ${name('openProposal')} FROM ${name('DiscussionMessage')} m
                WHERE m.${name('discussionId')} = d.id AND ${open} ${window}`;
            const order = sql.sql`ORDER BY ${name('createdAt')} DESC, id DESC LIMIT ${demand}`;
            // A Discussion can contribute at most this much of the global page.
            // Use that bound to keep PostgreSQL on per-Discussion index ranges.
            const matching = provider === 'postgres'
                ? sql.sql`SELECT candidates.* FROM candidate_discussions d
                    LEFT JOIN ${name('DiscussionReadState')} c ON c.${name('discussionId')} = d.id AND c.${name('accountId')} = ${input.actorAccountId}
                    CROSS JOIN LATERAL (${unread} UNION ALL ${proposals} ${order}) candidates`
                : sql.sql`SELECT ${fields}, FALSE AS ${name('openProposal')} FROM candidate_discussions d
                    JOIN ${name('DiscussionReadState')} c ON c.${name('discussionId')} = d.id AND c.${name('accountId')} = ${input.actorAccountId}
                    JOIN ${name('DiscussionMessage')} m ON m.${name('discussionId')} = c.${name('discussionId')} AND m.${name('seq')} > c.${name('lastReadSeq')}
                    WHERE ${discussionUnreadMessageAuthorSql(input.actorAccountId)} AND (${open}) IS NOT TRUE ${window}
                    UNION ALL
                    SELECT ${fields}, TRUE AS ${name('openProposal')} FROM candidate_discussions d
                    LEFT JOIN ${name('DiscussionReadState')} c ON c.${name('discussionId')} = d.id AND c.${name('accountId')} = ${input.actorAccountId}
                    JOIN ${name('DiscussionMessage')} m ON m.${name('discussionId')} = d.id
                    WHERE ${open} ${window}`;
            const candidates = await tx.$queryRaw<Candidate[]>(sql.sql`
                WITH candidate_discussions AS (
                    SELECT ids.id FROM (${candidateDiscussions}) ids
                    WHERE (SELECT d.${name('archivedAt')} IS NULL FROM ${name('Discussion')} d
                        WHERE d.${name('id')} = ids.id) ${available}
                )
                ${matching} ${order}`);
            if (!candidates.length) break;
            const unmutedOrOpen = candidates.filter(row => {
                const muted = isDiscussionDeliveryMuted(scopes, row.discussionId, row.senderSessionId);
                if (!muted && row.byOther) return true;
                if (!row.openProposal) return false;
                decisionOnlyProposals.add(row.id);
                return true;
            });
            const ids = new Set(unmutedOrOpen.map(row => row.discussionId));
            await access.resolve([...ids]);
            // Retain the Discussion order within each admission window.
            for (const id of discussions.keys()) if (ids.has(id)) discussionOrder.add(id);
            for (const row of unmutedOrOpen) {
                const context = contexts.get(row.discussionId);
                if (context?.keyReadiness) rows.push(row);
                else if (context) incomplete = true;
            }
            if (rows.length > take || candidates.length < demand) break;
            const last = candidates.at(-1)!;
            frontier = { v: 1, at: Number(last.createdAt), id: last.id };
        }
        const page = rows.slice(0, take);
        if (page.length === 0) return discussionSuccess({ discussions: [], nextCursor: null, incomplete });
        const selected = await tx.discussionMessage.findMany({ where: { id: { in: page.map(row => row.id) } },
            select: DISCUSSION_MESSAGE_SELECT, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
        const selectedByDiscussion = new Map<string, DiscussionMessageRow[]>();
        for (const row of selected) {
            const group = selectedByDiscussion.get(row.discussionId) ?? [];
            group.push(row);
            selectedByDiscussion.set(row.discussionId, group);
        }
        const entries: DiscussionAttentionResponseV1['discussions'] = [];
        const active = [...discussionOrder].filter(id => selectedByDiscussion.has(id)).map(id => discussions.get(id)!);
        const docSourceAdmissions = new Map<string, DiscussionResult<void>>();
        const messageAdmissions = new Map<string, AdmittedDiscussionMessageRow>();
        const messageActors = new Map<string, DiscussionMessageActors>();
        const readCursors = new Map<string, DiscussionCursorRow>();
        for (const { discussionId, lastReadSeq } of page) {
            if (lastReadSeq !== null) readCursors.set(discussionId, { discussionId, lastReadSeq: Number(lastReadSeq) });
        }
        const summaries = await projectDiscussionsForViewerInTx(tx, { discussions: active, contexts, docSourceAdmissions, messageAdmissions,
            viewerAccountId: input.actorAccountId, authentication: input.authentication, messages: selected, messageActors,
            readCursors: [...readCursors.values()], readDeliveryMutes: async () => scopes });
        if (!summaries.ok) return summaries;
        const readableGroups = await projectReadableMessageGroupsInTx(tx, { ...input, docSourceAdmissions, messageAdmissions, messageActors,
            groups: summaries.value.map(discussion => ({ discussionId: discussion.id, context: contexts.get(discussion.id)!,
                rows: selectedByDiscussion.get(discussion.id)!, discussion: discussions.get(discussion.id)! })), unavailableDocSources: 'omit' });
        if (!readableGroups.ok) return readableGroups;
        const openDocProposalDiscussionIds = summaries.value.map(discussion => discussion.id).filter(id => {
            const group = readableGroups.value.get(id)!;
            return group.messages.some(message => message.docEditProposalDispositionV1?.state === 'open'
                && isDocSource(group.docSources.get(message.id)));
        });
        const proposalRows = openDocProposalDiscussionIds.length ? await tx.discussionMessage.findMany({
            where: { discussionId: { in: openDocProposalDiscussionIds },
                docEditProposalDispositionV1: { not: getActivePrismaRuntime().DbNull } },
            select: { id: true, discussionId: true, seq: true, replyTargetV1: true } }) : [];
        const proposalSources = await resolveDiscussionDocSourcesBatchInTx(tx, openDocProposalDiscussionIds.map(discussionId => ({
            discussionId, messages: proposalRows.filter(row => row.discussionId === discussionId) })));
        if (!proposalSources.ok) return proposalSources;
        const currentDocProposalIds = new Set(openDocProposalDiscussionIds.flatMap(discussionId => {
            const proposals = proposalRows.flatMap(row => {
                const source = row.discussionId === discussionId ? proposalSources.value.get(discussionId)?.get(row.id) : null;
                return source && isDocSource(source) ? [{ id: row.id, seq: row.seq, docArtifactId: source.ref.artifactId }] : [];
            });
            return [...selectCurrentDocEditProposalsV1(proposals, proposal => proposal.docArtifactId).values()].map(proposal => proposal.id);
        }));
        for (const discussion of summaries.value) {
            const sourceRows = selectedByDiscussion.get(discussion.id)!;
            const readable = readableGroups.value.get(discussion.id)!;
            incomplete ||= readable.messages.length !== sourceRows.length;
            const decisions = new Map<string, Promise<boolean>>();
            const occurrences: DiscussionAttentionResponseV1['discussions'][number]['occurrences'] = [];
            for (const message of readable.messages) {
                const disposition = message.docEditProposalDispositionV1;
                const source = readable.docSources.get(message.id);
                let decision = false;
                const replaced = isDocSource(source) && !currentDocProposalIds.has(message.id);
                if (disposition?.state === 'open' && source && !replaced) {
                    let admitted = decisions.get(source.ref.artifactId);
                    if (!admitted) {
                        admitted = admitArtifactEditProposalDecisionInTx(tx, { ...input, discussionId: discussion.id }, source).then(result => result.ok);
                        decisions.set(source.ref.artifactId, admitted);
                    }
                    decision = await admitted;
                }
                const lastRead = discussion.lastReadSeq;
                if (!decision && (decisionOnlyProposals.has(message.id) || lastRead === null || message.seq <= lastRead)) continue;
                occurrences.push({ message, type: decision ? 'decision' : message.mentionedAccountIds.includes(input.actorAccountId) ? 'mention' : 'update' });
            }
            if (occurrences.length) entries.push({ discussion, occurrences });
        }
        const last = selected.at(-1);
        return discussionSuccess({ discussions: entries, incomplete,
            nextCursor: rows.length > take && last ? encodeDiscussionListCursorV1({ v: 1, at: last.createdAt.getTime(), id: last.id }) : null });
    });
}

export type DiscussionAttentionByAccount =
    ReadonlyMap<string, ReadonlyMap<string, DiscussionAttentionFactsV1>>;

/**
 * The Session-anchor adapter over the one discussion-attention fact projection.
 *
 * It projects readable Discussion activity onto optional Session anchors.
 * It does not decide personal relevance, badge eligibility, or
 * notification delivery: Lane 09B consumes these facts and owns that policy.
 *
 * Unread accrues only from the Discussion's established private cursor. Session
 * ownership, Follow and source access neither enroll a reader nor authorize
 * access to the Discussion. An absent cursor never replays history as unread.
 *
 * When `sessionIds` is omitted the candidates are the Sessions where the Account
 * already holds a discussion cursor — exactly the tracked set — because there is
 * no fact to report for a Session it does not track.
 */
export async function loadDiscussionAttentionForAccounts(params: Readonly<{
    accountIds: readonly string[];
    sessionIds?: readonly string[];
    authentication: SessionAccessAuthentication;
}>): Promise<DiscussionAttentionByAccount> {
    return await inReadSnapshot(async (tx) => await loadDiscussionAttentionForAccountsInTx(tx, params));
}

/**
 * The transaction-local form, so a consumer already inside a transaction
 * composes one read.
 *
 * The whole candidate page is resolved set-wise: one access read, one latest
 * activity grouping, one cursor read, and batched unread counts. The
 * badge count and the initial attention page both call this without a Session
 * page in hand — a per-Session loop there would issue several round trips for
 * every Session an Account tracks, on the hottest personal paths there are.
 */
export async function loadDiscussionAttentionForAccountsInTx(tx: Tx, params: Readonly<{
    accountIds: readonly string[];
    sessionIds?: readonly string[];
    authentication: SessionAccessAuthentication;
    readDeliveryMutes?: () => Promise<AccountDeliveryMuteScopes>;
}>): Promise<DiscussionAttentionByAccount> {
    const accountIds = [...new Set(params.accountIds)];
    const result = new Map<string, Map<string, DiscussionAttentionFactsV1>>();
    if (accountIds.length === 0) return result;

    const sessionIds = params.sessionIds
        ? [...new Set(params.sessionIds)]
        : await listSessionIdsWithDiscussionCursorsInTx(tx, { accountIds });
    if (sessionIds.length === 0) return result;

    const discussions: DiscussionAttentionCandidate[] = [];
    for (const chunk of portableQueryChunks({ values: sessionIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        discussions.push(...await tx.discussion.findMany({
            where: { anchorSessionId: { in: [...chunk] }, archivedAt: null },
            select: DISCUSSION_ATTENTION_CANDIDATE_SELECT,
        }));
    }
    return await loadDiscussionAttentionRowsForAccountsInTx(tx, { ...params, accountIds, discussions, groupBy: "session" });
}

/** Existence over the same private cursor and author policy as the unread counts. */
export function discussionHasUnreadMessageSql(cursor: Readonly<{
    discussionId: Prisma.Sql;
    accountId: Prisma.Sql;
    lastReadSeq: Prisma.Sql;
}>): Prisma.Sql {
    return sql.sql`EXISTS (
        SELECT 1 FROM ${name('DiscussionMessage')} m
        WHERE m.${name('discussionId')} = ${cursor.discussionId}
            AND m.${name('seq')} > ${cursor.lastReadSeq}
            AND ${discussionUnreadMessageAuthorSql(cursor.accountId)}
    )`;
}

const DISCUSSION_ATTENTION_CANDIDATE_SELECT = { id: true, anchorSessionId: true, lastMessageAt: true, messageSeq: true } satisfies Prisma.DiscussionSelect;
export type DiscussionAttentionCandidate = Prisma.DiscussionGetPayload<{ select: typeof DISCUSSION_ATTENTION_CANDIDATE_SELECT }>;

/**
 * Candidates for exact badge counts. Read access is resolved by the fact owner
 * after this bounded page, in the same snapshot.
 */
export async function readDiscussionsWithUnreadCursorPageInTx(tx: Tx, input: Readonly<{
    accountIds: readonly string[];
    cursor?: string;
    take: number;
}>) {
    const accountIds = [...new Set(input.accountIds)];
    if (accountIds.length === 0 || input.take <= 0) return [];
    const chunks = portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 8 });
    const byId = new Map<string, DiscussionAttentionCandidate>();
    for (const chunk of chunks) {
        const rows = await tx.$queryRaw<Array<Omit<DiscussionAttentionCandidate, 'lastMessageAt' | 'messageSeq'> & {
            lastMessageAt: Date | number | bigint; messageSeq: number | bigint;
        }>>(sql.sql`
            SELECT d.id, d.${name('anchorSessionId')}, d.${name('lastMessageAt')}, d.${name('messageSeq')}
            FROM ${name('Discussion')} d
            WHERE d.${name('archivedAt')} IS NULL
                ${input.cursor === undefined ? sql.empty : sql.sql`AND d.id > ${input.cursor}`}
                AND EXISTS (
                    SELECT 1 FROM ${name('DiscussionReadState')} c
                    WHERE c.${name('discussionId')} = d.id AND c.${name('accountId')} IN (${sql.join([...chunk])})
                        AND ${discussionHasUnreadMessageSql({
                            discussionId: sql.sql`c.${name('discussionId')}`, accountId: sql.sql`c.${name('accountId')}`,
                            lastReadSeq: sql.sql`c.${name('lastReadSeq')}`,
                        })}
                )
            ORDER BY d.id ASC LIMIT ${input.take}
        `);
        for (const { lastMessageAt, messageSeq, ...row } of rows) {
            if (!byId.has(row.id)) {
                byId.set(row.id, {
                    ...row,
                    lastMessageAt: lastMessageAt instanceof Date ? lastMessageAt : new Date(Number(lastMessageAt)),
                    messageSeq: Number(messageSeq),
                });
            }
        }
    }
    if (chunks.length === 1) return [...byId.values()];
    return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(0, input.take);
}

/** First-class private attention, independent of source Session existence/access. */
export async function loadFirstClassDiscussionAttentionForAccountsInTx(tx: Tx, params: Readonly<{
    accountIds: readonly string[];
    discussions: readonly DiscussionAttentionCandidate[];
    authentication: SessionAccessAuthentication;
    readDeliveryMutes?: () => Promise<AccountDeliveryMuteScopes>;
}>): Promise<DiscussionAttentionByAccount> {
    return await loadDiscussionAttentionRowsForAccountsInTx(tx, { ...params, groupBy: "discussion" });
}

async function loadDiscussionAttentionRowsForAccountsInTx(tx: Tx, params: Readonly<{
    accountIds: readonly string[];
    discussions: readonly DiscussionAttentionCandidate[];
    groupBy: "session" | "discussion";
    authentication: SessionAccessAuthentication;
    readDeliveryMutes?: () => Promise<AccountDeliveryMuteScopes>;
}>): Promise<DiscussionAttentionByAccount> {
    const { accountIds, discussions } = params;
    const result = new Map<string, Map<string, DiscussionAttentionFactsV1>>();
    if (accountIds.length === 0 || discussions.length === 0) return result;
    const readableByAccount = await filterDiscussionsWithCurrentReadAccessInTx(tx, {
        discussionIds: discussions.map(row => row.id), accountIds, authentication: params.authentication,
    });

    const readableAccounts: string[] = [];
    const readableDiscussionIds = new Set<string>();
    for (const accountId of accountIds) {
        const readable = readableByAccount.get(accountId);
        if (!readable || readable.size === 0) continue;
        readableAccounts.push(accountId);
        for (const discussionId of readable) readableDiscussionIds.add(discussionId);
    }

    const cursorRows: Array<DiscussionCursorRow & { accountId: string }> = [];
    if (readableDiscussionIds.size > 0) {
        const discussionIdList = [...readableDiscussionIds];
        const accountChunks = portableQueryChunks({ values: readableAccounts, bindingsPerValue: 1, fixedBindings: 550 });
        for (const accountChunk of accountChunks) {
            const discussionChunks = portableQueryChunks({
                values: discussionIdList,
                bindingsPerValue: 1,
                fixedBindings: accountChunk.length + 2,
            });
            for (const discussionChunk of discussionChunks) {
                cursorRows.push(...await tx.discussionReadState.findMany({
                    where: {
                        accountId: { in: [...accountChunk] },
                        discussionId: { in: [...discussionChunk] },
                    },
                    select: { accountId: true, discussionId: true, lastReadSeq: true },
                }));
            }
        }
    }

    const latestSeqByDiscussion = new Map(discussions.map(row => [row.id, row.messageSeq]));
    const counts = await countDiscussionAttentionUnreadForAccountsInTx(tx, cursorRows.filter(row =>
        readableByAccount.get(row.accountId)?.has(row.discussionId) && isDiscussionCursorBehind(row, latestSeqByDiscussion)),
    params.readDeliveryMutes);
    for (const accountId of accountIds) {
        result.set(accountId, projectDiscussionAttentionForAccount({
            discussions, counts: counts.get(accountId), readable: readableByAccount.get(accountId) ?? new Set<string>(),
            groupBy: params.groupBy,
        }));
    }
    return result;
}

/** One cursor/access derivation, grouped by resource or by Session for its list adapter. */
function projectDiscussionAttentionForAccount(input: Readonly<{
    discussions: readonly DiscussionAttentionCandidate[];
    counts?: ReadonlyMap<string, { unreadCount: number; unreadMentionCount: number }>;
    readable: ReadonlySet<string>;
    groupBy: "session" | "discussion";
}>): Map<string, DiscussionAttentionFactsV1> {
    const targetByDiscussion = new Map<string, string>();
    const latestActivityByTarget = new Map<string, number>();
    for (const row of input.discussions) {
        const targetId = input.groupBy === "discussion" ? row.id : row.anchorSessionId;
        if (!input.readable.has(row.id) || targetId === null) continue;
        targetByDiscussion.set(row.id, targetId);
        latestActivityByTarget.set(targetId, Math.max(
            latestActivityByTarget.get(targetId) ?? 0,
            row.lastMessageAt.getTime(),
        ));
    }
    // Each group counts unread conversations and accumulates their mentions.
    const unreadConversations = new Map<string, number>();
    const unreadMentions = new Map<string, number>();
    for (const [discussionId, count] of input.counts ?? []) {
        const targetId = targetByDiscussion.get(discussionId);
        if (targetId === undefined) continue;
        unreadConversations.set(targetId, (unreadConversations.get(targetId) ?? 0) + 1);
        unreadMentions.set(targetId, (unreadMentions.get(targetId) ?? 0) + count.unreadMentionCount);
    }

    const perTarget = new Map<string, DiscussionAttentionFactsV1>();
    for (const targetId of new Set(targetByDiscussion.values())) {
        perTarget.set(targetId, {
            unreadConversationCount: unreadConversations.get(targetId) ?? 0,
            unreadMentionCount: unreadMentions.get(targetId) ?? 0,
            latestActivityAt: latestActivityByTarget.get(targetId) ?? null,
        });
    }
    return perTarget;
}

/**
 * The Sessions where at least one of these Accounts already holds a discussion
 * cursor, optionally narrowed to a caller's candidate set.
 *
 * A consumer that has a page of Sessions in hand uses this first: without a
 * cursor there is no discussion attention to report, so the bounded loader above
 * never has to visit a Session the Account does not track.
 */
export async function listSessionIdsWithDiscussionCursorsInTx(tx: Tx, params: Readonly<{
    accountIds: readonly string[];
    sessionIds?: readonly string[];
}>): Promise<string[]> {
    const accountIds = [...new Set(params.accountIds)];
    if (accountIds.length === 0) return [];
    const sessionIds = params.sessionIds ? [...new Set(params.sessionIds)] : undefined;
    if (sessionIds !== undefined && sessionIds.length === 0) return [];
    const matched = new Set<string>();
    if (sessionIds === undefined) {
        for (const accountChunk of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 4 })) {
            const rows = await tx.discussion.findMany({
                where: {
                    archivedAt: null,
                    anchorSessionId: { not: null },
                    readStates: { some: { accountId: { in: [...accountChunk] } } },
                },
                select: { anchorSessionId: true },
                distinct: ["anchorSessionId"],
            });
            for (const row of rows) if (row.anchorSessionId !== null) matched.add(row.anchorSessionId);
        }
        return [...matched];
    }
    const accountChunks = portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 550 });
    for (const accountChunk of accountChunks) {
        for (const sessionChunk of portableQueryChunks({
            values: sessionIds,
            bindingsPerValue: 1,
            fixedBindings: accountChunk.length + 4,
        })) {
            const rows = await tx.discussion.findMany({
                where: {
                    archivedAt: null,
                    anchorSessionId: { in: [...sessionChunk] },
                    readStates: { some: { accountId: { in: [...accountChunk] } } },
                },
                select: { anchorSessionId: true },
                distinct: ["anchorSessionId"],
            });
            for (const row of rows) if (row.anchorSessionId !== null) matched.add(row.anchorSessionId);
        }
    }
    return [...matched];
}

/**
 * Human-origin discussion authorship for one Account.
 *
 * A post is human when the authenticated execution Account wrote it directly:
 * `producerV1` is the host-stamped Agent attribution, so its presence means the
 * row is Agent production recorded against that Account's runtime rather than a
 * person participating. Requested-by association carries no author column at
 * all and therefore cannot reach this predicate either.
 *
 * Archived discussions still count. Archiving hides a conversation from active
 * pressure; it does not retract the fact that somebody took part.
 */
export function createHumanDiscussionAuthorshipMessageWhere(accountId: string): Prisma.DiscussionMessageWhereInput {
    return { authorAccountId: accountId, producerV1: { equals: getActivePrismaRuntime().DbNull } };
}

/** The relational `Session` arm, applied before any list page limit. */
export async function createSessionsWithHumanDiscussionAuthorshipWhere(tx: Tx, accountId: string, authentication: SessionAccessAuthentication): Promise<Prisma.SessionWhereInput> {
    return await createAnchoredSessionParticipationWhere(tx, accountId, authentication, createHumanDiscussionAuthorshipMessageWhere(accountId));
}

/**
 * The relational `Session` arm for an existing sparse mention of this Account.
 *
 * Existence is deliberately timeless here: being named in a conversation is a
 * list-relevance fact. Whether a mention is still *actionable* is the separate
 * unread-mention fact above, which is derived from the private cursor.
 */
export async function createSessionsWithDiscussionMentionWhere(tx: Tx, accountId: string, authentication: SessionAccessAuthentication): Promise<Prisma.SessionWhereInput> {
    return await createAnchoredSessionParticipationWhere(tx, accountId, authentication, { mentions: { some: { accountId } } });
}

async function createAnchoredSessionParticipationWhere(tx: Tx, accountId: string, authentication: SessionAccessAuthentication, messageWhere: Prisma.DiscussionMessageWhereInput): Promise<Prisma.SessionWhereInput> {
    const rows = await tx.discussion.findMany({
        where: { anchorSessionId: { not: null }, messages: { some: messageWhere } },
        select: { id: true, anchorSessionId: true },
    });
    const readable = (await filterDiscussionsWithCurrentReadAccessInTx(tx, { accountIds: [accountId], authentication, discussionIds: rows.map(row => row.id) })).get(accountId);
    return { id: { in: [...new Set(rows.flatMap(row => row.anchorSessionId !== null && readable?.has(row.id) ? [row.anchorSessionId] : []))] } };
}

export type DiscussionParticipationFactsV1 = Readonly<{
    humanAuthored: boolean;
    mentioned: boolean;
}>;

/**
 * Participation and attention for one admitted Session page share candidate
 * discovery and current Discussion access admission. Archived Discussions may
 * establish participation but never current unread pressure.
 *
 * One candidate discovery serves the whole page. The admitted set supplies
 * participation existence reads, private cursors and unread groupings without
 * per-Session follow-ups or message-content reads. Callers supply Sessions they
 * have already admitted through Lane 04 access, as with the relational arms above.
 */
export async function loadDiscussionSessionFactsForAccountInTx(tx: Tx, params: Readonly<{
    accountId: string;
    sessionIds: readonly string[];
    authentication: SessionAccessAuthentication;
}>): Promise<Readonly<{
    participation: ReadonlyMap<string, DiscussionParticipationFactsV1>;
    attention: ReadonlyMap<string, DiscussionAttentionFactsV1>;
}>> {
    const sessionIds = [...new Set(params.sessionIds)];
    const facts = new Map<string, DiscussionParticipationFactsV1>();
    const empty = { participation: facts, attention: new Map<string, DiscussionAttentionFactsV1>() };
    if (sessionIds.length === 0) return empty;

    const discussions: Array<DiscussionAttentionCandidate & { archivedAt: Date | null }> = [];
    for (const chunk of portableQueryChunks({ values: sessionIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        discussions.push(...await tx.discussion.findMany({
            where: { anchorSessionId: { in: [...chunk] } },
            select: { ...DISCUSSION_ATTENTION_CANDIDATE_SELECT, archivedAt: true },
        }));
    }
    if (discussions.length === 0) return empty;
    const readable = (await filterDiscussionsWithCurrentReadAccessInTx(tx, { accountIds: [params.accountId], authentication: params.authentication, discussionIds: discussions.map(row => row.id) })).get(params.accountId);
    const anchorByDiscussion = new Map(discussions.filter(row => readable?.has(row.id)).map(row => [row.id, row.anchorSessionId]));
    if (anchorByDiscussion.size === 0) return empty;
    const readableDiscussionIds = [...anchorByDiscussion.keys()];
    const humanAuthorshipWhere = createHumanDiscussionAuthorshipMessageWhere(params.accountId);
    const authored: Array<{ discussionId: string }> = [];
    const mentioned: Array<{ discussionId: string }> = [];
    for (const chunk of portableQueryChunks({ values: readableDiscussionIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        const chunkIds = [...chunk];
        authored.push(...await tx.discussionMessage.findMany({
            where: { discussionId: { in: chunkIds }, ...humanAuthorshipWhere },
            select: { discussionId: true },
            distinct: ["discussionId"],
        }));
        mentioned.push(...await tx.discussionMessage.findMany({
            where: { discussionId: { in: chunkIds }, mentions: { some: { accountId: params.accountId } } },
            select: { discussionId: true },
            distinct: ["discussionId"],
        }));
    }

    const authoredIds = new Set(authored.flatMap(row => anchorByDiscussion.get(row.discussionId) ?? []));
    const mentionedIds = new Set(mentioned.flatMap(row => anchorByDiscussion.get(row.discussionId) ?? []));
    for (const sessionId of new Set([...authoredIds, ...mentionedIds])) {
        facts.set(sessionId, {
            humanAuthored: authoredIds.has(sessionId),
            mentioned: mentionedIds.has(sessionId),
        });
    }
    const activeDiscussions = discussions.filter(row => row.archivedAt === null && readable?.has(row.id));
    const cursorRows: DiscussionCursorRow[] = [];
    for (const chunk of portableQueryChunks({
        values: activeDiscussions.map(row => row.id),
        bindingsPerValue: 1,
        fixedBindings: 2,
    })) {
        cursorRows.push(...await tx.discussionReadState.findMany({
            where: { accountId: params.accountId, discussionId: { in: [...chunk] } },
            select: { discussionId: true, lastReadSeq: true },
        }));
    }
    const latestSeqByDiscussion = new Map(activeDiscussions.map(row => [row.id, row.messageSeq]));
    const counts = await countDiscussionAttentionUnreadForAccountsInTx(tx,
        cursorRows.filter(cursor => isDiscussionCursorBehind(cursor, latestSeqByDiscussion))
            .map(cursor => ({ ...cursor, accountId: params.accountId })));
    return { participation: facts, attention: projectDiscussionAttentionForAccount({
        discussions: activeDiscussions, counts: counts.get(params.accountId), readable: readable ?? new Set<string>(), groupBy: "session",
    }) };
}
