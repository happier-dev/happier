// Load the Account fixture before modules that depend on its platform boundaries.
import { accountChangeWake, changesResponse, domainHttp, jsonResponse, prepareAccountChangeWakeSchedulingHarness } from './accountChangeCatchUpTestFixture';
import { describe, expect, it } from 'vitest';
import { DISCUSSION_HTTP_PATHS_V1, DiscussionExactMessagesRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { act } from 'react-test-renderer';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderHook } from '@/dev/testkit/hooks/renderHook';

describe('sync AccountChange catch-up projection · Discussions', () => {
    it.each(['detailed', 'blocked'] as const)('delivers a Discussion message from the socket change feed to the mounted thread (%s)', async phase => {
        const runtime = await prepareAccountChangeWakeSchedulingHarness();
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const scope = getActiveServerAccountScope()!;
        const { createDiscussionClient } = await import('./api/discussions/discussionActions');
        const { getDiscussionRepository, clearDiscussionRepositoryRegistryForTests } = await import('./ops/discussions/discussionRepositoryRegistry');
        const { useDiscussionRepositorySnapshot } = await import('./ops/discussions/useDiscussionRepositorySnapshot');
        const { summary, message } = await import('./ops/discussions/discussionRepository.testkit');
        const discussionId = 'discussion-arrival';
        let head = 1;
        const reads: string[] = [];
        const messageRows = () => Array.from({ length: head }, (_, index) => {
            const { messageRef: _ref, content, ...row } = message(index + 1, null, discussionId);
            return { ...row, content: { t: 'plain' as const, v: content } };
        });
        domainHttp.mockImplementation(async ({ url, init }) => {
            const request = new URL(url);
            if (request.pathname === DISCUSSION_HTTP_PATHS_V1.exactMessages) {
                const exact = DiscussionExactMessagesRequestV1Schema.parse(JSON.parse(String(init?.body)));
                const { title, encryptionMode, keyReadiness, dataEncryptionKey } = summary(discussionId, null, head);
                return jsonResponse({ discussions: [{
                    discussionId,
                    titleContent: { t: 'plain', v: { v: 1, title } },
                    keyContext: { encryptionMode, keyReadiness, dataEncryptionKey },
                    messages: messageRows().filter(row => exact.messages.some(ref =>
                        ref.discussionId === discussionId && ref.messageId === row.id)),
                }] });
            }
            if (!request.pathname.startsWith(`/v1/discussions/${discussionId}`)) return Response.json({}, { status: 404 });
            reads.push(request.pathname + request.search);
            if (!request.pathname.endsWith('/messages')) {
                const { title, ...row } = summary(discussionId, null, head);
                return jsonResponse({ discussion: { ...row, titleContent: { t: 'plain', v: { v: 1, title } } } });
            }
            const after = Number(request.searchParams.get('afterSeq') ?? 0);
            return jsonResponse({ messages: messageRows().filter(row => row.seq > after), hasMoreOlder: false, messageSeq: head });
        });
        const repository = getDiscussionRepository({ scope, address: { serverId: scope.serverId },
            client: createDiscussionClient({ scope, availability: 'available' }) });
        const leave = repository.mount({ discussionId });
        const thread = await renderHook(() => useDiscussionRepositorySnapshot(repository).threads[discussionId]);
        try {
            await act(async () => repository.refreshDiscussion(discussionId));
            expect(thread.getCurrent()?.messages.map(row => row.seq)).toEqual([1]);
            const seed = thread.getCurrent()!.messages[0];
            reads.length = 0;
            head = 2;
            const { PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1 } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
            // A retained historical row can block the durable frontier before
            // the newer Discussion row. The current Discussion HTTP read is
            // still available; its private body does not ride on this wake.
            changesResponse.mockResolvedValue({ changes: [], nextCursor: 2 }).mockResolvedValueOnce({ changes: phase === 'blocked'
                ? [{ cursor: 1, kind: 'account', entityId: `${PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1}unrecognized`, changedAt: 1, hint: null }]
                : [{ cursor: 2, kind: 'discussion', entityId: discussionId, changedAt: 2,
                    hint: { v: 1, discussions: true, changes: { resource: true } } }], nextCursor: phase === 'blocked' ? 1 : 2 });
            const cursorBefore = runtime.changesCursor;
            await act(async () => runtime.handleUpdate({ ...accountChangeWake('discussion-message-arrived'),
                body: { t: 'account-change', changeKinds: ['discussion'], entityIds: [discussionId] } }));
            await waitForHomeGovernance(() => expect(thread.getCurrent()?.messages.map(row => row.seq)).toEqual([1, 2]));
            expect(thread.getCurrent()).toMatchObject({ status: 'ready', messageSeq: 2 });
            expect(thread.getCurrent()!.messages[0]).toBe(seed);
            if (phase === 'blocked') expect(runtime.changesCursor).toBe(cursorBefore);
            expect(reads.filter(path => path.includes('/messages'))).toEqual([
                `/v1/discussions/${discussionId}/messages?afterSeq=1`,
            ]);
        } finally {
            leave(); await thread.unmount(); clearDiscussionRepositoryRegistryForTests();
        }
    });
});
