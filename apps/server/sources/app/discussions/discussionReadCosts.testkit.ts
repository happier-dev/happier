import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { DISCUSSION_HTTP_PATHS_V1, DISCUSSION_LIST_ARCHIVE_ACCEPT_V1, DiscussionListResponseV1Schema } from '@happier-dev/protocol';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { db } from '@/storage/db';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import * as storage from '@/storage/prisma';
import { teamReachAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { computeAuthenticatedAccountActivityBadgeCount } from '@/app/activity/accountActivityBadge';
import { changeDeliveryMute } from '@/app/session/follow/sessionDeliveryMuteService';
import { archiveDiscussion, createDiscussion, postDiscussionMessage, renameDiscussion, restoreDiscussion } from './mutations';
import { getDiscussion, listDiscussions, readDiscussionMessages, readDiscussionSummaries } from './queries';
import { loadDiscussionAttentionForAccountsInTx, loadFirstClassDiscussionAttentionForAccountsInTx, readDiscussionAttention } from './attentionFacts';
import { resolveDiscussionDocSourcesInTx, type DiscussionDocSource } from './docPassages';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { observeLazyPrismaQuery } from '@/app/changes/accountPublicationContention.testkit';
import { executeDocReadV1 } from '@happier-dev/protocol/actions/executor/docCollaborationActions';
import { DiscussionListInputV1Schema } from '@happier-dev/protocol/discussions/actions';
import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createEnvPatcher } from '@/testkit/env';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createDiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import { DiscussionTitleV1Schema, DiscussionProducerV1StoredSchema } from '@happier-dev/protocol/discussions/content';
import { DiscussionReplyTargetV1Schema, type DiscussionAnchorV1, type DiscussionReplyTargetV1 } from '@happier-dev/protocol/discussions/replyTargets';
import { StoredDiscussionMessageAddressingSchema } from './discussionMessageAddressingStorage';
import { DocEditProposalDispositionV1Schema } from '@happier-dev/protocol/discussions/models';
import { StrictSessionStoredMessageContentEnvelopeSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { encodeDiscussionListCursorV1 } from './pagination';
import { listDiscussionParticipants, removeDiscussionGrant, setDiscussionGrant } from './accessService';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { admitDiscussionStoredMessage, DISCUSSION_MESSAGE_SELECT, DISCUSSION_SELECT, loadDiscussionKnownAccountActorFactsInTx, loadDiscussionViewerFactsInTx } from './projection';
import { admitDiscussionQuoteSourcesInTx, discussionQuoteSourceKey, resolveDiscussionQuoteReadabilityInTx, resolveDiscussionQuoteSourcesInTx, type DiscussionQuoteSource } from './quoteReadAdmission';
import { observePrismaReads } from '@/testkit/observePrismaReads';
import { DISCUSSION_DEFAULT_PAGE_SIZE_V1 } from '@happier-dev/protocol/discussions/api';
import type { DiscussionResult } from './serviceTypes';
import { observeDiscussionAttentionSql } from './discussionAttentionReadProfile.testkit';
import { setDiscussionReadCursor } from './readState';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { V2SessionListResponseSchema } from '@happier-dev/protocol/sessions/control/contract';

const authentication = createPresentUserSessionAccessAuthentication();
const body = { t: 'plain' as const, v: { v: 1, parts: [{ t: 'text', text: 'Message' }] } };
const evidence = { kind: 'plainDigest', digest: 'A'.repeat(43) };
const fixtureAccountIds: string[] = [];

/** Observe only the real DB transport. All queries, admission and projection execute unchanged. */
async function measure<T>(run: () => Promise<T>) {
    const reads: Array<{ model: string; rows: number }> = [];
    let transactions = 0;
    const observeQuery = (query: unknown, record: (result: unknown) => void) => observeLazyPrismaQuery(query,
        () => ({ started() {}, settled() {} }), undefined, async consume => {
            const result = await consume();
            record(result);
            return result;
        });
    const observe = (tx: Tx): Tx => new Proxy(tx, {
        get(target, property, receiver) {
            const delegate: unknown = Reflect.get(target, property, receiver);
            if ((property === '$queryRaw' || property === '$queryRawUnsafe') && typeof delegate === 'function') {
                return (...args: unknown[]) => observeQuery(Reflect.apply(delegate, target, args), result => {
                    // Transaction deadline probes are not resource reads.
                    const text = typeof args[0] === 'string' ? args[0] : String(Reflect.get(args[0] as object, 'sql'));
                    if (/Discussion/.test(text)) {
                        const summary = /^\s*SELECT\b[\s\S]*\bFROM\s+["`]DiscussionMessage["`]\s+m\s+WHERE\b/i.test(text);
                        const model = /WITH RECURSIVE/.test(text) ? 'ancestors' : summary ? 'summary' : 'raw';
                        reads.push({ model, rows: Array.isArray(result) ? result.length : 0 });
                    }
                });
            }
            if (typeof delegate === 'function') return delegate.bind(target);
            if ((!String(property).startsWith('discussion') && !['artifact', 'publicSessionShare', 'account'].includes(String(property)))
                || delegate === null || typeof delegate !== 'object') return delegate;
            return new Proxy(delegate, { get(owner, operation, delegateReceiver) {
                const method: unknown = Reflect.get(owner, operation, delegateReceiver);
                if (typeof method !== 'function' || !String(operation).startsWith('find')) return method;
                return (...args: unknown[]) => {
                    const select: unknown = args[0] && typeof args[0] === 'object' ? Reflect.get(args[0], 'select') : null;
                    const deliveryPolicy = property === 'account' && select && typeof select === 'object'
                        && Reflect.get(select, 'deliveryMutes') === true;
                    const query = Reflect.apply(method, owner, args);
                    if (property === 'account' && operation !== 'findMany' && !deliveryPolicy) return query;
                    return observeQuery(query, result => {
                        const ancestry = property === 'discussionMessage' && select && typeof select === 'object'
                            && Object.keys(select).length === 2 && Reflect.get(select, 'replyTargetV1') === true;
                        reads.push({ model: deliveryPolicy ? 'deliveryMutes' : ancestry ? 'ancestors' : String(property),
                            rows: Array.isArray(result) ? result.length : result ? 1 : 0 });
                    });
                };
            } });
        },
    });
    const original = db.$transaction;
    const sqliteRead = storage.withSqliteReadSnapshot;
    const sqlite = storage.getDbProviderFromEnv(process.env, 'postgres') === 'sqlite';
    const spy = sqlite ? vi.spyOn(storage, 'withSqliteReadSnapshot').mockImplementation((read, options) => {
        transactions++;
        return sqliteRead(tx => read(observe(tx)), options);
    }) : null;
    if (!sqlite) db.$transaction = new Proxy(original, { apply(target, receiver, args: unknown[]) {
        transactions++;
        const callback = args[0];
        return typeof callback !== 'function' ? Reflect.apply(target, receiver, args)
            : Reflect.apply(target, receiver, [(tx: Tx) => callback(observe(tx)), ...args.slice(1)]);
    } });
    try { return { result: await run(), reads, transactions }; }
    finally { spy?.mockRestore(); if (!sqlite) db.$transaction = original; }
}

async function account() {
    const row = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    fixtureAccountIds.push(row.id);
    return row;
}

async function seedDiscussions(ownerAccountId: string, count: number, extra: Readonly<{ lastMessageAt?: Date; anchorV1?: DiscussionAnchorV1 }> = {}) {
    const ids = Array.from({ length: count }, () => randomUUID());
    await db.discussion.createMany({ data: ids.map(id => ({ id, ownerAccountId, createdByAccountId: ownerAccountId,
        encryptionMode: 'plain', dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        creationLocalId: id, creationEqualityEvidenceV1: evidence,
        titleContent: { t: 'plain', v: { v: 1, title: 'Costs' } }, messageSeq: 1,
        lastMessageAt: extra.lastMessageAt ?? new Date(1_000),
        ...(extra.anchorV1 ? { anchorV1: extra.anchorV1 } : {}),
    })) });
    return ids;
}

export function discussionSenderMuteContract() {
    it('pages past muted sender rows, keeps an open decision, and drops muted-only badge pressure', async () => {
        const { id: accountId } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const actor = { actorAccountId: accountId, authentication };
        try {
            const session = await db.session.create({
                data: { accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
            });
            const artifact = await createArtifact({ actorUserId: accountId, artifactId: randomUUID(),
                header: decodeBase64(encodePlainArtifactStoredContent({ title: 'Plan', kind: 'markdown' })),
                body: decodeBase64(encodePlainArtifactStoredContent({ body: 'Before' })),
                dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            });
            if (!artifact.ok) throw new Error(artifact.error);
            const doc = { ref: { kind: 'doc' as const, serverId: 'home-a', artifactId: artifact.artifact.id },
                revision: { headerVersion: 1, bodyVersion: 1 } };
            const created = await createDiscussion({ ...actor, request: {
                creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Plan review' } },
                firstMessage: { localId: randomUUID(), content: body, mentionedAccountIds: [] },
            } });
            if (!created.ok) throw new Error(created.error);
            const discussionId = created.value.discussion.id;
            const [mutedOnlyId] = await seedDiscussions(accountId, 1, { lastMessageAt: new Date(6_000) });
            const producerV1 = { v: 1, kind: 'agent', sessionId: session.id };
            const proposal = await postDiscussionMessage({ ...actor, discussionId, request: {
                localId: randomUUID(), mentionedAccountIds: [], replyTarget: { kind: 'doc_passage', doc },
                content: { t: 'plain', v: { kind: 'doc_edit_proposal', proposal: { target: { ...doc,
                    range: { start: 0, end: 6 }, quote: 'Before' }, baseRevision: doc.revision,
                    before: 'Before', after: 'After', reason: 'Clarify' } } },
            } });
            if (!proposal.ok) throw new Error(proposal.error);
            const proposalId = proposal.value.message.id;
            // Keep the open, already-read decision between the ordinary rows in timestamp order.
            await db.discussionMessage.update({ where: { id: proposalId }, data: { producerV1, createdAt: new Date(3_000) } });
            await setDiscussionReadCursor({ ...actor, discussionId, lastReadSeq: proposal.value.message.seq });
            const unmutedId = randomUUID();
            await db.discussionMessage.createMany({ data: [
                { id: unmutedId, discussionId, seq: 3, localId: randomUUID(), authorAccountId: null,
                    content: body, requestEqualityEvidenceV1: evidence, createdAt: new Date(2_000) },
                ...[4, 5, 6].map(seq => ({ discussionId: seq === 6 ? mutedOnlyId : discussionId,
                    seq: seq === 6 ? 1 : seq, localId: randomUUID(), authorAccountId: null,
                    producerV1, content: body, requestEqualityEvidenceV1: evidence, createdAt: new Date(seq * 1_000) })),
            ] });
            await db.discussion.update({ where: { id: discussionId }, data: { messageSeq: 5, lastMessageAt: new Date(5_000) } });
            await db.discussionReadState.create({ data: { discussionId: mutedOnlyId, accountId, lastReadSeq: 0 } });

            const badge = () => computeAuthenticatedAccountActivityBadgeCount(accountId, authentication);
            expect(await badge()).toBe(2);
            expect(await changeDeliveryMute({ accountId, authentication, operation: 'set',
                receiver: { kind: 'account' }, scope: { kind: 'sender_session', sessionId: session.id } }))
                .toMatchObject({ ok: true, value: { changed: true } });
            expect.soft(await badge()).toBe(1);
            const myWork = await listDiscussions({ ...actor, scope: 'myWork' });
            if (!myWork.ok) throw new Error(myWork.error);
            expect.soft(myWork.value.discussions.find(row => row.id === discussionId)).toMatchObject({
                unreadCount: 1, latestMessage: { id: unmutedId },
            });
            const mutedOnly = myWork.value.discussions.find(row => row.id === mutedOnlyId);
            expect.soft(mutedOnly).toMatchObject({ unreadCount: 0 });
            expect.soft(mutedOnly?.latestMessage.content).toBeUndefined();

            const read = async (cursor?: string) => {
                const result = await readDiscussionAttention({ ...actor, limit: 1, cursor });
                if (!result.ok) throw new Error(result.error);
                return { nextCursor: result.value.nextCursor, occurrences: result.value.discussions.flatMap(entry =>
                    entry.occurrences.map(({ message, type }) => ({ id: message.id, type }))) };
            };
            const first = await read();
            expect(first).toEqual({ nextCursor: expect.any(String), occurrences: [{ id: proposalId, type: 'decision' }] });
            expect(await read(first.nextCursor!)).toEqual({ nextCursor: null, occurrences: [{ id: unmutedId, type: 'update' }] });
        } finally {
            await db.artifact.deleteMany({ where: { accountId } });
            await db.session.deleteMany({ where: { accountId } });
            await db.account.delete({ where: { id: accountId } });
        }
    });
}

/** Same deciding owner contracts run against disposable PostgreSQL and SQLite. */
export function discussionReadCostContracts() {
    const sqlProfile = observeDiscussionAttentionSql();
    afterAll(() => sqlProfile.restore());
    afterEach(async () => {
        const ids = fixtureAccountIds.splice(0);
        await db.artifact.deleteMany({ where: { accountId: { in: ids } } });
        await db.sessionMessage.deleteMany({ where: { session: { accountId: { in: ids } } } });
        await db.session.deleteMany({ where: { accountId: { in: ids } } });
        await db.account.deleteMany({ where: { id: { in: ids } } });
    });

    it.each([2, 20])('reuses ordered direct grants for a signed list and Attention over %i Discussions', async count => {
        const owner = await account(), teamOnly = await account();
        const team = await db.team.create({ data: { name: 'Summary roster fixture' } });
        try {
            await db.teamMembership.create({ data: { teamId: team.id, accountId: teamOnly.id, role: 'member', status: 'active' } });
            const ids = await seedDiscussions(owner.id, count);
            const expected = new Map<string, string[]>();
            for (const discussionId of ids) {
                const recipients = [await account(), await account()].map(row => row.id).sort();
                await db.discussionGrant.createMany({ data: [
                    ...[...recipients].reverse().map(accountId => ({ principalKind: 'account' as const,
                        discussionId, accountId, createdByAccountId: owner.id, accessLevel: 'view' as const })),
                    { principalKind: 'team', discussionId, teamId: team.id, createdByAccountId: owner.id, accessLevel: 'view' },
                ] });
                expected.set(discussionId, [owner.id, ...recipients]);
            }
            await db.discussionMessage.createMany({ data: ids.map(discussionId => ({ discussionId, seq: 1,
                localId: randomUUID(), authorAccountId: null, requestEqualityEvidenceV1: evidence,
                content: body, createdAt: new Date(1_000) })) });
            await db.discussionReadState.createMany({ data: ids.map(discussionId => ({ discussionId, accountId: owner.id, lastReadSeq: 0 })) });
            const input = { actorAccountId: owner.id, authentication, limit: count };
            const list = await sqlProfile.measure(() => measure(() => listDiscussions(input)));
            const attention = await sqlProfile.measure(() => measure(() => readDiscussionAttention(input)));
            const listResult = list.result.result, attentionResult = attention.result.result;
            if (!listResult.ok) throw new Error(listResult.error);
            if (!attentionResult.ok) throw new Error(attentionResult.error);
            for (const summaries of [listResult.value.discussions, attentionResult.value.discussions.map(row => row.discussion)]) {
                expect(new Map(summaries.map(row => [row.id, row.participantAccounts?.map(actor => actor.accountId)]))).toEqual(expected);
                expect(summaries.every(row => row.latestMessage.authorAccountId === null && row.latestMessage.accountActor === null)).toBe(true);
            }
            const counts = [list, attention].map(({ result, statements }) => ({
                directGrantReads: result.reads.filter(({ model }) => model === 'discussionGrant').length,
                selects: statements.filter(({ sql }) => /^\s*(SELECT|WITH)\b/i.test(sql)).length,
                writes: statements.filter(({ sql }) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql)).length,
            }));
            console.info('DISCUSSION_SUMMARY_GRANTS', JSON.stringify({ count, list: counts[0], attention: counts[1] }));
            expect(counts.map(({ directGrantReads, writes }) => ({ directGrantReads, writes })))
                .toEqual([{ directGrantReads: 0, writes: 0 }, { directGrantReads: 0, writes: 0 }]);
        } finally {
            await db.team.delete({ where: { id: team.id } });
        }
    });

    it('loads missing Task grant facts alongside complete ordinary facts and keeps exact refusals private', async () => {
        const owner = await account(), recipient = await account(), outsider = await account();
        const actor = { actorAccountId: owner.id, authentication };
        const request = () => ({ creationLocalId: randomUUID(), titleContent: { t: 'plain' as const, v: { v: 1, title: 'Mixed summaries' } },
            firstMessage: { localId: randomUUID(), content: body, mentionedAccountIds: [] } });
        const ordinary = await createDiscussion({ ...actor, request: request() });
        const taskId = randomUUID();
        await db.userKVStore.create({ data: { accountId: owner.id, key: `todo.${taskId}`,
            value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: taskId, title: 'Owned task' } })) } });
        const task = await createDiscussion({ ...actor, request: { ...request(), anchor: { kind: 'task',
            entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, owner.id) },
        } } });
        const foreign = await createDiscussion({ ...actor, actorAccountId: outsider.id, request: request() });
        if (!ordinary.ok || !task.ok || !foreign.ok) throw new Error('Discussion fixture creation failed');
        const ordinaryId = ordinary.value.discussion.id, taskDiscussionId = task.value.discussion.id, foreignId = foreign.value.discussion.id;
        const principal = { kind: 'account' as const, accountId: recipient.id };
        await makeShareEligibleForTest(owner.id, recipient.id);
        const mutation = { ...actor, discussionId: ordinaryId };
        expect(await setDiscussionGrant({ ...mutation, request: { principal, accessLevel: 'view' } })).toMatchObject({
            ok: true, value: { changed: true, grants: [expect.objectContaining({ principal, accessLevel: 'view' })] },
        });
        const capture = await sqlProfile.measure(() => measure(async () => {
            const mixed = await readDiscussionSummaries({ ...actor, discussionIds: [ordinaryId, foreignId, taskDiscussionId] });
            const reverse = await readDiscussionSummaries({ ...actor, discussionIds: [taskDiscussionId, foreignId, ordinaryId] });
            return [mixed, reverse];
        }));
        for (const result of capture.result.result) {
            if (!result.ok) throw new Error(result.error);
            expect(new Map(result.value.discussions.map(row => [row.id, row.participantAccounts?.map(item => item.accountId)])))
                .toEqual(new Map([[ordinaryId, [owner.id, recipient.id]], [taskDiscussionId, [owner.id]]]));
            expect(result.value.refusals).toBeUndefined();
        }
        expect(await getDiscussion({ ...actor, discussionId: foreignId })).toEqual({ ok: false, error: 'discussion_not_found' });
        expect(await getDiscussion({ ...actor, discussionId: taskDiscussionId })).toMatchObject({
            ok: true, value: { discussion: { id: taskDiscussionId, participantAccounts: [expect.objectContaining({ accountId: owner.id })] } },
        });
        expect(await removeDiscussionGrant({ ...mutation, request: { principal } })).toMatchObject({ ok: true, value: { changed: true, grants: [] } });
        expect(await getDiscussion({ ...actor, discussionId: ordinaryId })).toMatchObject({
            ok: true, value: { discussion: { participantAccounts: [expect.objectContaining({ accountId: owner.id })] } },
        });
        const directGrantRows = capture.result.reads.filter(({ model }) => model === 'discussionGrant').map(({ rows }) => rows);
        const writes = capture.statements.filter(({ sql }) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql)).length;
        console.info('DISCUSSION_SUMMARY_MISSING_GRANTS', JSON.stringify({ directGrantRows, writes }));
        expect({ directGrantRows, writes }).toEqual({ directGrantRows: [0, 0], writes: 0 });
    });

    it('R3-02 transfers and admits only historical requester candidates', async () => {
        const owner = await account(), author = await account(), requester = await account();
        const [unattributedId, attributedId] = await seedDiscussions(owner.id, 2);
        const serverId = await getOrCreateServerIdentityId();
        const agent = { v: 1, kind: 'agent', sessionId: 'agent-session' };
        const attribution = { requestRef: 'request', requester: { serverId, accountId: requester.id },
            persona: { serverId, sessionId: agent.sessionId }, origin: null };
        const requesterVariants = [
            { ...agent, actionRequestAttributionV1: attribution },
            { ...agent, runId: 'run', toolCallId: 'tool',
                sourceSession: { sourceSessionId: agent.sessionId, sourceTurnId: 'turn', via: 'action' },
                replyReturn: { serverId, requestLocalId: 'request', outcome: 'answer' },
                actionRequestAttributionV1: { ...attribution, storedExtension: true,
                    requester: { ...attribution.requester, storedExtension: true },
                    origin: { kind: 'session', session: attribution.persona, messageId: 'original' } }, storedExtension: true },
            { ...agent, actionRequestAttributionV1: { ...attribution,
                origin: { kind: 'discussion', discussion: { serverId, discussionId: attributedId }, messageId: 'original' } } },
        ];
        const workflow = { v: 1, kind: 'workflow', runId: 'run', invocationRecordId: 'invocation', invocationAttempt: '1',
            execution: { kind: 'detached_run', executionRunId: 'run' }, outcome: 'answer' };
        const unattributed = Array.from({ length: 60 }, (_, index) => [agent, workflow,
            { ...agent, actionRequestAttributionV1: { ...attribution, requester: null } }][index % 3]!);
        for (const producer of [...requesterVariants, ...unattributed]) {
            expect(DiscussionProducerV1StoredSchema.safeParse(producer).success).toBe(true);
        }
        await db.discussionMessage.createMany({ data: [
            ...unattributed.map((producerV1, index) => ({ discussionId: unattributedId, seq: index + 1, producerV1 })),
            ...requesterVariants.map((producerV1, index) => ({ discussionId: attributedId, seq: index + 1, producerV1 })),
        ].map(row => ({ ...row, localId: randomUUID(), authorAccountId: author.id, requestEqualityEvidenceV1: evidence, content: body })) });

        const read = async (discussionId: string, cached: boolean) => {
            const row = cached ? await db.discussionMessage.findFirstOrThrow({ where: { discussionId, seq: 1 }, select: DISCUSSION_MESSAGE_SELECT }) : null;
            const admitted = row ? admitDiscussionStoredMessage(row, 'plain') : null;
            if (admitted && !admitted.ok) throw new Error(admitted.error);
            const admissions = admitted ? new Map([[admitted.value.id, admitted.value]]) : undefined;
            const parser = vi.spyOn(DiscussionProducerV1StoredSchema, 'safeParse');
            try {
                const measured = await sqlProfile.measure(() => inReadSnapshot(tx => loadDiscussionKnownAccountActorFactsInTx(tx, [discussionId], admissions)));
                const history = measured.statements.filter(statement => /\bFROM\b[^]*?["`]DiscussionMessage["`]/i.test(statement.sql));
                const counts = { statements: history.length, producerRows: history.find(statement => /producerV1/.test(statement.sql))?.rows,
                    producerParses: parser.mock.calls.length };
                console.info('DISCUSSION_R3_HISTORY', JSON.stringify(counts));
                expect(measured.result.recentAuthorAccountIdsByDiscussion.get(discussionId)).toEqual([author.id]);
                return { counts, subjects: measured.result.subjectsByDiscussion.get(discussionId) };
            } finally { parser.mockRestore(); }
        };
        const attributed = await read(attributedId, false);
        expect(attributed.subjects).toEqual(expect.arrayContaining([{ discussionId: attributedId, accountId: requester.id, serverId }]));
        expect(attributed.counts).toEqual({ statements: 2, producerRows: 3, producerParses: 3 });
        const missing = await read(unattributedId, true);
        expect(missing.subjects).toEqual([{ discussionId: unattributedId, accountId: author.id }]);
        expect(missing.counts).toEqual({ statements: 2, producerRows: 0, producerParses: 0 });
    });

    it('R3-07 reads one private cursor and one exact unread summary aggregate', async () => {
        const viewer = await account(), other = await account();
        const [discussionId, zeroId, untrackedId] = await seedDiscussions(viewer.id, 3);
        const posts = [
            { authorAccountId: other.id, mention: viewer.id }, // at the cursor floor
            { authorAccountId: viewer.id, mention: viewer.id }, // self-human
            { authorAccountId: null, mention: viewer.id },
            { authorAccountId: viewer.id, mention: viewer.id, producerV1: { v: 1, kind: 'agent', sessionId: 'agent' } },
            { authorAccountId: other.id, mention: other.id },
        ];
        await db.discussionMessage.createMany({ data: posts.map(({ mention: _, ...row }, index) => ({ ...row, discussionId,
            seq: index + 1, localId: randomUUID(), requestEqualityEvidenceV1: evidence, content: body })) });
        const rows = await db.discussionMessage.findMany({ where: { discussionId }, orderBy: { seq: 'asc' } });
        await db.discussionMessageMention.createMany({ data: rows.map((row, index) => ({ messageId: row.id, accountId: posts[index]!.mention })) });
        await db.discussion.update({ where: { id: discussionId }, data: { messageSeq: rows.length } });
        await db.discussionMessage.createMany({ data: [zeroId, untrackedId].map(id => ({ discussionId: id, seq: 1,
            localId: randomUUID(), authorAccountId: other.id, requestEqualityEvidenceV1: evidence, content: body })) });
        await db.discussionReadState.createMany({ data: [{ discussionId, accountId: viewer.id, lastReadSeq: 1 },
            { discussionId: zeroId, accountId: viewer.id, lastReadSeq: 1 }, { discussionId: untrackedId, accountId: other.id, lastReadSeq: 0 }] });
        const isUnreadAggregate = (sql: string) => /COUNT\(/i.test(sql) && /["`]DiscussionMessage["`]/i.test(sql);
        const measured = await sqlProfile.measure(() => listDiscussions({ actorAccountId: viewer.id, authentication }), isUnreadAggregate);
        expect(measured.result).toMatchObject({ ok: true, value: { discussions: expect.arrayContaining([
            expect.objectContaining({ id: discussionId, lastReadSeq: 1, unreadCount: 3, unreadMentionCount: 2 }),
            expect.objectContaining({ id: zeroId, lastReadSeq: 1, unreadCount: 0, unreadMentionCount: 0 }),
            expect.objectContaining({ id: untrackedId, lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0 }),
        ]) } });
        const aggregates = measured.statements.filter(({ sql }) => isUnreadAggregate(sql));
        const cursorReads = measured.statements.filter(({ sql }) => /\bFROM\b[^]*?["`]DiscussionReadState["`]/i.test(sql)).length;
        console.info('DISCUSSION_R3_UNREAD', JSON.stringify({ cursorReads, aggregates: aggregates.length,
            plans: aggregates.flatMap(({ plan }) => plan ?? []) }));
        const untracked = await sqlProfile.measure(() => getDiscussion({ actorAccountId: viewer.id, authentication, discussionId: untrackedId }));
        expect(untracked.result).toMatchObject({ ok: true, value: { discussion: { lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0 } } });
        expect(untracked.statements.filter(({ sql }) => isUnreadAggregate(sql))).toHaveLength(0);
        // The listing finds comments through the positions their readers hold, and the page reads its own.
        expect({ cursorReads, aggregates: aggregates.length }).toEqual({ cursorReads: 2, aggregates: 1 });
    });

    it('aggregates unread and mention counts once across Accounts with different private cursors', async () => {
        const owner = await account(), member = await account(), current = await account(), revoked = await account();
        const [discussionId] = await seedDiscussions(owner.id, 1);
        await db.discussionGrant.createMany({ data: [member, current].map(recipient => ({
            discussionId, principalKind: 'account', accountId: recipient.id, createdByAccountId: owner.id, accessLevel: 'view',
        })) });
        const posts = [
            { authorAccountId: owner.id, mention: current.id },
            { authorAccountId: member.id, mention: owner.id },
            { authorAccountId: owner.id, mention: member.id },
        ];
        await db.discussionMessage.createMany({ data: posts.map(({ authorAccountId }, i) => ({
            discussionId, seq: i + 1, localId: randomUUID(), authorAccountId, requestEqualityEvidenceV1: evidence, content: body,
        })) });
        const messages = await db.discussionMessage.findMany({ where: { discussionId }, orderBy: { seq: 'asc' } });
        await db.discussionMessageMention.createMany({ data: messages.map((message, i) => ({
            messageId: message.id, accountId: posts[i]!.mention,
        })) });
        await db.discussion.update({ where: { id: discussionId }, data: { messageSeq: messages.length } });
        await db.discussionReadState.createMany({ data: [
            { discussionId, accountId: owner.id, lastReadSeq: 0 },
            { discussionId, accountId: member.id, lastReadSeq: 1 },
            { discussionId, accountId: current.id, lastReadSeq: 3 },
            { discussionId, accountId: revoked.id, lastReadSeq: 0 },
        ] });
        const discussions = await db.discussion.findMany({ where: { id: discussionId },
            select: { id: true, anchorSessionId: true, lastMessageAt: true, messageSeq: true } });
        const read = (accountIds: readonly string[]) => sqlProfile.measure(() => inReadSnapshot(tx =>
            loadFirstClassDiscussionAttentionForAccountsInTx(tx, { accountIds, discussions, authentication })));
        const one = await read([owner.id]);
        const several = await read([owner.id, member.id, current.id, revoked.id]);
        expect(several.result.get(owner.id)).toEqual(one.result.get(owner.id));
        for (const actor of [owner, member]) {
            expect(several.result.get(actor.id)?.get(discussionId)).toMatchObject({ unreadConversationCount: 1, unreadMentionCount: 1 });
        }
        expect(several.result.get(current.id)?.get(discussionId)).toMatchObject({ unreadConversationCount: 0, unreadMentionCount: 0 });
        expect(several.result.get(revoked.id)?.has(discussionId)).toBe(false);
        const aggregateCount = (profile: typeof several) => profile.statements.filter(({ sql }) =>
            /COUNT\(/i.test(sql) && /["`]DiscussionMessage["`]/i.test(sql)).length;
        const aggregates = { one: aggregateCount(one), several: aggregateCount(several) };
        console.info('DISCUSSION_MULTI_ACCOUNT_UNREAD', JSON.stringify(aggregates));
        expect(aggregates).toEqual({ one: 1, several: 1 });
    });

    it('skips unread SQL on caught-up Session pages and Account batches until a new message arrives', async () => {
        const owner = await account(), peer = await account();
        await makeShareEligibleForTest(owner.id, [peer.id]);
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain',
            metadata: JSON.stringify({ t: 'plain', v: {} }),
        } });
        await db.accountSessionReadState.create({ data: {
            accountId: owner.id, sessionId: session.id, lastViewedSessionSeq: 0,
        } });
        const created = await createDiscussion({ actorAccountId: owner.id, authentication, request: {
            creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Session attention' } },
            anchor: { kind: 'session', sessionId: session.id },
            participants: [{ kind: 'account', accountId: peer.id }],
            firstMessage: { localId: randomUUID(), content: body, mentionedAccountIds: [] },
        } });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const markRead = async (actorAccountId: string, lastReadSeq: number) => {
            expect(await setDiscussionReadCursor({ actorAccountId, authentication, discussionId, lastReadSeq }))
                .toMatchObject({ ok: true, value: { lastReadSeq } });
        };
        await markRead(owner.id, created.value.firstMessage.seq);
        await markRead(peer.id, created.value.firstMessage.seq);

        await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
            const aggregateCount = (statements: readonly { sql: string }[]) => statements.filter(({ sql }) =>
                /COUNT\(\*\) AS ["`]unreadCount["`]/i.test(sql)).length;
            const readSession = async () => {
                const profile = await sqlProfile.measure(() => app.inject({
                    method: 'GET', url: '/v2/sessions?limit=1', headers: { 'x-test-user-id': owner.id },
                }));
                expect(profile.result.statusCode).toBe(200);
                const page = V2SessionListResponseSchema.parse(profile.result.json());
                expect(page.sessions.map(row => row.id)).toEqual([session.id]);
                return { attention: page.sessions[0]?.viewer?.attention, aggregates: aggregateCount(profile.statements) };
            };
            const readBatch = async () => {
                const profile = await sqlProfile.measure(() => inReadSnapshot(tx =>
                    loadDiscussionAttentionForAccountsInTx(tx, { accountIds: [owner.id, peer.id], sessionIds: [session.id], authentication: teamReachAuthentication() })));
                return { attention: profile.result, aggregates: aggregateCount(profile.statements) };
            };
            const caughtUpSession = await readSession();
            const caughtUpBatch = await readBatch();
            expect(caughtUpSession.attention).toMatchObject({ needsAttention: false, reasons: [] });
            for (const actor of [owner, peer]) {
                expect(caughtUpBatch.attention.get(actor.id)?.get(session.id)).toMatchObject({
                    unreadConversationCount: 0, unreadMentionCount: 0,
                });
            }

            const posted = await postDiscussionMessage({ actorAccountId: peer.id, authentication, discussionId, request: {
                localId: randomUUID(), content: body, mentionedAccountIds: [owner.id],
            } });
            if (!posted.ok) throw new Error(posted.error);
            await markRead(peer.id, posted.value.message.seq);
            const behindSession = await readSession();
            const mixedBatch = await readBatch();
            expect(behindSession.attention).toMatchObject({ needsAttention: true, reasons: ['mentioned', 'unread_discussion'] });
            expect(mixedBatch.attention.get(owner.id)?.get(session.id)).toMatchObject({
                unreadConversationCount: 1, unreadMentionCount: 1,
            });
            expect(mixedBatch.attention.get(peer.id)?.get(session.id)).toMatchObject({
                unreadConversationCount: 0, unreadMentionCount: 0,
            });
            const aggregates = { caughtUpSession: caughtUpSession.aggregates, caughtUpBatch: caughtUpBatch.aggregates,
                behindSession: behindSession.aggregates, mixedBatch: mixedBatch.aggregates };
            console.info('SESSION_DISCUSSION_ATTENTION_SQL', JSON.stringify(aggregates));
            expect(aggregates).toEqual({ caughtUpSession: 0, caughtUpBatch: 0, behindSession: 1, mixedBatch: 1 });
        });
    });

    it.each(['R3-08', 'R3-15'] as const)('%s posts with an exact audience and no message refetch', async finding => {
        const owner = await account();
        const [discussionId] = await seedDiscussions(owner.id, 1);
        const input = { actorAccountId: owner.id, authentication, discussionId,
            request: { localId: randomUUID(), content: body, mentionedAccountIds: [] } };
        const measured = await sqlProfile.measure(() => postDiscussionMessage(input));
        expect(measured.result).toMatchObject({ ok: true, value: { message: { content: body, mentionedAccountIds: [],
            accountActor: { accountId: owner.id, accessibility: 'current' } } } });
        expect(await postDiscussionMessage(input)).toEqual(measured.result);
        expect(await postDiscussionMessage({ ...input, request: { ...input.request, content: { ...body, v: { ...body.v, parts: [{ t: 'text', text: 'Changed' }] } } } }))
            .toEqual({ ok: false, error: 'discussion_idempotency_conflict' });
        const statements = measured.statements.map(statement => statement.sql);
        const isMessageInsert = (sql: string) => /\bINSERT\s+INTO\s+(?:["`]\w+["`]\.)?["`]DiscussionMessage["`]/i.test(sql);
        const inserts = statements.filter(isMessageInsert).length;
        const afterInsert = statements.slice(statements.findIndex(isMessageInsert) + 1);
        const messageRefetches = afterInsert.filter(sql => /\bFROM\s+(?:["`]\w+["`]\.)?["`]DiscussionMessage["`]/i.test(sql)).length;
        const actorProjection = afterInsert.findIndex(sql => /["`]username["`]/i.test(sql) && /\bFROM\s+(?:["`]\w+["`]\.)?["`]Account["`]/i.test(sql));
        expect(actorProjection).toBeGreaterThanOrEqual(0);
        const isAudienceRead = (sql: string) => /\bFROM\s+(?:["`]\w+["`]\.)?["`]Discussion["`]/i.test(sql);
        const postEffectResolutions = afterInsert.slice(0, actorProjection).filter(isAudienceRead).length;
        const terminalResolutions = afterInsert.slice(actorProjection + 1).filter(isAudienceRead).length;
        console.info('DISCUSSION_R3_POST', JSON.stringify({ finding, statements: statements.length, inserts, messageRefetches, postEffectResolutions, terminalResolutions }));
        // Where writers overlap, the publication reads the audience again under its Account locks.
        const publicationRechecks = storage.getDbProviderFromEnv(process.env, 'postgres') === 'postgres' ? 1 : 0;
        if (finding === 'R3-08') expect({ postEffectResolutions, terminalResolutions }).toEqual({ postEffectResolutions: 0, terminalResolutions: publicationRechecks });
        else expect({ inserts, messageRefetches }).toEqual({ inserts: 1, messageRefetches: 0 });
    });

    it('projects management responses without selecting the full Discussion again', async () => {
        const owner = await account(), stranger = await account();
        const created = await createDiscussion({ actorAccountId: owner.id, authentication, request: {
            creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Initial' } },
            firstMessage: { localId: randomUUID(), content: body, mentionedAccountIds: [] },
        } });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const input = { actorAccountId: owner.id, authentication, discussionId };
        const titleContent = { t: 'plain' as const, v: { v: 1, title: 'Renamed' } };
        const results = [];
        for (const [intent, mutate, discussion] of [
            ['rename', () => renameDiscussion({ ...input, titleContent }), { titleContent }],
            ['archive', () => archiveDiscussion(input), { archivedAt: expect.any(Number) }],
            ['restore', () => restoreDiscussion(input), { archivedAt: null }],
        ] as const) {
            const measured = await sqlProfile.measure(mutate);
            expect(measured.result).toMatchObject({ ok: true, value: { discussion } });
            const fullSelects = measured.statements.filter(({ sql }) => /^SELECT\b/i.test(sql)
                && /["`]titleContent["`]/i.test(sql) && /\bFROM\s+(?:["`]\w+["`]\.)?["`]Discussion["`]/i.test(sql)).length;
            results.push({ intent, fullSelects, statements: measured.statements.length });
        }
        expect(await renameDiscussion({ ...input, actorAccountId: stranger.id, titleContent }))
            .toEqual({ ok: false, error: 'discussion_not_found' });
        console.info('DISCUSSION_MANAGE_SQL', JSON.stringify(results));
        expect(results.map(({ fullSelects }) => fullSelects)).toEqual([1, 1, 1]);
    });

    it('bounds attention SQL across revoked candidate windows on a populated server', async () => {
        const viewer = await account(), author = await account(), stranger = await account(), encryptedOwner = await account();
        const team = await db.team.create({ data: { name: 'Attention fixture' } });
        try {
            const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: viewer.id, role: 'member', status: 'suspended' } });
            const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Attention group') } });
            await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: member.id, nativeContribution: true } });
            const [teamId, groupId, ordinaryId, archivedId] = await seedDiscussions(author.id, 4);
            const personal = await seedDiscussions(viewer.id, 120);
            const unrelated = await seedDiscussions(stranger.id, 2_500);
            const [keylessId] = await seedDiscussions(encryptedOwner.id, 1);
            const keys = tweetnacl.box.keyPair();
            await db.account.update({ where: { id: encryptedOwner.id }, data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(keys.publicKey) } });
            await db.discussion.update({ where: { id: keylessId }, data: { encryptionMode: 'e2ee', dataEncryptionKey: new Uint8Array([1]),
                titleContent: { t: 'encrypted', c: 'AA==' } } });
            await db.discussion.update({ where: { id: archivedId }, data: { archivedAt: new Date(2_000) } });
            await db.discussionGrant.createMany({ data: [
                { discussionId: teamId, principalKind: 'team', teamId: team.id, createdByAccountId: author.id, accessLevel: 'view' },
                { discussionId: groupId, principalKind: 'group', teamGroupId: group.id, createdByAccountId: author.id, accessLevel: 'view' },
                { discussionId: ordinaryId, principalKind: 'account', accountId: viewer.id, createdByAccountId: author.id, accessLevel: 'view' },
                { discussionId: archivedId, principalKind: 'account', accountId: viewer.id, createdByAccountId: author.id, accessLevel: 'view' },
                { discussionId: keylessId, principalKind: 'account', accountId: viewer.id, createdByAccountId: encryptedOwner.id, accessLevel: 'view' },
            ] });
            const post = (discussionId: string, count: number, offset: number) => Array.from({ length: count }, (_, index) => {
                const id = randomUUID();
                return { id, discussionId, localId: id, seq: index + 1, createdAt: new Date(offset + index),
                    authorAccountId: author.id, content: discussionId === keylessId ? { t: 'encrypted' as const, c: 'AA==' } : body,
                    requestEqualityEvidenceV1: evidence };
            });
            for (let index = 0; index < unrelated.length; index += 100) {
                await db.discussionMessage.createMany({ data: unrelated.slice(index, index + 100).flatMap(id => post(id, 12, 5_000)) });
            }
            const history = post(personal[0]!, 3_000, 1_000);
            await db.discussionMessage.createMany({ data: history.slice(1) });
            await db.discussion.update({ where: { id: personal[0] }, data: { messageSeq: history.length } });
            const visible = post(ordinaryId, 8, 1_000);
            await db.discussionMessage.createMany({ data: [...visible, ...post(teamId, 28, 3_000), ...post(groupId, 28, 4_000),
                ...post(archivedId, 8, 5_000), ...post(keylessId, 8, 6_000), ...personal.flatMap(id => post(id, 1, 1_000))] });
            await db.discussion.update({ where: { id: ordinaryId }, data: { messageSeq: 8 } });
            await db.discussion.updateMany({ where: { id: { in: [teamId, groupId] } }, data: { messageSeq: 28 } });
            await db.discussionReadState.createMany({ data: [ordinaryId, teamId, groupId, archivedId, keylessId, unrelated[0]!, ...personal]
                .map(discussionId => ({ discussionId, accountId: viewer.id,
                    lastReadSeq: discussionId === personal[0] ? history.length : personal.includes(discussionId) ? 1 : 0 })) });
            const postgres = storage.getDbProviderFromEnv(process.env, 'postgres') === 'postgres';
            const isCandidateRead = (sql: string) => sql.includes('candidate_discussions AS');
            if (postgres || process.env.HAPPIER_PROFILE_DISCUSSION_ATTENTION === '1') await db.$executeRawUnsafe('ANALYZE');
            const read = () => readDiscussionAttention({ actorAccountId: viewer.id, authentication, limit: 6 });
            const expected = visible.slice(2).reverse().map(row => row.id);
            const occurrences = (result: Awaited<ReturnType<typeof read>>) => {
                if (!result.ok) throw new Error(result.error);
                return result.value.discussions.flatMap(entry => entry.occurrences.map(occurrence => occurrence.message.id));
            };
            const warm = await read();
            expect(occurrences(warm)).toEqual(expected);
            const profile = await sqlProfile.measure(read, postgres ? isCandidateRead : undefined);
            expect(profile.result).toEqual(warm);
            expect(profile.result).toMatchObject({ ok: true, value: { incomplete: true, nextCursor: expect.any(String) } });
            if (process.env.HAPPIER_PROFILE_DISCUSSION_ATTENTION === '1') {
                console.info('DISCUSSION_ATTENTION_PROFILE', JSON.stringify({ ms: profile.ms, statements: profile.statements }));
            }
            await db.teamMembership.update({ where: { id: member.id }, data: { status: 'active' } });
            // The current Group grant now admits the newest messages. Restoring
            // membership must change results immediately on the next snapshot.
            const granted = await read();
            expect(granted).toMatchObject({ ok: true, value: { discussions: [{ discussion: { id: groupId } }] } });
            expect(occurrences(granted)).toHaveLength(6);
            expect(profile.statements.length).toBeGreaterThan(0);
            expect(profile.statements.length).toBeLessThanOrEqual(55);
            const candidateReads = profile.statements.filter(statement => isCandidateRead(statement.sql));
            // One page, and one more only while it holds fewer than the wanted messages.
            expect(candidateReads.length).toBeGreaterThan(0);
            expect(candidateReads.length).toBeLessThanOrEqual(2);
            if (postgres) {
                type ExplainNode = {
                    'Relation Name'?: string; 'Rows Removed by Filter'?: number;
                    'Actual Loops': number; Plans?: ExplainNode[];
                };
                const rawPlan = candidateReads[0]?.plan?.[0]?.[0];
                expect(typeof rawPlan).toBe('string');
                const [{ Plan: plan }] = JSON.parse(String(rawPlan)) as Array<{ Plan: ExplainNode }>;
                const rejectedMessageRows = (node: ExplainNode): number =>
                    (node['Relation Name'] === 'DiscussionMessage'
                        ? (node['Rows Removed by Filter'] ?? 0) * node['Actual Loops'] : 0)
                    + (node.Plans ?? []).reduce((total, child) => total + rejectedMessageRows(child), 0);
                // EXPLAIN rounds per-loop averages. Allow one row of noise per candidate Discussion.
                expect.soft(rejectedMessageRows(plan)).toBeLessThan(personal.length + 8);
            }
            expect.soft(profile.statements.filter(statement => /^\s*SELECT\b.*\bFROM\s+["`](?:public|main)["`]\.["`]DiscussionReadState["`]/is
                .test(statement.sql))).toHaveLength(0);
            // The summary roster and page messages share one Account-profile read.
            expect(profile.statements.filter(statement => /FROM\s+["`](?:public|main)["`]\.["`]Account["`]/i.test(statement.sql)
                && statement.sql.includes('avatar'))).toHaveLength(1);
        } finally {
            await db.team.delete({ where: { id: team.id } });
        }
    }, 120_000);
    it('rechecks mixed source quotes in batches without multiplying reads by source or message count', async () => {
        const owner = await account();
        const sources: DiscussionQuoteSource[] = [];
        for (let index = 0; index < DISCUSSION_DEFAULT_PAGE_SIZE_V1; index++) {
            const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
            const message = await db.sessionMessage.create({ data: { sessionId: session.id, seq: 1, content: { t: 'plain', v: { text: 'Session quote' } } } });
            sources.push({ kind: 'session', sessionId: session.id, messageId: message.id });
            const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
                header: decodeBase64(encodePlainArtifactStoredContent({ kind: 'markdown', title: 'Doc' })),
                body: decodeBase64(encodePlainArtifactStoredContent({ body: 'Doc quote' })), dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!artifact.ok) throw new Error(artifact.error);
            sources.push({ kind: 'doc', doc: { ref: { kind: 'doc', serverId: 'home', artifactId: artifact.artifact.id },
                revision: { headerVersion: artifact.artifact.headerVersion, bodyVersion: artifact.artifact.bodyVersion } } });
        }
        const read = (selected: readonly DiscussionQuoteSource[]) => inReadSnapshot(async tx => {
            const observed = observePrismaReads(tx, ['session', 'sessionMessage', 'artifact']);
            const admissions = new Map<string, DiscussionResult<void>>();
            await admitDiscussionQuoteSourcesInTx(observed.tx, { actorAccountId: owner.id, authentication, sources: selected, admissions });
            return { admissions, reads: observed.reads };
        });
        const one = await read(sources.slice(0, 2));
        const page = await read(sources);
        const repeated = await read([...sources, ...sources, ...sources]);
        expect(page.reads).toEqual(one.reads);
        expect(repeated.reads).toEqual(one.reads);
        expect([...page.admissions.values()].every(admission => admission.ok)).toBe(true);
        const revoked = sources.find((source): source is Extract<DiscussionQuoteSource, { kind: 'session' }> => source.kind === 'session')!;
        await db.sessionMessage.delete({ where: { id: revoked.messageId } });
        const changed = await read(sources);
        expect(changed.admissions.get(discussionQuoteSourceKey(revoked))).toEqual({ ok: false, error: 'discussion_content_unavailable' });
        expect([...changed.admissions.values()].filter(admission => !admission.ok)).toHaveLength(1);
    });
    it.each(['messages', 'attention'] as const)('admits each stored message field once for a %s page response, retaining malformed-storage rejection', async readKind => {
        const owner = await account();
        const [discussionId] = await seedDiscussions(owner.id, 1);
        const ids = Array.from({ length: 20 }, () => randomUUID());
        await db.discussionMessage.createMany({ data: ids.map((id, index) => ({ id, discussionId,
            seq: index + 1, localId: id, authorAccountId: owner.id, requestEqualityEvidenceV1: evidence,
            producerV1: { v: 1, kind: 'agent', sessionId: 'agent-a' },
            ...(index ? { replyTargetV1: { kind: 'message', messageId: ids[index - 1] } } : {}),
            addressingV1: { throughSeq: index + 1, participantSessionIds: ['agent-a'] },
            docEditProposalDispositionV1: { state: 'open' }, content: body,
        })) });
        await db.discussion.update({ where: { id: discussionId }, data: { messageSeq: ids.length } });
        await db.discussionReadState.create({ data: { discussionId, accountId: owner.id, lastReadSeq: 0 } });
        // Observation only: both entry points still run the real schema parser.
        // Counts bracket the public read, after fixture writes and before response assertions.
        const schemas = { producer: DiscussionProducerV1StoredSchema,
            envelope: createStoredReadSchema(StrictSessionStoredMessageContentEnvelopeSchema),
            reply: DiscussionReplyTargetV1Schema, addressing: StoredDiscussionMessageAddressingSchema,
            disposition: DocEditProposalDispositionV1Schema };
        const observations = Object.entries(schemas).map(([field, schema]) => ({ field,
            parse: vi.spyOn(schema, 'parse'), safeParse: vi.spyOn(schema, 'safeParse') }));
        const input = { actorAccountId: owner.id, authentication, discussionId, limit: ids.length };
        try {
            const result = readKind === 'messages' ? await readDiscussionMessages(input) : await readDiscussionAttention(input);
            expect(result.ok).toBe(true);
            if (!result.ok) throw new Error(result.error);
            const messages = 'messages' in result.value ? result.value.messages
                : result.value.discussions.flatMap(entry => entry.occurrences.map(occurrence => occurrence.message));
            expect(messages).toHaveLength(ids.length);
            const counts = Object.fromEntries(observations.map(({ field, parse, safeParse }) =>
                [field, parse.mock.calls.length + safeParse.mock.calls.length]));
            console.info('DISCUSSION_ADMISSION_COST', counts);
            // Attention also admits and projects the one Discussion title envelope.
            expect(counts).toEqual({ producer: 20, envelope: readKind === 'attention' ? 22 : 20, reply: 19, addressing: 20, disposition: 20 });
        } finally { for (const observation of observations) { observation.parse.mockRestore(); observation.safeParse.mockRestore(); } }
        if (readKind === 'attention') return;
        for (const field of ['producerV1', 'replyTargetV1', 'addressingV1', 'docEditProposalDispositionV1', 'content'] as const) {
            const before = await db.discussionMessage.findUniqueOrThrow({ where: { id: ids[0] }, select: {
                producerV1: true, replyTargetV1: true, addressingV1: true, docEditProposalDispositionV1: true, content: true,
            } });
            await db.discussionMessage.update({ where: { id: ids[0] }, data: { [field]: { malformed: true } } });
            expect(await readDiscussionMessages({ ...input, messageId: ids[0] })).toMatchObject({ ok: false, error: 'discussion_invalid_content' });
            await db.discussionMessage.update({ where: { id: ids[0] }, data: { [field]: before[field] ?? storage.prismaRuntime.DbNull } });
        }
    });

    it('selects attention for one changed Discussion before materializing a 300-Discussion inventory', async () => {
        const owner = await account(), author = await account();
        const ids = await seedDiscussions(owner.id, 300);
        await db.discussionMessage.createMany({ data: ids.map(discussionId => ({ discussionId, seq: 1,
            localId: randomUUID(), authorAccountId: author.id, requestEqualityEvidenceV1: evidence,
            content: body, createdAt: new Date(1000) })) });
        await db.discussionReadState.createMany({ data: ids.map(discussionId => ({ discussionId, accountId: owner.id, lastReadSeq: 0 })) });
        const input = { actorAccountId: owner.id, authentication, discussionId: ids[0]!, limit: 100 };
        const measured = await measure(() => readDiscussionAttention(input));
        expect(measured.result).toMatchObject({ ok: true, value: { nextCursor: null,
            discussions: [{ discussion: { id: ids[0] }, occurrences: [{ message: { discussionId: ids[0] } }] }] } });
        if (!measured.result.ok) throw new Error(measured.result.error);
        expect(measured.result.value.discussions).toHaveLength(1);
        const materialized = measured.reads.filter(read => read.model === 'discussionMessage').reduce((total, read) => total + read.rows, 0);
        console.info('DISCUSSION_READ_COST', JSON.stringify({ finding: 'N2-PERFLIST', inventory: ids.length, materialized }));
        expect(materialized).toBe(1);
        const frontierInput = { ...input, afterCursor: encodeDiscussionListCursorV1({ v: 1, at: 1001, id: 'frontier' }) };
        expect(await readDiscussionAttention(frontierInput)).toMatchObject({ ok: true, value: { discussions: [], nextCursor: null } });
        const denied = await readDiscussionAttention({ ...input, actorAccountId: author.id });
        expect(denied).toMatchObject({ ok: true, value: { discussions: [], nextCursor: null } });
    });
    it('D1 rejects malformed list and attention cursors before acquiring a database transaction', async () => {
        const reader = { actorAccountId: randomUUID(), authentication, cursor: 'invalid', limit: 1 };
        const attention = await measure(() => readDiscussionAttention(reader));
        const lowerBound = await measure(() => readDiscussionAttention({ actorAccountId: reader.actorAccountId,
            authentication, afterCursor: 'invalid', limit: 1 }));
        const list = await measure(() => listDiscussions(reader));
        expect(attention.result).toEqual({ ok: false, error: 'discussion_invalid_content' });
        expect(lowerBound.result).toEqual(attention.result);
        expect(list.result).toEqual(attention.result);
        console.info('DISCUSSION_READ_COST', JSON.stringify({ finding: 'D1', attentionTransactions: attention.transactions,
            listTransactions: list.transactions }));
        expect(attention.transactions).toBe(0);
        expect(lowerBound.transactions).toBe(0);
        expect(list.transactions).toBe(0);
    });
    it('pages exact Discussion attention within the inclusive loaded occurrence frontier', async () => {
        const owner = await account(), author = await account();
        const [discussionId] = await seedDiscussions(owner.id, 1);
        const messageIds = ['frontier-a', 'frontier-b', 'frontier-c'].map(suffix => `${randomUUID()}-${suffix}`).sort();
        await db.discussionMessage.createMany({ data: messageIds.map((id, index) => ({ id, discussionId, seq: index + 1,
            localId: id, authorAccountId: author.id, requestEqualityEvidenceV1: evidence, content: body,
            createdAt: new Date(1001) })) });
        await db.discussionMessage.create({ data: { discussionId, seq: 4, localId: randomUUID(), authorAccountId: author.id,
            requestEqualityEvidenceV1: evidence, content: body, createdAt: new Date(1000) } });
        await db.discussionReadState.create({ data: { discussionId, accountId: owner.id, lastReadSeq: 0 } });
        await db.discussion.update({ where: { id: discussionId }, data: { messageSeq: 4 } });
        const input = { actorAccountId: owner.id, authentication, discussionId, limit: 1,
            afterCursor: encodeDiscussionListCursorV1({ v: 1, at: 1001, id: messageIds[1]! }) };
        const first = await readDiscussionAttention(input);
        expect(first).toMatchObject({ ok: true, value: { discussions: [{ occurrences: [{ message: { id: messageIds[2] } }] }] } });
        if (!first.ok || !first.value.nextCursor) throw new Error('Expected exact attention continuation');
        const second = await readDiscussionAttention({ ...input, cursor: first.value.nextCursor });
        expect(second).toMatchObject({ ok: true, value: { nextCursor: null,
            discussions: [{ occurrences: [{ message: { id: messageIds[1] } }] }] } });
        if (!second.ok) throw new Error(second.error);
        expect(second.value.discussions[0]?.occurrences).toHaveLength(1);
    });
    it('selects one exact committed message without acquiring unrelated history and keeps local IDs private', async () => {
        const owner = await account(), another = await account();
        const [discussionId] = await seedDiscussions(owner.id, 1);
        const rows = Array.from({ length: 210 }, (_, index) => ({ discussionId, seq: index + 1,
            localId: `private-${index + 1}`, authorAccountId: index === 1 ? another.id : owner.id,
            requestEqualityEvidenceV1: evidence, content: body }));
        await db.discussionMessage.createMany({ data: rows });
        await db.discussion.update({ where: { id: discussionId }, data: { messageSeq: rows.length } });
        const selected = await db.discussionMessage.findFirstOrThrow({ where: { discussionId, seq: 3 } });
        const foreign = await db.discussionMessage.findFirstOrThrow({ where: { discussionId, seq: 2 } });
        const read = { actorAccountId: owner.id, authentication, discussionId };
        const measured = await measure(() => readDiscussionMessages({ ...read, messageId: selected.id, throughSeq: 3 }));
        expect(measured.result).toMatchObject({ ok: true, value: { messages: [{ id: selected.id, seq: 3 }],
            hasMoreOlder: false, messageSeq: 3 } });
        if (!measured.result.ok) throw new Error(measured.result.error);
        expect(measured.result.value.messages).toHaveLength(1);
        expect(measured.reads.filter(read => read.model === 'discussionMessage').reduce((sum, read) => sum + read.rows, 0)).toBe(1);
        expect(await readDiscussionMessages({ ...read, messageId: selected.id, throughSeq: 2 }))
            .toEqual({ ok: true, value: { messages: [], hasMoreOlder: false, messageSeq: 2 } });
        expect(await readDiscussionMessages({ ...read, messageId: foreign.id }))
            .toMatchObject({ ok: true, value: { messages: [{ id: foreign.id, localId: null }] } });
        expect(await readDiscussionMessages({ ...read, localId: foreign.localId! }))
            .toEqual({ ok: true, value: { messages: [], hasMoreOlder: false, messageSeq: 210 } });
        expect(await readDiscussionMessages({ ...read, localId: selected.localId!, throughSeq: 3 }))
            .toMatchObject({ ok: true, value: { messages: [{ id: selected.id, localId: selected.localId }] } });
        expect(await readDiscussionMessages({ ...read, messageId: randomUUID() }))
            .toEqual({ ok: true, value: { messages: [], hasMoreOlder: false, messageSeq: 210 } });
        const [otherDiscussionId] = await seedDiscussions(owner.id, 1);
        expect(await readDiscussionMessages({ ...read, discussionId: otherDiscussionId, messageId: selected.id }))
            .toEqual({ ok: true, value: { messages: [], hasMoreOlder: false, messageSeq: 1 } });
        expect(await readDiscussionMessages({ ...read, actorAccountId: another.id, messageId: selected.id }))
            .toEqual({ ok: false, error: 'discussion_not_found' });
    });
    it.each([1, 1_000, 20_000])('B-S1 reads no inventory rows for empty limit:1 attention with N=%i', async count => {
        const owner = await account();
        const ids = await seedDiscussions(owner.id, count);
        await db.discussionMessage.createMany({ data: ids.map(discussionId => ({ discussionId, localId: randomUUID(), seq: 1,
            authorAccountId: owner.id, requestEqualityEvidenceV1: evidence, content: body })) });
        await db.discussionReadState.createMany({ data: ids.map(discussionId => ({ discussionId, accountId: owner.id, lastReadSeq: 1 })) });
        const measured = await measure(() => readDiscussionAttention({ actorAccountId: owner.id, authentication, limit: 1 }));
        expect(measured.result).toEqual({ ok: true, value: { discussions: [], nextCursor: null, incomplete: false } });
        const materialized = measured.reads.filter(read => read.model === 'discussion' || read.model === 'discussionReadState')
            .reduce((sum, read) => sum + read.rows, 0);
        console.info('DISCUSSION_READ_COST', JSON.stringify({ finding: 'B-S1', count, materialized, reads: measured.reads.length }));
        expect(materialized).toBe(0);
        // The empty page and Account-wide key-unavailability fact are the only
        // two Discussion resource questions; inventory size adds no reads.
        expect(measured.reads.filter(read => read.model !== 'deliveryMutes').length).toBeLessThanOrEqual(2);
        expect(measured.reads.filter(read => read.model === 'deliveryMutes').length).toBeLessThanOrEqual(1);
        const keys = tweetnacl.box.keyPair();
        await db.account.update({ where: { id: owner.id }, data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(keys.publicKey) } });
        const envelope = sealEncryptedDataKeyEnvelopeV1({ purpose: 'discussion', suite: 'legacy', dataKey: tweetnacl.randomBytes(32), recipientPublicKey: keys.publicKey, randomBytes: tweetnacl.randomBytes });
        await db.discussion.updateMany({ where: { ownerAccountId: owner.id }, data: { encryptionMode: 'e2ee', dataEncryptionKey: envelope,
            titleContent: { t: 'encrypted', c: 'AA==' } } });
        await db.discussionMessage.updateMany({ where: { discussion: { ownerAccountId: owner.id } }, data: { content: { t: 'encrypted', c: 'AA==' } } });
        const encrypted = await measure(() => readDiscussionAttention({ actorAccountId: owner.id, authentication, limit: 1 }));
        expect(encrypted.result).toEqual(measured.result);
        const encryptedRows = encrypted.reads.filter(read => read.model === 'discussion' || read.model === 'discussionReadState')
            .reduce((sum, read) => sum + read.rows, 0);
        console.info('DISCUSSION_READ_COST', JSON.stringify({ finding: 'B-S1-e2ee', count, materialized: encryptedRows, reads: encrypted.reads.length }));
        expect(encryptedRows).toBe(0);
        expect(encrypted.reads.filter(read => read.model !== 'deliveryMutes').length).toBeLessThanOrEqual(2);
        expect(encrypted.reads.filter(read => read.model === 'deliveryMutes').length).toBeLessThanOrEqual(1);
    });

    it('B-S1 preserves global incomplete across the page cursor and rechecks repaired encrypted keys', async () => {
        const owner = await account();
        const keys = tweetnacl.box.keyPair();
        await db.account.update({ where: { id: owner.id }, data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(keys.publicKey) } });
        const [discussionId, readyId] = await seedDiscussions(owner.id, 2);
        await db.discussion.update({ where: { id: discussionId }, data: { encryptionMode: 'e2ee', dataEncryptionKey: new Uint8Array([1]) } });
        expect(await readDiscussionAttention({ actorAccountId: owner.id, authentication, limit: 1 }))
            .toEqual({ ok: true, value: { incomplete: true, discussions: [], nextCursor: null } });
        const envelope = sealEncryptedDataKeyEnvelopeV1({ purpose: 'discussion', suite: 'legacy', dataKey: tweetnacl.randomBytes(32), recipientPublicKey: keys.publicKey, randomBytes: tweetnacl.randomBytes });
        await db.discussion.update({ where: { id: readyId }, data: { encryptionMode: 'e2ee', dataEncryptionKey: envelope } });
        expect(await readDiscussionAttention({ actorAccountId: owner.id, authentication, discussionId: readyId, limit: 1 }))
            .toEqual({ ok: true, value: { incomplete: false, discussions: [], nextCursor: null } });
        expect(await readDiscussionAttention({ actorAccountId: owner.id, authentication, discussionId, limit: 1 }))
            .toEqual({ ok: true, value: { incomplete: true, discussions: [], nextCursor: null } });
        await db.discussion.update({ where: { id: discussionId }, data: { dataEncryptionKey: envelope } });
        expect(await readDiscussionAttention({ actorAccountId: owner.id, authentication, limit: 1 }))
            .toEqual({ ok: true, value: { incomplete: false, discussions: [], nextCursor: null } });
    });

    it('excludes the owned inventory from the plain viewer key scan while retaining shared encrypted key refusal', async () => {
        const viewer = await account(), owner = await account();
        await seedDiscussions(viewer.id, 40);
        const [discussionId] = await seedDiscussions(owner.id, 1);
        await db.account.update({ where: { id: owner.id }, data: { encryptionMode: 'e2ee' } });
        await db.discussion.update({ where: { id: discussionId }, data: { encryptionMode: 'e2ee' } });
        const read = () => readDiscussionAttention({ actorAccountId: viewer.id, authentication, limit: 1 });
        const countOwnedArms = (statements: readonly { sql: string }[]) => statements.filter(({ sql }) =>
            /SELECT ids\.id FROM/i.test(sql) && !sql.includes('candidate_discussions AS')
            && /FROM ["`]Discussion["`] d WHERE d\.["`]ownerAccountId["`] =/i.test(sql)).length;
        const unshared = await sqlProfile.measure(read);
        expect(unshared.result).toEqual({ ok: true, value: { incomplete: false, discussions: [], nextCursor: null } });
        await db.discussionGrant.create({ data: { discussionId, principalKind: 'account', accountId: viewer.id,
            createdByAccountId: owner.id, accessLevel: 'view' } });
        const shared = await sqlProfile.measure(read);
        expect(shared.result).toEqual({ ok: true, value: { incomplete: true, discussions: [], nextCursor: null } });
        const arms = [unshared, shared].map(profile => countOwnedArms(profile.statements));
        const recipientEnvelopeReads = shared.statements.filter(({ sql }) => /^SELECT\b.*\bFROM\s+(?:["`]\w+["`]\.)?["`]DiscussionKeyEnvelope["`]/i.test(sql)).length;
        console.info('DISCUSSION_PLAIN_ATTENTION_SQL', JSON.stringify({ ownedKeyScanArms: arms,
            statements: [unshared, shared].map(profile => profile.statements.length), recipientEnvelopeReads }));
        expect(arms).toEqual([0, 0]);
        expect(recipientEnvelopeReads).toBe(0);
    });

    it('B-S1 keeps erased/Agent/JSON-null authors unread, excludes own humans, and pages exact current cursors', async () => {
        const owner = await account(), author = await account();
        const [discussionId, untracked] = await seedDiscussions(owner.id, 2);
        const ids = Array.from({ length: 6 }, () => randomUUID());
        await db.discussionMessage.createMany({ data: ids.map((id, index) => ({ id, discussionId, localId: id, seq: index + 1,
            authorAccountId: index === 1 ? author.id : index === 2 ? null : owner.id,
            requestEqualityEvidenceV1: evidence, content: body, createdAt: new Date(Date.UTC(2026, 9, 23, 11) + Math.floor(index / 2)),
            ...(index === 3 ? { producerV1: { v: 1, kind: 'agent', sessionId: randomUUID() } }
                : index === 4 ? { producerV1: storage.prismaRuntime.JsonNull } : {}),
        })) });
        await db.discussionMessageMention.create({ data: { messageId: ids[1], accountId: owner.id } });
        await db.discussionMessage.create({ data: { discussionId: untracked, localId: randomUUID(), seq: 1,
            authorAccountId: author.id, requestEqualityEvidenceV1: evidence, content: body, createdAt: new Date(2_000) } });
        await db.discussion.update({ where: { id: discussionId }, data: { messageSeq: 6 } });
        await db.discussionReadState.create({ data: { discussionId, accountId: owner.id, lastReadSeq: 0 } });
        const occurrences: Array<{ id: string; type: string }> = [];
        const expected = [1, 2, 3, 4].sort((a, b) => Math.floor(b / 2) - Math.floor(a / 2) || ids[b].localeCompare(ids[a]));
        const seenCursors = new Set<string>();
        let cursor: string | undefined;
        do {
            const result = await readDiscussionAttention({ actorAccountId: owner.id, authentication, limit: 1, ...(cursor ? { cursor } : {}) });
            if (!result.ok) throw new Error(result.error);
            const page = result.value.discussions.flatMap(entry => entry.occurrences.map(occurrence => ({ id: occurrence.message.id, type: occurrence.type })));
            expect(page.map(row => row.id)).toEqual([ids[expected[occurrences.length]]]);
            occurrences.push(...page);
            cursor = result.value.nextCursor ?? undefined;
            if (cursor) {
                expect(seenCursors.has(cursor)).toBe(false);
                seenCursors.add(cursor);
            }
        } while (cursor);
        expect(occurrences).toEqual(expected.map(index => ({ id: ids[index], type: index === 1 ? 'mention' : 'update' })));
        expect(new Set(occurrences.map(row => row.id)).size).toBe(expected.length);
        const measuredWhole = await measure(() => readDiscussionAttention({ actorAccountId: owner.id, authentication, limit: 100 }));
        const whole = measuredWhole.result;
        expect(whole).toMatchObject({ ok: true, value: { nextCursor: null } });
        if (!whole.ok) throw new Error(whole.error);
        expect(whole.value.discussions.flatMap(entry => entry.occurrences.map(row => row.message.id))).toEqual(expected.map(index => ids[index]));
        const cursorReads = measuredWhole.reads.filter(read => read.model === 'discussionReadState').length;
        console.info('DISCUSSION_READ_COST', JSON.stringify({ finding: 'D2', cursorReads }));
        expect(cursorReads).toBe(0);
        await db.discussionReadState.update({ where: { discussionId_accountId: { discussionId, accountId: owner.id } }, data: { lastReadSeq: 4 } });
        const after = await readDiscussionAttention({ actorAccountId: owner.id, authentication, limit: 1 });
        expect(after).toMatchObject({ ok: true, value: { nextCursor: null, discussions: [{ occurrences: [{ message: { id: ids[4] } }] }] } });
    });

    it('B-S1 rechecks a shared encrypted recipient binding, repaired envelope and revoked grant', async () => {
        const owner = await account(), viewer = await account();
        const ownerKeys = tweetnacl.box.keyPair(), viewerKeys = tweetnacl.box.keyPair();
        await db.account.update({ where: { id: owner.id }, data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(ownerKeys.publicKey) } });
        await db.account.update({ where: { id: viewer.id }, data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(viewerKeys.publicKey) } });
        const seal = (publicKey: Uint8Array) => sealEncryptedDataKeyEnvelopeV1({ purpose: 'discussion', suite: 'legacy', dataKey: tweetnacl.randomBytes(32), recipientPublicKey: publicKey, randomBytes: tweetnacl.randomBytes });
        const [discussionId] = await seedDiscussions(owner.id, 1);
        await db.discussion.update({ where: { id: discussionId }, data: { encryptionMode: 'e2ee', dataEncryptionKey: seal(ownerKeys.publicKey) } });
        await db.discussionGrant.create({ data: { principalKind: 'account', discussionId, accountId: viewer.id, accessLevel: 'view', createdByAccountId: owner.id } });
        await db.discussionKeyEnvelope.create({ data: { discussionId, recipientAccountId: viewer.id,
            encryptedDataKey: seal(viewerKeys.publicKey), recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(viewerKeys.publicKey) } });
        const read = () => readDiscussionAttention({ actorAccountId: viewer.id, authentication, limit: 1 });
        expect(await read()).toEqual({ ok: true, value: { incomplete: false, discussions: [], nextCursor: null } });
        const rotated = tweetnacl.box.keyPair();
        await db.account.update({ where: { id: viewer.id }, data: createSignedAccountContentBinding(rotated.publicKey) });
        expect(await read()).toEqual({ ok: true, value: { incomplete: true, discussions: [], nextCursor: null } });
        await db.discussionKeyEnvelope.update({ where: { discussionId_recipientAccountId: { discussionId, recipientAccountId: viewer.id } }, data: {
            encryptedDataKey: seal(rotated.publicKey), recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(rotated.publicKey) } });
        expect(await read()).toEqual({ ok: true, value: { incomplete: false, discussions: [], nextCursor: null } });
        await db.discussionGrant.delete({ where: { principalKind: 'account', discussionId_accountId: { discussionId, accountId: viewer.id } } });
        await db.account.update({ where: { id: viewer.id }, data: createSignedAccountContentBinding(viewerKeys.publicKey) });
        expect(await read()).toEqual({ ok: true, value: { incomplete: false, discussions: [], nextCursor: null } });
    });

    it.each([1, 1_000])('D5 projects content-disclosed Account actors with one set read at N=%i messages', async count => {
        const owner = await account(), author = await account(), requester = await account();
        const [discussionId] = await seedDiscussions(owner.id, 1);
        const serverId = await getOrCreateServerIdentityId();
        const producer = { v: 1 as const, kind: 'agent' as const, sessionId: 'agent-session',
            actionRequestAttributionV1: { requestRef: 'request', requester: { serverId, accountId: requester.id },
                persona: { serverId, sessionId: 'agent-session' }, origin: null } };
        await db.discussionMessage.createMany({ data: Array.from({ length: count }, (_, index) => ({
            discussionId, seq: index + 1, localId: randomUUID(), authorAccountId: author.id,
            requestEqualityEvidenceV1: evidence, content: body,
            ...(index === 0 ? { producerV1: producer } : {}),
        })) });
        await db.discussion.update({ where: { id: discussionId }, data: { messageSeq: count } });
        const storedProducer = (await db.discussionMessage.findFirstOrThrow({ where: { discussionId, seq: 1 },
            select: { producerV1: true } })).producerV1;
        expect(storedProducer).toEqual(producer);
        expect(DiscussionProducerV1StoredSchema.safeParse(storedProducer).success).toBe(true);
        const known = await inReadSnapshot(tx => loadDiscussionKnownAccountActorFactsInTx(tx, [discussionId]));
        expect(known.subjectsByDiscussion.get(discussionId)).toEqual(expect.arrayContaining([
            expect.objectContaining({ accountId: requester.id, serverId }),
        ]));
        const measured = await sqlProfile.measure(() => listDiscussionParticipants({
            actorAccountId: owner.id, authentication, discussionId,
        }));
        expect(measured.result).toMatchObject({ ok: true, value: { accountActors: expect.arrayContaining([
            expect.objectContaining({ accountId: author.id, accessibility: 'former' }),
            expect.objectContaining({ accountId: requester.id, accessibility: 'former' }),
        ]) } });
        const actorSourceRows = measured.statements.filter(({ sql }) => /\bFROM\b[^]*?["`]DiscussionMessage["`]/i.test(sql) && /producerV1/.test(sql))
            .map(read => read.rows);
        console.info('DISCUSSION_READ_COST', JSON.stringify({ finding: 'D5', count, actorSourceRows }));
        // One finite request admits once and projects all disclosed actors in one set read.
        expect(actorSourceRows).toEqual([1]);
    });

    it.each([1, 1_000, 20_000])('B-S2 selects one real Doc thread before N=%i unrelated rows leave storage', async count => {
        const owner = await account();
        const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            header: decodeBase64(encodePlainArtifactStoredContent({ title: 'Source', kind: 'markdown' })),
            body: decodeBase64(encodePlainArtifactStoredContent({ body: 'Text' })),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!artifact.ok) throw new Error(artifact.error);
        const doc = { ref: { kind: 'doc' as const, serverId: 'test-home', artifactId: artifact.artifact.id },
            revision: { headerVersion: artifact.artifact.headerVersion, bodyVersion: artifact.artifact.bodyVersion } };
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
            creationLocalId: randomUUID(), anchor: { kind: 'doc', doc },
            titleContent: { t: 'plain', v: { v: 1, title: 'Scoped' } },
            firstMessage: { localId: randomUUID(), content: { t: 'plain', v: { kind: 'doc_passage_comment',
                passage: { ...doc, range: { start: 0, end: 4 }, quote: 'Text' }, content: body.v } },
                replyTarget: { kind: 'doc_passage', doc }, mentionedAccountIds: [] },
        } });
        if (!created.ok) throw new Error(created.error);
        const actor = { authentication, actorAccountId: owner.id, discussionId: created.value.discussion.id };
        const rootRequest = { localId: randomUUID(), content: { t: 'plain' as const, v: { kind: 'doc_passage_comment',
            passage: { ...doc, range: { start: 0, end: 4 }, quote: 'Text' }, content: body.v } },
            replyTarget: { kind: 'doc_passage' as const, doc }, mentionedAccountIds: [] };
        expect((await postDiscussionMessage({ ...actor, request: rootRequest })).ok).toBe(true);
        expect((await postDiscussionMessage({ ...actor, request: rootRequest })).ok).toBe(true);
        expect((await postDiscussionMessage({ ...actor, request: { ...rootRequest, localId: randomUUID() } })).ok).toBe(true);
        expect((await postDiscussionMessage({ ...actor, request: { localId: randomUUID(), content: body,
            replyTarget: { kind: 'message', messageId: created.value.firstMessage.id }, mentionedAccountIds: [] } })).ok).toBe(true);
        await seedDiscussions(owner.id, count, { lastMessageAt: new Date(Date.now() + 1_000) });
        const measured = await measure(() => listDiscussions({ authentication, actorAccountId: owner.id,
            anchorDocArtifactId: doc.ref.artifactId, limit: 1 }));
        expect(measured.result).toMatchObject({ ok: true, value: { discussions: [{ id: created.value.discussion.id,
            openCommentCount: 3 }], nextCursor: null } });
        const materialized = measured.reads.filter(read => read.model === 'discussion').reduce((sum, read) => sum + read.rows, 0);
        console.info('DISCUSSION_READ_COST', JSON.stringify({ finding: 'B-S2', count, materialized, reads: measured.reads.length }));
        expect(materialized).toBe(1);
        expect(await archiveDiscussion(actor)).toMatchObject({ ok: true, value: { discussion: { openCommentCount: 0 } } });
        expect(await restoreDiscussion(actor)).toMatchObject({ ok: true, value: { discussion: { openCommentCount: 3 } } });
    });

    it('B-S2a keeps page-2 candidates reachable across a thousand foreign rows and item comments', async () => {
        const owner = await account();
        const stranger = await account();
        const create = async (at: number) => {
            const created = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
                creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Reachable' } },
                firstMessage: { localId: randomUUID(), content: body, mentionedAccountIds: [] },
            } });
            if (!created.ok) throw new Error(created.error);
            await db.discussion.update({ where: { id: created.value.discussion.id }, data: { lastMessageAt: new Date(at) } });
            return created.value.discussion.id;
        };
        const first = await create(4_000);
        await seedDiscussions(stranger.id, 500, { lastMessageAt: new Date(3_000) });
        await seedDiscussions(owner.id, 500, { lastMessageAt: new Date(3_000), anchorV1: { kind: 'task', entry: {
            source: { pluginId: 'test.tasks', localId: 'issues' }, kindId: 'task', collisionScope: 'project', entryId: 'task',
        } } });
        const second = await create(2_000);
        const third = await create(1_000);
        const page1 = await listDiscussions({ actorAccountId: owner.id, authentication, limit: 1 });
        if (!page1.ok || !page1.value.nextCursor) throw new Error('Missing first page');
        expect(page1.value.discussions.map(row => row.id)).toEqual([first]);
        const measured = await measure(() => listDiscussions({ actorAccountId: owner.id, authentication, limit: 1, cursor: page1.value.nextCursor! }));
        expect(measured.result).toMatchObject({ ok: true, value: { discussions: [{ id: second }], nextCursor: expect.any(String) } });
        const materialized = measured.reads.filter(read => read.model === 'discussion').reduce((sum, read) => sum + read.rows, 0);
        console.info('DISCUSSION_READ_COST', JSON.stringify({ finding: 'B-S2a', count: 1_000, materialized, reads: measured.reads.length }));
        expect(materialized).toBe(2);
        expect(measured.reads.filter(read => read.model === 'raw')).toEqual([{ model: 'raw', rows: 2 }]);
        if (!measured.result.ok || !measured.result.value.nextCursor) throw new Error('Missing second page');
        expect(await listDiscussions({ actorAccountId: owner.id, authentication, limit: 1, cursor: measured.result.value.nextCursor }))
            .toMatchObject({ ok: true, value: { discussions: [{ id: third }], nextCursor: null } });
    });

    it.each([[1, 1], [8, 1], [8, 2]])('D3/D4 admit %i roots across %i Docs once per source and project actors per page', async (count, sourceCount) => {
        const owner = await account(), author = await account();
        const docs: DiscussionDocSource[] = [];
        for (let index = 0; index < sourceCount; index++) {
            const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
                header: decodeBase64(encodePlainArtifactStoredContent({ title: 'Source', kind: 'markdown' })),
                body: decodeBase64(encodePlainArtifactStoredContent({ body: 'Text' })),
                dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!artifact.ok) throw new Error(artifact.error);
            docs.push({ ref: { kind: 'doc' as const, serverId: 'test-home', artifactId: artifact.artifact.id },
                revision: { headerVersion: artifact.artifact.headerVersion, bodyVersion: artifact.artifact.bodyVersion } });
        }
        const roots: Array<{ discussionId: string; sourceId: string; messageId: string }> = [];
        for (let index = 0; index < count; index++) {
            const doc = docs[index % sourceCount]!;
            const created = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
                creationLocalId: randomUUID(), anchor: { kind: 'doc', doc },
                titleContent: { t: 'plain', v: { v: 1, title: 'Scoped' } },
                firstMessage: { localId: randomUUID(), content: { t: 'plain', v: { kind: 'doc_passage_comment',
                    passage: { ...doc, range: { start: 0, end: 4 }, quote: 'Text' }, content: body.v } },
                    replyTarget: { kind: 'doc_passage', doc }, mentionedAccountIds: [] },
            } });
            if (!created.ok) throw new Error(created.error);
            const discussionId = created.value.discussion.id;
            const message = await db.discussionMessage.findFirstOrThrow({ where: { discussionId, seq: 1 } });
            await db.discussionMessage.update({ where: { id: message.id }, data: { authorAccountId: author.id } });
            roots.push({ discussionId, sourceId: doc.ref.artifactId, messageId: message.id });
        }
        const counts = (reads: Array<{ model: string }>) => ({
            artifacts: reads.filter(read => read.model === 'artifact').length,
            publications: reads.filter(read => read.model === 'publicSessionShare').length,
            actors: reads.filter(read => read.model === 'account').length,
            deliveryMutes: reads.filter(read => read.model === 'deliveryMutes').length,
        });
        const reader = { authentication, actorAccountId: owner.id, limit: 100 };
        const list = await measure(() => listDiscussions({ ...reader,
            ...(sourceCount === 1 ? { anchorDocArtifactId: docs[0]!.ref.artifactId } : { anchorKinds: ['doc'] }) }));
        if (!list.result.ok) throw new Error(list.result.error);
        expect(list.result.value.discussions).toHaveLength(count);
        if (sourceCount === 1) {
            // The id that started a thread stays with its author: a comment's key is sealed with the Doc's own (269972c5922).
            expect(list.result.value.discussions.map(row => ({ author: row.firstMessage?.accountActor?.accountId, localId: row.firstMessage?.localId })))
                .toEqual(list.result.value.discussions.map(() => ({ author: author.id, localId: null })));
        }
        const attention = await measure(() => readDiscussionAttention(reader));
        if (!attention.result.ok) throw new Error(attention.result.error);
        expect(attention.result.value.discussions.flatMap(row => row.occurrences.map(item => item.message.id)).sort())
            .toEqual(roots.map(row => row.messageId).sort());
        console.info('DISCUSSION_READ_COST', JSON.stringify({ finding: 'D3/D4', count, sourceCount,
            list: counts(list.reads), attention: counts(attention.reads) }));
        // Content admission batches every exact source; public-link state does
        // not decide whether an authenticated reader may open its contents.
        // Each page reads its items three times however many comments it holds: may this Account open them,
        // who else can, and what the comments quote.
        expect.soft(counts(list.reads)).toEqual({ artifacts: 3, publications: 0, actors: sourceCount === 1 ? 2 : 1, deliveryMutes: 1 });
        expect.soft(counts(attention.reads)).toEqual({ artifacts: 3, publications: 0, actors: 1, deliveryMutes: 1 });

        // A later request must re-admit the source, including full mode/key validation.
        const deniedId = docs[0]!.ref.artifactId;
        await db.artifact.update({ where: { id: deniedId }, data: { dataEncryptionKey: new Uint8Array([1]) } });
        const denied = await readDiscussionAttention(reader);
        if (!denied.ok) throw new Error(denied.error);
        expect(denied.value.incomplete).toBe(true);
        expect(denied.value.discussions.flatMap(row => row.occurrences.map(item => item.message.id)).sort())
            .toEqual(roots.filter(row => row.sourceId !== deniedId).map(row => row.messageId).sort());
        const deniedRoots = await listDiscussions({ ...reader, anchorDocArtifactId: deniedId });
        if (!deniedRoots.ok) throw new Error(deniedRoots.error);
        expect(deniedRoots.value.discussions).toHaveLength(roots.filter(row => row.sourceId === deniedId).length);
        expect(deniedRoots.value.discussions.every(row => row.firstMessage === null)).toBe(true);
    });

    it('pages every reachable Doc root and agrees with doc.read across timestamp ties', async () => {
        const owner = await account();
        const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            header: decodeBase64(encodePlainArtifactStoredContent({ title: 'Source', kind: 'markdown' })),
            body: decodeBase64(encodePlainArtifactStoredContent({ body: 'Text' })),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!artifact.ok) throw new Error(artifact.error);
        const serverId = await getOrCreateServerIdentityId();
        const doc = { ref: { kind: 'doc' as const, serverId, artifactId: artifact.artifact.id },
            revision: { headerVersion: artifact.artifact.headerVersion, bodyVersion: artifact.artifact.bodyVersion } };
        const roots: Array<{ id: string; at: number }> = [];
        for (let index = 0; index < 8; index++) {
            const created = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
                creationLocalId: randomUUID(), anchor: { kind: 'doc', doc },
                titleContent: { t: 'plain', v: { v: 1, title: 'Scoped' } },
                firstMessage: { localId: randomUUID(), content: { t: 'plain', v: { kind: 'doc_passage_comment',
                    passage: { ...doc, range: { start: 0, end: 4 }, quote: 'Text' }, content: body.v } },
                    replyTarget: { kind: 'doc_passage', doc }, mentionedAccountIds: [] },
            } });
            if (!created.ok) throw new Error(created.error);
            const at = Date.UTC(2026, 9, 23, 11) + Math.floor(index / 2);
            await db.discussion.update({ where: { id: created.value.discussion.id }, data: { lastMessageAt: new Date(at) } });
            roots.push({ id: created.value.discussion.id, at });
        }
        const expected = roots.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id)).map(row => row.id);
        const listed = await measure(() => listDiscussions({ authentication, actorAccountId: owner.id,
            anchorDocArtifactId: doc.ref.artifactId, limit: 100 }));
        if (!listed.result.ok) throw new Error(listed.result.error);
        expect(listed.result.value.discussions.map(row => row.id)).toEqual(expected);
        expect(listed.result.value.discussions.reduce((count, row) => count + (row.firstMessage === null ? 0 : row.openCommentCount ?? 0), 0))
            .toBe(expected.length);
        expect(listed.transactions).toBe(1);
        console.info('DOC_COMMENT_LIST_COST', JSON.stringify({ queries: listed.reads.length, reads: listed.reads }));
        expect(listed.reads.filter(read => read.model === 'artifact' || read.model === 'publicSessionShare'))
            .toEqual(Array.from({ length: 3 }, () => ({ model: 'artifact', rows: 1 })));
        const walk: string[] = [], seenCursors = new Set<string>();
        let cursor: string | undefined;
        do {
            const page = await listDiscussions({ authentication, actorAccountId: owner.id, anchorDocArtifactId: doc.ref.artifactId,
                limit: 1, ...(cursor ? { cursor } : {}) });
            if (!page.ok) throw new Error(page.error);
            expect(page.value.discussions.map(row => row.id)).toEqual([expected[walk.length]]);
            walk.push(...page.value.discussions.map(row => row.id));
            cursor = page.value.nextCursor ?? undefined;
            if (cursor) { expect(seenCursors.has(cursor)).toBe(false); seenCursors.add(cursor); }
        } while (cursor);
        expect(walk).toEqual(expected);
        // Opened transport boundaries only; the real doc.read count owner calls
        // the real SQL/admission/projection path on every one-item page.
        const read = await executeDocReadV1({ ref: doc.ref },
            { surface: 'ui', authority: 'present_user', serverId, expectedAccountId: owner.id }, {
                artifactAction: async () => ({ artifact: { artifactId: doc.ref.artifactId, ownerAccountId: owner.id,
                    access: 'admin', header: { title: 'Source', kind: 'markdown' }, body: 'Text', revision: doc.revision,
                    publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1 } }),
                discussionAction: async ({ actionId, input }) => {
                    expect(actionId).toBe('discussion.list');
                    const query = DiscussionListInputV1Schema.parse(input);
                    const page = await listDiscussions({ authentication, actorAccountId: owner.id, ...query, limit: 1 });
                    if (!page.ok) throw new Error(page.error);
                    return { v: 1, serverId, ...page.value, incomplete: false,
                        discussions: page.value.discussions.map(({ titleContent, firstMessage, ...row }) => ({ ...row,
                            title: titleContent.t === 'plain' ? DiscussionTitleV1Schema.parse(titleContent.v).title : null,
                            firstMessage: firstMessage ? { ...firstMessage,
                                messageRef: createDiscussionMessageRefV1({ serverId, discussionId: row.id }, firstMessage),
                                content: firstMessage.content.t === 'plain' ? firstMessage.content.v : null } : null,
                        })) };
                },
            });
        expect(read).toMatchObject({ ok: true, result: { openCommentCount: expected.length } });
        expect(walk).toHaveLength(new Set(walk).size);
    });

    it.each([1, 100, 1_000])('B-S3 resolves depth=%i in one set read without fetching unrelated history', async depth => {
        const owner = await account();
        const [discussionId] = await seedDiscussions(owner.id, 1);
        const ids = Array.from({ length: depth + 1 }, () => randomUUID());
        await db.discussionMessage.createMany({ data: ids.map((id, index) => ({ id, discussionId, localId: id, seq: index + 1,
            requestEqualityEvidenceV1: evidence, content: body,
            ...(index ? { replyTargetV1: { kind: 'message', messageId: ids[index - 1] } } : {}),
        })) });
        await db.discussionMessage.createMany({ data: Array.from({ length: 1_000 }, (_, index) => ({ discussionId,
            localId: randomUUID(), seq: depth + index + 2, requestEqualityEvidenceV1: evidence, content: body })) });
        const measured = await measure(() => inReadSnapshot(tx => resolveDiscussionDocSourcesInTx(tx, { discussionId,
            messages: [{ id: ids[depth], replyTargetV1: { kind: 'message', messageId: ids[depth - 1] } }] })));
        expect(measured.result).toEqual({ ok: true, value: new Map([[ids[depth], null]]) });
        const reads = measured.reads.filter(read => read.model === 'ancestors');
        console.info('DISCUSSION_READ_COST', JSON.stringify({ finding: 'B-S3', depth, reads: reads.length, rows: reads.reduce((sum, read) => sum + read.rows, 0) }));
        expect(reads).toHaveLength(1);
        expect(reads[0].rows).toBe(depth);
    });

    it('resolves shared reply ancestry in linear work while admitting current Doc and Session sources', async () => {
        const owner = await account();
        const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            header: decodeBase64(encodePlainArtifactStoredContent({ kind: 'markdown', title: 'Doc' })),
            body: decodeBase64(encodePlainArtifactStoredContent({ body: 'Doc quote' })), dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!artifact.ok) throw new Error(artifact.error);
        const doc: DiscussionDocSource = { ref: { kind: 'doc', serverId: 'home', artifactId: artifact.artifact.id },
            revision: { headerVersion: artifact.artifact.headerVersion, bodyVersion: artifact.artifact.bodyVersion } };
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const sessionMessage = await db.sessionMessage.create({ data: { sessionId: session.id, seq: 1, content: { t: 'plain', v: { text: 'Session quote' } } } });
        const sessionSource = { kind: 'session', sessionId: session.id, messageId: sessionMessage.id } as const;
        const [docDiscussionId] = await seedDiscussions(owner.id, 1, { anchorV1: { kind: 'doc', doc } });
        const [sessionDiscussionId] = await seedDiscussions(owner.id, 1, { anchorV1: sessionSource });
        const chain = Array.from({ length: 1_024 }, () => randomUUID());
        const independentRoot = randomUUID(), independentReply = randomUUID(), sessionRoot = randomUUID(), sessionReply = randomUUID();
        const row = (discussionId: string, id: string, seq: number, replyTargetV1?: DiscussionReplyTargetV1) =>
            ({ discussionId, id, localId: id, seq, requestEqualityEvidenceV1: evidence, content: body, replyTargetV1 });
        const reply = (messageId: string) => ({ kind: 'message', messageId } as const);
        await db.discussionMessage.createMany({ data: [
            ...chain.map((id, index) => row(docDiscussionId, id, index + 1, index ? reply(chain[index - 1]) : { kind: 'doc_passage', doc })),
            row(docDiscussionId, independentRoot, chain.length + 1),
            row(docDiscussionId, independentReply, chain.length + 2, reply(independentRoot)),
            row(sessionDiscussionId, sessionRoot, 1),
            row(sessionDiscussionId, sessionReply, 2, reply(sessionRoot)),
        ] });
        // Leave the common prefix outside the selection so the owner captures it from storage.
        const capturedPrefixLength = 24;
        const read = () => inReadSnapshot(async tx => {
            const selection = [{ discussionId: docDiscussionId, firstSeq: capturedPrefixLength + 1 }, { discussionId: sessionDiscussionId, firstSeq: 2 }];
            const groups = await Promise.all(selection.map(async ({ discussionId, firstSeq }) => ({
                discussionId, storedTargets: await tx.discussionMessage.findMany({ where: { discussionId, seq: { gte: firstSeq } },
                    orderBy: { seq: 'asc' }, select: { id: true, replyTargetV1: true } }),
            })));
            return resolveDiscussionQuoteReadabilityInTx(tx, { actorAccountId: owner.id, authentication, groups });
        });
        const visits = new Map<string, number>();
        const parse = DiscussionReplyTargetV1Schema.safeParse.bind(DiscussionReplyTargetV1Schema);
        // Observe parent-edge reads from real parsed targets, including capture's presence checks.
        const observation = vi.spyOn(DiscussionReplyTargetV1Schema, 'safeParse').mockImplementation((...args) => {
            const result = parse(...args);
            if (result.success && result.data.kind === 'message') {
                const { messageId } = result.data;
                Object.defineProperty(result.data, 'messageId', { get() {
                    visits.set(messageId, (visits.get(messageId) ?? 0) + 1);
                    return messageId;
                } });
            }
            return result;
        });
        const before = await read().finally(() => observation.mockRestore());
        if (!before.ok) throw new Error(before.error);
        expect(before.value.sources.get(docDiscussionId)).toEqual(new Map<string, DiscussionQuoteSource | null>([
            ...chain.slice(capturedPrefixLength).map(id => [id, { kind: 'doc', doc }] as const), [independentRoot, null], [independentReply, null],
        ]));
        expect(before.value.sources.get(sessionDiscussionId)).toEqual(new Map([[sessionReply, sessionSource]]));
        expect(before.value.failures.size).toBe(0);
        await db.sessionMessage.delete({ where: { id: sessionMessage.id } });
        const after = await read();
        expect(after).toEqual({ ok: true, value: { sources: before.value.sources,
            failures: new Map([[sessionReply, 'discussion_content_unavailable']]) } });

        const total = [...visits.values()].reduce((sum, count) => sum + count, 0);
        const maxPerEdge = Math.max(...visits.values());
        console.info('DISCUSSION_ANCESTRY_EDGE_COST', JSON.stringify({ distinct: visits.size, total, maxPerEdge }));
        expect(visits.size).toBe(chain.length + 1);
        // A fixed number of passes reads each parent link, however long the chain is. No path may revisit it.
        expect(maxPerEdge).toBeLessThanOrEqual(5);
    });

    it('B-S3 rejects cycles, missing ancestors and ancestors from another Discussion', async () => {
        const owner = await account();
        const [discussionId, otherId] = await seedDiscussions(owner.id, 2);
        const root = randomUUID(), leaf = randomUUID();
        await db.discussionMessage.createMany({ data: [
            { id: root, discussionId, localId: root, seq: 1, requestEqualityEvidenceV1: evidence, content: body,
                replyTargetV1: { kind: 'message', messageId: leaf } },
            { id: leaf, discussionId, localId: leaf, seq: 2, requestEqualityEvidenceV1: evidence, content: body,
                replyTargetV1: { kind: 'message', messageId: root } },
        ] });
        const read = () => inReadSnapshot(tx => resolveDiscussionDocSourcesInTx(tx, { discussionId,
            messages: [{ id: leaf, replyTargetV1: { kind: 'message', messageId: root } }] }));
        expect(await read()).toEqual({ ok: false, error: 'discussion_invalid_reply_target' });
        await db.discussionMessage.update({ where: { id: root }, data: { replyTargetV1: { kind: 'message' } } });
        expect(await read()).toEqual({ ok: false, error: 'discussion_invalid_reply_target' });
        await db.discussionMessage.update({ where: { id: root }, data: { discussionId: otherId } });
        expect(await read()).toEqual({ ok: false, error: 'discussion_invalid_reply_target' });
        await db.discussionMessage.delete({ where: { id: root } });
        expect(await read()).toEqual({ ok: false, error: 'discussion_invalid_reply_target' });
    });

    it('B-S1 preserves unread/self-send/cursor semantics and B-S3 attention consumes its admitted source map', async () => {
        const owner = await account();
        const [discussionId] = await seedDiscussions(owner.id, 1);
        const ids = Array.from({ length: 101 }, () => randomUUID());
        await db.discussionMessage.createMany({ data: ids.map((id, index) => ({ id, discussionId, localId: id, seq: index + 1,
            authorAccountId: index === 100 ? null : owner.id, createdAt: new Date(1_000 + index),
            requestEqualityEvidenceV1: evidence, content: body,
            ...(index ? { replyTargetV1: { kind: 'message', messageId: ids[index - 1] } } : {}),
        })) });
        await db.discussion.update({ where: { id: discussionId }, data: { messageSeq: 101, lastMessageAt: new Date(1_100) } });
        await db.discussionReadState.create({ data: { discussionId, accountId: owner.id, lastReadSeq: 0 } });
        const measured = await measure(() => readDiscussionAttention({ actorAccountId: owner.id, authentication, limit: 1 }));
        expect(measured.result).toMatchObject({ ok: true, value: { incomplete: false, nextCursor: null,
            discussions: [{ discussion: { id: discussionId }, occurrences: [{ message: { id: ids[100] }, type: 'update' }] }] } });
        // The summary's latest row and the selected occurrence each resolve once;
        // attention must reuse the occurrence projection's source map for decisions.
        const ancestors = measured.reads.filter(read => read.model === 'ancestors');
        console.info('DISCUSSION_READ_COST', JSON.stringify({ finding: 'B-S3-attention', depth: 100, ancestorReads: ancestors.length }));
        expect(ancestors).toHaveLength(2);
        await db.discussionReadState.delete({ where: { discussionId_accountId: { discussionId, accountId: owner.id } } });
        expect(await readDiscussionAttention({ actorAccountId: owner.id, authentication, limit: 1 }))
            .toEqual({ ok: true, value: { incomplete: false, nextCursor: null, discussions: [] } });
    });

    it('R4 eliminates duplicate Discussion reads and trailing hasMoreOlder probe on descending pages', async () => {
        const owner = await account(), other = await account();
        const [d10, d5, d3] = await seedDiscussions(owner.id, 3);
        const seedMessages = async (discussionId: string, count: number) => {
            await db.discussionMessage.createMany({
                data: Array.from({ length: count }, (_, index) => ({
                    discussionId,
                    seq: index + 1,
                    localId: randomUUID(),
                    authorAccountId: index % 2 === 0 ? owner.id : other.id,
                    requestEqualityEvidenceV1: evidence,
                    content: body,
                    createdAt: new Date(10_000 + index),
                })),
            });
            await db.discussion.update({ where: { id: discussionId }, data: { messageSeq: count, lastMessageAt: new Date(10_000 + count) } });
        };
        await seedMessages(d10!, 10);
        await seedMessages(d5!, 5);
        await seedMessages(d3!, 3);

        const got = await measure(() => getDiscussion({ actorAccountId: owner.id, authentication, discussionId: d10! }));
        expect(got.result).toMatchObject({ ok: true, value: { discussion: { id: d10, messageSeq: 10 } } });
        const getDiscussionSelects = got.reads.filter(read => read.model === 'discussion').length;

        const pageMore = await measure(() => readDiscussionMessages({ actorAccountId: owner.id, authentication, discussionId: d10!, limit: 5 }));
        expect(pageMore.result).toMatchObject({ ok: true, value: { hasMoreOlder: true, messageSeq: 10 } });
        if (!pageMore.result.ok) throw new Error(pageMore.result.error);
        expect(pageMore.result.value.messages.map(m => m.seq)).toEqual([6, 7, 8, 9, 10]);
        const readMessagesDiscussionSelects = pageMore.reads.filter(read => read.model === 'discussion').length;
        const readMessagesMessageSelects = pageMore.reads.filter(read => read.model === 'discussionMessage').length;

        const pageExact = await measure(() => readDiscussionMessages({ actorAccountId: owner.id, authentication, discussionId: d5!, limit: 5 }));
        expect(pageExact.result).toMatchObject({ ok: true, value: { hasMoreOlder: false, messageSeq: 5 } });
        expect(pageExact.reads.filter(read => read.model === 'discussionMessage')).toHaveLength(1);

        const pageShort = await measure(() => readDiscussionMessages({ actorAccountId: owner.id, authentication, discussionId: d3!, limit: 5 }));
        expect(pageShort.result).toMatchObject({ ok: true, value: { hasMoreOlder: false, messageSeq: 3 } });
        expect(pageShort.reads.filter(read => read.model === 'discussionMessage')).toHaveLength(1);

        const listed = await measure(() => listDiscussions({ actorAccountId: owner.id, authentication, limit: 10 }));
        expect(listed.result).toMatchObject({ ok: true });
        if (!listed.result.ok) throw new Error(listed.result.error);
        expect(listed.result.value.discussions.map(d => d.id)).toEqual([d10, d5, d3]);
        const listDiscussionSelects = listed.reads.filter(read => read.model === 'discussion').length;

        console.info('DISCUSSION_R4_READ_COUNTS', JSON.stringify({
            getDiscussionSelects,
            readMessagesDiscussionSelects,
            readMessagesMessageSelects,
            listDiscussionSelects,
        }));
        expect(getDiscussionSelects).toBe(1);
        expect(readMessagesDiscussionSelects).toBe(1);
        expect(readMessagesMessageSelects).toBe(1);
        expect(listDiscussionSelects).toBe(1);
    });

    it('R4 parallelizes viewer-facts waves and per-discussion quote ancestry CTEs', async () => {
        const owner = await account(), other = await account();
        const ids = await seedDiscussions(owner.id, 3);
        const messagePairs: Array<{ discussionId: string; rootId: string; replyId: string }> = [];
        for (const discussionId of ids) {
            const rootId = randomUUID();
            const replyId = randomUUID();
            await db.discussionMessage.createMany({
                data: [
                    { id: rootId, discussionId, localId: rootId, seq: 1, authorAccountId: other.id, requestEqualityEvidenceV1: evidence, content: body },
                    { id: replyId, discussionId, localId: replyId, seq: 2, authorAccountId: other.id, requestEqualityEvidenceV1: evidence, content: body,
                        replyTargetV1: { kind: 'message', messageId: rootId } },
                ],
            });
            await db.discussion.update({ where: { id: discussionId }, data: { messageSeq: 2, lastMessageAt: new Date(20_000) } });
            await db.discussionReadState.create({ data: { discussionId, accountId: owner.id, lastReadSeq: 0 } });
            messagePairs.push({ discussionId, rootId, replyId });
        }

        const observeWaves = (tx: Tx) => {
            let inFlight = 0;
            let maxInFlight = 0;
            let waves = 0;
            const wrap = (query: unknown) => observeLazyPrismaQuery(query, () => ({
                started() {
                    if (inFlight === 0) waves += 1;
                    inFlight += 1;
                    if (inFlight > maxInFlight) maxInFlight = inFlight;
                },
                settled() {
                    inFlight -= 1;
                },
            }), undefined, consume => consume());
            const proxy = new Proxy(tx, {
                get(target, property, receiver) {
                    const delegate: unknown = Reflect.get(target, property, receiver);
                    if ((property === '$queryRaw' || property === '$queryRawUnsafe') && typeof delegate === 'function') {
                        return (...args: unknown[]) => wrap(Reflect.apply(delegate, target, args));
                    }
                    if (typeof delegate === 'function') return delegate.bind(target);
                    if (delegate === null || typeof delegate !== 'object') return delegate;
                    return new Proxy(delegate, {
                        get(ownerDelegate, operation, delegateReceiver) {
                            const method: unknown = Reflect.get(ownerDelegate, operation, delegateReceiver);
                            if (typeof method !== 'function' || !/^(?:find|groupBy|count|aggregate)/.test(String(operation))) return method;
                            return (...args: unknown[]) => wrap(Reflect.apply(method, ownerDelegate, args));
                        },
                    });
                },
            });
            return { tx: proxy, stats: () => ({ waves, maxInFlight }) };
        };

        const discussions = await db.discussion.findMany({ where: { id: { in: ids } }, select: DISCUSSION_SELECT });
        const viewerFactsWaveStats = await inReadSnapshot(async tx => {
            const observed = observeWaves(tx);
            const facts = await loadDiscussionViewerFactsInTx(observed.tx, {
                viewerAccountId: owner.id,
                discussions,
                tracked: true,
            });
            expect(facts.size).toBe(3);
            return observed.stats();
        });

        const quoteAncestryWaveStats = await inReadSnapshot(async tx => {
            const observed = observeWaves(tx);
            const resolved = await resolveDiscussionQuoteSourcesInTx(observed.tx, messagePairs.map(({ discussionId, rootId, replyId }) => ({
                discussionId,
                discussion: { anchorV1: null },
                rows: [{ id: replyId, replyTargetV1: { kind: 'message', messageId: rootId } }],
            })));
            expect(resolved.ok).toBe(true);
            return observed.stats();
        });

        console.info('DISCUSSION_R4_WAVE_COUNTS', JSON.stringify({ viewerFactsWaveStats, quoteAncestryWaveStats }));
        // Interactive transactions share one DB connection, so queries run serially (maxInFlight === 1).
        expect(viewerFactsWaveStats.maxInFlight).toBe(1);
        expect(viewerFactsWaveStats.waves).toBeGreaterThanOrEqual(5);
        // All 3 per-discussion recursive-CTE ancestor lookups are batched into one serial query.
        expect(quoteAncestryWaveStats.waves).toBe(1);
        expect(quoteAncestryWaveStats.maxInFlight).toBe(1);
    });

    it.each(['anchor kind', 'Session ID'] as const)('reads archived presence without title content for %s', async selector => {
        const owner = await account();
        const viewer = await account();
        const team = await db.team.create({ data: { name: 'Archived Discussion audience' } });
        const featureEnv = createEnvPatcher([
            'HAPPIER_FEATURE_SESSIONS__ENABLED', 'HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED', 'HAPPIER_FEATURE_TEAMS__ENABLED',
        ]);
        featureEnv.setMany({
            HAPPIER_FEATURE_SESSIONS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1', HAPPIER_FEATURE_TEAMS__ENABLED: '1',
        });
        const app = createAuthenticatedTestApp();
        try {
            registerDiscussionRoutes(app);
            await makeShareEligibleForTest(owner.id, viewer.id);
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: owner.id, role: 'owner' },
                { teamId: team.id, accountId: viewer.id, role: 'member' },
            ] });
            const newSession = () => db.session.create({ data: {
                accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
            } });
            const session = await newSession();
            const matchingAnchor = { kind: 'session' as const, sessionId: session.id };
            const actor = { actorAccountId: owner.id, authentication };
            const titleContent = { t: 'plain' as const, v: { v: 1 as const, title: 'Archived discussion' } };
            const directPrincipal = { kind: 'account', accountId: viewer.id } as const;
            const create = async (principal: typeof directPrincipal | { kind: 'team'; teamId: string }, anchor?: DiscussionAnchorV1) => {
                const result = await createDiscussion({ ...actor, request: {
                    creationLocalId: randomUUID(), anchor, titleContent,
                    firstMessage: { localId: randomUUID(), content: body, mentionedAccountIds: [] },
                } });
                if (!result.ok) throw new Error(result.error);
                const discussionId = result.value.discussion.id;
                const grant = await setDiscussionGrant({ ...actor, discussionId, request: { principal, accessLevel: 'view' } });
                expect(grant).toMatchObject({ ok: true, value: { changed: true } });
                return discussionId;
            };
            const archive = async (discussionId: string) => {
                const result = await archiveDiscussion({ ...actor, discussionId });
                expect(result).toMatchObject({ ok: true, value: { discussion: { id: discussionId, archivedAt: expect.any(Number) } } });
            };

            const visible = await create(directPrincipal, matchingAnchor);
            await archive(await create({ kind: 'team', teamId: team.id }, matchingAnchor));
            await archive(await create(directPrincipal, selector === 'anchor kind' ? undefined : {
                kind: 'session', sessionId: (await newSession()).id,
            }));
            // Without the required authentication evidence, the Team grant cannot establish archived presence.
            const accepted = [{ kind: 'home_method', methodId: 'key_challenge' }];
            await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: { v: 1, mode: 'restricted', accepted } } });

            const filter: Record<string, string> = selector === 'anchor kind' ? { anchorKinds: 'session' } : { anchorSessionId: session.id };
            const read = async ({ presence, state }: { presence?: boolean; state?: 'archived' } = {}) => {
                const { result, statements } = await sqlProfile.measure(() => app.inject({
                    method: 'GET', url: DISCUSSION_HTTP_PATHS_V1.collection, query: { ...filter, ...(state ? { state } : {}) },
                    headers: {
                        'x-test-user-id': viewer.id,
                        ...(presence ? { accept: DISCUSSION_LIST_ARCHIVE_ACCEPT_V1 } : {}),
                    },
                }));
                expect(result.statusCode, result.body).toBe(200);
                const titleStatements = statements.filter(({ sql }) => /["`]titleContent["`]/.test(sql));
                return {
                    page: DiscussionListResponseV1Schema.parse(result.json()),
                    statements: statements.length,
                    titleReads: titleStatements.length,
                    titleRows: titleStatements.reduce((count, { rows }) => count + rows, 0),
                };
            };
            const active = await read();
            const excluded = await read({ presence: true });
            expect(active.page).toMatchObject({ discussions: [{ id: visible, titleContent }], nextCursor: null });
            expect(excluded.page).toEqual({ ...active.page, hasArchived: false });

            await archive(visible);
            const present = await read({ presence: true });
            expect(present.page).toEqual({ discussions: [], nextCursor: null, hasArchived: true });
            const archived = await read({ state: 'archived' });
            expect(archived.page).toMatchObject({ discussions: [{ id: visible, titleContent }], nextCursor: null });

            const costs = ({ statements, titleReads, titleRows }: typeof active) => ({ statements, titleReads, titleRows });
            console.info('DISCUSSION_ARCHIVED_PRESENCE_COST', JSON.stringify({ selector, active: costs(active),
                excluded: costs(excluded), present: costs(present), archived: costs(archived) }));
            expect(active).toMatchObject({ titleReads: 1, titleRows: 1 });
            expect(archived.titleRows).toBeGreaterThanOrEqual(1);
            expect(excluded).toMatchObject({ titleReads: active.titleReads, titleRows: active.titleRows });
            expect(present).toMatchObject({ titleReads: 0, titleRows: 0 });
        } finally {
            featureEnv.restore();
            await app.close();
            await db.team.delete({ where: { id: team.id } });
        }
    });

    it('keeps My work candidate windows and round trips bounded as non-My-work Discussions grow', async () => {
        const owner = await account();
        const viewer = await account();
        const outsider = await account();
        const team = await db.team.create({ data: { name: 'Discussion list cost readers' } });
        try {
            const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: viewer.id, role: 'member' } });
            const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Discussion list cost Group') } });
            await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id,
                teamMembershipId: member.id, nativeContribution: true } });

            const [first, second] = await seedDiscussions(owner.id, 2, { lastMessageAt: new Date(2_000) });
            const [owned, archived] = await seedDiscussions(viewer.id, 2);
            await db.discussion.update({ where: { id: first }, data: { lastMessageAt: new Date(3_000) } });
            await db.discussion.update({ where: { id: archived }, data: { archivedAt: new Date(4_000) } });
            await db.discussionGrant.createMany({ data: [first, second].map(discussionId => ({
                discussionId, createdByAccountId: owner.id, principalKind: 'account', accountId: viewer.id, accessLevel: 'view',
            })) });
            await db.discussionMessage.createMany({ data: [first, second, owned].map(discussionId => ({
                discussionId, seq: 1, localId: randomUUID(), authorAccountId: owner.id, requestEqualityEvidenceV1: evidence, content: body,
            })) });

            const seedExcluded = async (count: number) => {
                const teamOnly = await seedDiscussions(owner.id, count, { lastMessageAt: new Date(6_000) });
                const groupOnly = await seedDiscussions(owner.id, count, { lastMessageAt: new Date(5_000) });
                await seedDiscussions(outsider.id, count, { lastMessageAt: new Date(7_000) });
                await db.discussionGrant.createMany({ data: [
                    ...teamOnly.map(discussionId => ({ discussionId, createdByAccountId: owner.id,
                        principalKind: 'team', teamId: team.id, accessLevel: 'view' as const })),
                    ...groupOnly.map(discussionId => ({ discussionId, createdByAccountId: owner.id,
                        principalKind: 'group', teamGroupId: group.id, accessLevel: 'view' as const })),
                ] });
            };
            const input = { actorAccountId: viewer.id, authentication, scope: 'myWork', limit: 1 } as const;
            const candidateWindow = (sql: string) => /^\s*SELECT d\."id" AS id, d\."lastMessageAt" AS /i.test(sql);
            const postgres = storage.getDbProviderFromEnv(process.env, 'postgres') === 'postgres';
            const observe = (cursor?: string, includeArchivedExistence = false, explain = false) => sqlProfile.measure(
                () => listDiscussions({ ...input, ...(cursor ? { cursor } : {}), includeArchivedExistence }),
                explain ? candidateWindow : undefined,
            );
            const sample = async (size: number, explain: boolean) => {
                const page = await observe(undefined, false, explain);
                expect(page.result).toMatchObject({ ok: true, value: { discussions: [{ id: first }], nextCursor: expect.any(String) } });
                if (!page.result.ok || !page.result.value.nextCursor) throw new Error('Expected the direct invite and a continuation');
                const continuation = await observe(page.result.value.nextCursor, false, explain);
                expect(continuation.result).toMatchObject({ ok: true, value: {
                    discussions: [{ id: second }], nextCursor: expect.any(String),
                } });
                if (!continuation.result.ok || !continuation.result.value.nextCursor) throw new Error('Expected an owned third page');
                expect(await listDiscussions({ ...input, cursor: continuation.result.value.nextCursor })).toMatchObject({
                    ok: true, value: { discussions: [{ id: owned }], nextCursor: null },
                });
                const withArchive = await observe(undefined, true, explain);
                expect(withArchive.result).toEqual({ ok: true, value: { ...page.result.value, hasArchived: true } });
                const profiles = [page, continuation, withArchive].map(profile => ({
                    roundTrips: profile.statements.length,
                    windows: profile.statements.filter(({ sql }) => candidateWindow(sql)),
                }));
                expect(profiles.map(profile => profile.windows.map(window => window.rows))).toEqual([[2], [2], [2, 1]]);

                type ExplainNode = {
                    'Node Type': string; 'Index Name'?: string; 'Index Cond'?: string;
                    'Relation Name'?: string; 'Actual Rows': number;
                    'Actual Loops': number; 'Rows Removed by Filter'?: number; Plans?: ExplainNode[];
                };
                const nodesIn = (node: ExplainNode): ExplainNode[] => [node, ...(node.Plans ?? []).flatMap(nodesIn)];
                const plans = profiles.slice(0, 2).flatMap(profile => profile.windows).flatMap(window => {
                    if (!explain) return [];
                    const raw = window.plan?.[0]?.[0];
                    expect(typeof raw).toBe('string');
                    const [{ Plan: plan }] = JSON.parse(String(raw)) as [{ Plan: ExplainNode }];
                    const scans = nodesIn(plan).filter(node => node['Node Type'].includes('Scan'));
                    const indexes = scans.map(node => node['Index Name']).filter(name => name !== undefined);
                    const discussionReads = scans.filter(node => node['Relation Name'] === 'Discussion');
                    // The ordered page must not traverse excluded rows through a corpus-wide timestamp scan.
                    const visitedDiscussionRows = discussionReads.reduce((total, node) => total
                        + node['Actual Loops'] * (node['Actual Rows'] + (node['Rows Removed by Filter'] ?? 0)), 0);
                    // The public Review index also leads with ownerAccountId and covers id.
                    // PostgreSQL may choose either covering owner index for the candidate arm.
                    const usesOwnerIndex = scans.some(node => (
                        node['Index Name'] === 'Discussion_ownerAccountId_archivedAt_lastMessageAt_id_idx'
                        || node['Index Name'] === 'Discussion_publicReviewArtifact_idx'
                    ) && node['Index Cond']?.includes('"ownerAccountId"'));
                    const usesAccountGrantIndex = scans.some(node => node['Index Name'] === 'DiscussionGrant_accountId_discussionId_idx'
                        && node['Index Cond']?.includes('"accountId"'));
                    const discussionSeqScans = discussionReads.filter(node => node['Node Type'] === 'Seq Scan').length;
                    return [{ indexes, visitedDiscussionRows, usesOwnerIndex, usesAccountGrantIndex, discussionSeqScans }];
                });
                const counts = profiles.map(profile => profile.roundTrips);
                console.info('DISCUSSION_MY_WORK_READ_COST', JSON.stringify({
                    newerPerKind: size, roundTrips: counts, candidateRows: profiles.map(profile => profile.windows.map(window => window.rows)),
                    plans,
                }));
                expect(profiles[1]!.roundTrips).toBe(profiles[0]!.roundTrips);
                for (const plan of plans) {
                    expect(plan).toMatchObject({ usesOwnerIndex: true, usesAccountGrantIndex: true, discussionSeqScans: 0 });
                    expect(plan.visitedDiscussionRows).toBeLessThan(size);
                }
                return counts;
            };
            await seedExcluded(2);
            // Initialize the process-wide PostgreSQL transaction budget before comparing pages.
            // The first snapshot discovers the operator timeout and applies it in a separate statement.
            if (postgres) await inReadSnapshot(async () => undefined);
            const small = await sample(2, false);
            await seedExcluded(600);
            if (postgres) await db.$executeRawUnsafe('ANALYZE "Discussion", "DiscussionGrant"');
            expect(await sample(602, postgres)).toEqual(small);
        } finally {
            await db.team.delete({ where: { id: team.id } });
        }
    }, 120_000);

    it('skips unread aggregate SQL for caught-up discussions on listDiscussions', async () => {
        const owner = await account();
        const created = await createDiscussion({ actorAccountId: owner.id, authentication, request: {
            creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Caught up' } },
            firstMessage: { localId: randomUUID(), content: body, mentionedAccountIds: [] },
        } });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        await db.discussionReadState.upsert({
            where: { discussionId_accountId: { discussionId, accountId: owner.id } },
            create: { discussionId, accountId: owner.id, lastReadSeq: 1 },
            update: { lastReadSeq: 1 },
        });

        const measured = await sqlProfile.measure(() => listDiscussions({
            actorAccountId: owner.id, authentication, state: 'active', limit: 10,
        }));
        expect(measured.result.ok).toBe(true);
        if (!measured.result.ok) return;
        expect(measured.result.value.discussions).toHaveLength(1);
        expect(measured.result.value.discussions[0]).toMatchObject({ id: discussionId, unreadCount: 0, unreadMentionCount: 0 });
        const unreadAggregates = measured.statements.filter(({ sql }) =>
            /COUNT\(/i.test(sql) && /["`]DiscussionMessage["`]/i.test(sql)).length;
        expect(unreadAggregates).toBe(0);
    });
}
