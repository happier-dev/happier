import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import type { SessionDraftRecordV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { createSessionDraftAccountStorageFixture } from '@/dev/testkit/fixtures/sessionDraftFixtures';
import { createSessionDraftCipher } from '@/sync/encryption/sessionDraftEncryption';
import { act } from 'react-test-renderer';
import { useSyncExternalStore } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/sync/domains/state/browserRecordStorage', async () =>
    (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());

import { createDeferred, renderHook } from '@/dev/testkit';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import * as records from '@/sync/domains/state/browserRecordStorage';
import { createDiscussionRepository } from '@/sync/ops/discussions/discussionRepository';
import { address as home, client, listResult, message, readResult, scope, summary } from '@/sync/ops/discussions/discussionRepository.testkit';
import { openOtherDraftTab } from '@/sync/ops/sessionDrafts/sessionDraftOtherTab.testkit';
import { discardSessionDraftPersistenceWrites, prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { configureSessionDraftRepository, createSessionDraftRepository, flushSessionDraft, flushSessionDraftLocally,
    getSessionDraftSnapshot, resetSessionDraftRepositoryForTests, writeExistingSessionDraft, type SessionDraftRepositoryTransport } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { buildDiscussionContent } from './discussionComposerDocument';
import { useDiscussionDraft } from './useDiscussionDraft';
import { useDiscussionPost } from './useDiscussionPost';

const discussionId = 'discussion-a';
const draftAddress = { kind: 'discussion', discussionId } as const;
const interrupted = { kind: 'failed', errorCode: 'outcome_unknown',
    failureCause: { phase: 'discussion.home_request', errorClass: 'TypeError', errorCode: null, httpStatus: null } } as const;

afterEach(async () => {
    await discardSessionDraftPersistenceWrites();
    configureSessionDraftRepository({ syncEnabled: false });
    resetSessionDraftRepositoryForTests();
    await records.clearBrowserRecords();
});

it('reopens a refused reviewed post and sends its original content and ID after fresh review', async () => {
    await prepareSessionDraftPersistenceStorage();
    const writes: Array<{ localId: string; content: unknown; reviewedAudience?: string }> = [];
    const retained = summary(discussionId, null, 0);
    const makeRepository = () => createDiscussionRepository({ scope, address: home, client: client({
        get: async () => ({ kind: 'succeeded', value: { v: 1, serverId: home.serverId, discussion: retained } }),
        post: async input => {
            writes.push({ localId: input.localId, content: input.content, reviewedAudience: input.reviewedAudience });
            if (input.reviewedAudience === 'before-invite') return { kind: 'failed', errorCode: 'discussion_audience_changed' };
            const accepted = { ...message(1, input.localId), content: input.content };
            return { kind: 'succeeded', value: { v: 1, serverId: home.serverId, message: accepted, messageSeq: 1 } };
        },
    }) });
    const mount = (repository: ReturnType<typeof makeRepository>) => renderHook(() => {
        const snapshot = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
        const draft = useDiscussionDraft({ scope, address: draftAddress });
        const post = useDiscussionPost({ scope, discussionId, repository, mutations: snapshot.mutations,
            messages: snapshot.threads[discussionId]?.messages ?? [], draft, draftAddress, canPost: true,
            recipientSelection: { prepareContent: content => content } });
        return { draft, post };
    });

    const first = makeRepository();
    const firstHook = await mount(first);
    const content = buildDiscussionContent('Selected material', []);
    try {
        await act(async () => { firstHook.getCurrent().draft.setText('Selected material'); });
        await act(async () => { await firstHook.getCurrent().post.send(content, undefined, { reviewedAudience: 'before-invite' }); });
        expect(firstHook.getCurrent().post.mutation).toMatchObject({ status: 'failed', errorCode: 'discussion_audience_changed' });
        expect(firstHook.getCurrent().draft.text).toBe('Selected material');
        await flushSessionDraftLocally({ scope });
    } finally {
        await firstHook.unmount();
        first.clear();
    }
    resetSessionDraftRepositoryForTests();

    const reopened = makeRepository();
    const reopenedHook = await mount(reopened);
    try {
        await vi.waitFor(() => expect(reopenedHook.getCurrent().post.mutation)
            .toMatchObject({ localId: writes[0]?.localId, status: 'failed', errorCode: 'discussion_audience_changed' }));
        expect(reopenedHook.getCurrent().draft.text).toBe('Selected material');
        await act(async () => { await reopenedHook.getCurrent().post.send(content); });
        expect(writes).toHaveLength(1);
        await act(async () => { await reopenedHook.getCurrent().post.retryReviewedAudience('after-invite'); });
        expect(writes).toEqual([writes[0], { ...writes[0], reviewedAudience: 'after-invite' }]);
        await vi.waitFor(() => expect(reopenedHook.getCurrent().draft.pendingMutationAttempt).toBeNull());
    } finally {
        await reopenedHook.unmount();
        reopened.clear();
    }
});

it('queues the first reply from an existing Discussion opened offline and commits it once', async () => {
    await prepareSessionDraftPersistenceStorage();
    let online = false;
    const committed: ReturnType<typeof message>[] = [];
    const response = createDeferred<void>();
    const retained = summary(discussionId, null, 0);
    const repository = createDiscussionRepository({ scope, address: home, client: client({
        get: async () => online ? { kind: 'succeeded', value: { v: 1, serverId: home.serverId, discussion: retained } }
            : { kind: 'failed', errorCode: 'offline' },
        read: async () => online ? { kind: 'succeeded', value: readResult(committed, false, committed.length) }
            : { kind: 'failed', errorCode: 'offline' },
        post: async input => {
            if (!online) return interrupted;
            const accepted = { ...message(committed.length + 1, input.localId), content: input.content };
            committed.push(accepted);
            await response.promise;
            return { kind: 'succeeded', value: { v: 1, serverId: home.serverId, message: accepted, messageSeq: accepted.seq,
                defaultResponderUnavailable: true } };
        },
    }) });
    const leave = repository.mount({ discussionId });
    await repository.refreshDiscussion(discussionId, undefined, { initialSummary: retained });
    const hook = await renderHook(() => {
        const snapshot = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
        const thread = snapshot.threads[discussionId];
        const draft = useDiscussionDraft({ scope, address: draftAddress });
        const post = useDiscussionPost({ scope, discussionId, repository, mutations: snapshot.mutations,
            threadStatus: thread?.status, messages: thread?.messages ?? [], draft, draftAddress,
            canPost: thread?.summary?.capabilities.postMessages === true,
            recipientSelection: { prepareContent: content => content } });
        return { thread, draft, post };
    });
    try {
        await vi.waitFor(() => expect(hook.getCurrent().thread).toMatchObject({ status: 'offline', summary: retained }));
        expect(hook.getCurrent().post.composerDisabled).toBe(false);
        await act(async () => { hook.getCurrent().draft.setText('Written while offline'); });
        expect(hook.getCurrent().post.sendDisabled).toBe(false);
        const content = buildDiscussionContent('Written while offline', []);
        await act(async () => { await hook.getCurrent().post.send(content); });
        expect(hook.getCurrent().post.mutation).toMatchObject({ status: 'outcome_unknown', content });
        expect(committed).toEqual([]);

        online = true;
        await act(async () => { publishHomeAccountChange(scope.serverId, undefined, { source: 'connected', changesCatchUp: true }); });
        await vi.waitFor(() => expect(committed).toHaveLength(1));
        await act(async () => { await repository.refreshMessages(discussionId); });
        expect(hook.getCurrent().thread?.messages).toEqual(committed);
        expect(hook.getCurrent().post.defaultResponderUnavailable).toBe(false);
        await vi.waitFor(() => expect(hook.getCurrent().draft.pendingMutationAttempt).toBeNull());
        expect(hook.getCurrent().post.sendDisabled).toBe(false);
        response.resolve();
        await vi.waitFor(() => expect(hook.getCurrent().thread?.messages).toEqual(committed));
        expect(committed).toEqual([expect.objectContaining({ content })]);
        await vi.waitFor(() => expect(hook.getCurrent().post.defaultResponderUnavailable).toBe(true));
        await act(async () => { hook.getCurrent().post.dismissDefaultResponderNotice(); });
        expect(hook.getCurrent().post.defaultResponderUnavailable).toBe(false);
    } finally {
        response.resolve();
        await hook.unmount();
        leave();
        repository.clear();
    }
});

it('restores a waiting reply beside the next draft and sends the original once on reconnect', async () => {
    await prepareSessionDraftPersistenceStorage();
    const writes: Array<{ localId: string; content: unknown }> = [];
    let online = false;
    const makeRepository = () => createDiscussionRepository({ scope, address: home, client: client({
        read: async () => online ? { kind: 'succeeded', value: readResult([], false, 0) } : interrupted,
        post: async input => {
            writes.push({ localId: input.localId, content: input.content });
            return online ? { kind: 'succeeded', value: { v: 1, serverId: home.serverId,
                message: { ...message(1, input.localId), content: input.content }, messageSeq: 1 } } : interrupted;
        },
    }) });
    const mount = (repository: ReturnType<typeof makeRepository>) => renderHook(() => {
        const snapshot = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
        const draft = useDiscussionDraft({ scope, address: draftAddress });
        const post = useDiscussionPost({ scope, discussionId, repository, mutations: snapshot.mutations,
            messages: snapshot.threads[discussionId]?.messages ?? [], draft, draftAddress, canPost: true,
            recipientSelection: { prepareContent: content => content } });
        return { draft, post };
    });
    const first = makeRepository();
    const firstHook = await mount(first);
    const original = buildDiscussionContent('First message', []);
    try {
        await act(async () => { firstHook.getCurrent().draft.setText('First message'); });
        await act(async () => { await firstHook.getCurrent().post.send(original, undefined, { askNobody: true }); });
        expect(firstHook.getCurrent().draft.text).toBe('');
        expect(firstHook.getCurrent().post.mutation?.content).toEqual(original);
        await act(async () => { firstHook.getCurrent().draft.setText('Next message'); });
        await flushSessionDraftLocally({ scope });
    } finally {
        await firstHook.unmount();
        first.clear();
    }
    resetSessionDraftRepositoryForTests();
    const reopened = makeRepository();
    const leave = reopened.mount({ discussionId });
    const reopenedHook = await mount(reopened);
    try {
        await vi.waitFor(() => expect(reopenedHook.getCurrent().post.mutation?.status).toBe('outcome_unknown'));
        expect(reopenedHook.getCurrent().draft.text).toBe('Next message');
        expect(reopenedHook.getCurrent().post.composerDisabled).toBe(false);
        expect(reopenedHook.getCurrent().post.sendDisabled).toBe(true);
        await act(async () => { await reopenedHook.getCurrent().post.send(buildDiscussionContent('Next message', [])); });
        expect(writes).toHaveLength(1);
        online = true;
        await act(async () => {
            publishHomeAccountChange(scope.serverId, undefined, { source: 'connected', changesCatchUp: true });
        });
        await vi.waitFor(() => expect(reopenedHook.getCurrent().draft.pendingMutationAttempt).toBeNull());
        expect(reopenedHook.getCurrent().draft.text).toBe('Next message');
        expect(writes).toEqual([writes[0], writes[0]]);
        expect(writes[0]?.localId).toMatch(/^discussion-nobody:/u);
        expect(writes[0]?.content).toEqual(original);
    } finally {
        await reopenedHook.unmount();
        leave();
        reopened.clear();
    }
});

it.each([false, true])('keeps the refused waiting reply recoverable on dismissal (next draft: %s)', async hasNextDraft => {
    await prepareSessionDraftPersistenceStorage();
    let online = false;
    const post = vi.fn(async () => online ? { kind: 'failed', errorCode: 'discussion_archived' } as const : interrupted);
    const repository = createDiscussionRepository({ scope, address: home, client: client({
        read: async () => online ? { kind: 'succeeded', value: readResult([], false, 0) } : interrupted,
        post,
    }) });
    const leave = repository.mount({ discussionId });
    const hook = await renderHook(() => {
        const snapshot = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
        const draft = useDiscussionDraft({ scope, address: draftAddress });
        const post = useDiscussionPost({ scope, discussionId, repository, mutations: snapshot.mutations,
            messages: snapshot.threads[discussionId]?.messages ?? [], draft, draftAddress, canPost: true,
            recipientSelection: { prepareContent: content => content } });
        return { draft, post };
    });
    const tokenText = formatInlineReferenceTokenV1({ label: 'Ana', ref: 'account:ana' });
    const text = `Ask  ${tokenText}`;
    const mentions = [{ kind: 'happier.account', ref: 'account:ana', label: 'Ana', tokenText, start: 5, end: text.length }];
    const recipients = [{ kind: 'session', sessionId: 'original-reviewer' }] as const;
    const replyTarget = { kind: 'message', messageId: 'prior-message' } as const;
    const content = buildDiscussionContent(text, mentions);
    try {
        await act(async () => {
            const { draft } = hook.getCurrent();
            draft.setComposer({ text, mentions });
            draft.setRecipients(recipients);
            draft.setReplyTarget(replyTarget);
        });
        await act(async () => { await hook.getCurrent().post.send(content); });
        expect(hook.getCurrent().draft.text).toBe('');
        const nextRecipients = [{ kind: 'session', sessionId: 'next-reviewer' }] as const;
        await act(async () => {
            const { draft } = hook.getCurrent();
            if (hasNextDraft) draft.setText('Next question');
            draft.setRecipients(nextRecipients);
        });
        online = true;
        await act(async () => { publishHomeAccountChange(scope.serverId, undefined, { source: 'connected', changesCatchUp: true }); });
        await vi.waitFor(() => expect(hook.getCurrent().post.mutation).toMatchObject({ status: 'failed', recovery: 'dismiss', content }));
        if (hasNextDraft) {
            await act(async () => { await hook.getCurrent().post.send(buildDiscussionContent('Next question', [])); });
            expect(post).toHaveBeenCalledTimes(2);
            expect(hook.getCurrent().post.mutation).toMatchObject({ content });
        }
        await act(async () => hook.getCurrent().post.dismissRefusal());
        expect(hook.getCurrent().post.mutation).toBeNull();
        expect(hook.getCurrent().draft).toMatchObject(hasNextDraft
            ? { text: 'Next question', mentions: [], recipients: nextRecipients, replyTarget: null }
            : { text, mentions, recipients, replyTarget });
    } finally {
        await hook.unmount();
        leave();
        repository.clear();
    }
});

it.each([
    ['post', 'plain'], ['post', 'e2ee'], ['create', 'plain'], ['create', 'e2ee'],
] as const)('clears a background %s draft on this device and another %s device', async (kind, mode) => {
    await prepareSessionDraftPersistenceStorage();
    const submittedAddress = kind === 'post' ? draftAddress : { kind: 'newDiscussion' } as const;
    let record: SessionDraftRecordV2 | undefined;
    const transport: SessionDraftRepositoryTransport = {
        read: async () => record ? { status: record.content ? 'present' : 'deleted', record } : { status: 'absent' },
        mutate: async ({ address, content }) => {
            const updated = { address, content, createdAt: 1, updatedAt: 1, revision: (record?.revision ?? 0) + 1 };
            record = updated;
            return { status: 'updated', record: updated };
        },
        list: async () => { throw new Error('The exact draft does not need the draft list'); },
    };
    const makeCipher = () => createSessionDraftCipher({
        accountStorage: mode === 'plain' ? createSessionDraftAccountStorageFixture('plain')
            : createSessionDraftAccountStorageFixture('e2ee', { type: 'dataKey', machineKey: new Uint8Array(32).fill(42) }),
        getSessionContext: () => null, randomBytes: length => new Uint8Array(length),
    });
    configureSessionDraftRepository({ scope, transport, syncEnabled: true, cipher: makeCipher() });
    const storage = new Map<string, string>();
    const otherDevice = createSessionDraftRepository({ scope, transport, syncEnabled: true, cipher: makeCipher(),
        storage: { getString: key => storage.get(key), getAllKeys: () => [...storage.keys()],
            set: (key, value) => { storage.set(key, value); }, delete: key => { storage.delete(key); } } });
    let online = false;
    const repository = createDiscussionRepository({ scope, address: home, client: client({
        list: async () => online ? { kind: 'succeeded', value: listResult([], null) } : interrupted,
        read: async () => online ? { kind: 'succeeded', value: readResult([], false, 0) } : interrupted,
        post: async input => online ? { kind: 'succeeded', value: { v: 1, serverId: home.serverId,
            message: { ...message(1, input.localId), content: input.content }, messageSeq: 1 } } : interrupted,
        create: async input => online ? { kind: 'succeeded', value: { v: 1, serverId: home.serverId,
            discussion: { ...summary(discussionId, input.creationLocalId, 1), encryptionMode: mode },
            firstMessage: { ...message(1, input.messageLocalId), content: input.content } } } : interrupted,
    }) });
    const leave = repository.mount({ discussionId });
    const hook = await renderHook(() => useDiscussionDraft({ scope, address: submittedAddress }));
    const text = 'First message';
    const localId = 'offline-draft-attempt';
    const content = buildDiscussionContent(text, []);
    try {
        await act(async () => { hook.getCurrent().setText(text); });
        await act(async () => {
            if (kind === 'post') {
                const draftSubmission = hook.getCurrent().captureSubmittedCurrentness({ kind, discussionId, localId }, { content });
                await repository.post({ discussionId, localId, content, draftSubmission });
            } else {
                const attempt = { kind, creationLocalId: localId, messageLocalId: 'offline-root' } as const;
                const draftSubmission = hook.getCurrent().captureSubmittedCurrentness(attempt, { content, title: text });
                await repository.create({ ...attempt, content, title: text, draftSubmission });
            }
        });
        expect(repository.getSnapshot().mutations[localId]?.status).toBe('outcome_unknown');
        await flushSessionDraft({ scope, address: submittedAddress });
        expect(record?.content?.t).toBe(mode === 'plain' ? 'plain' : 'encrypted');
        await otherDevice.materializeExact(scope, submittedAddress);
        expect(otherDevice.getSessionDraftSnapshot(scope, submittedAddress)).not.toBeNull();
    } finally {
        await hook.unmount();
        leave();
    }
    try {
        online = true;
        publishHomeAccountChange(scope.serverId, undefined, { source: 'connected', changesCatchUp: true });
        await vi.waitFor(() => expect(repository.getSnapshot().threads[discussionId]?.messages).toHaveLength(1));
        await vi.waitFor(() => expect(record?.content === null).toBe(true));
        await vi.waitFor(() => expect(getSessionDraftSnapshot(scope, submittedAddress)).toBeNull());
        await otherDevice.materializeExact(scope, submittedAddress, record?.revision);
        expect(otherDevice.getSessionDraftSnapshot(scope, submittedAddress)).toBeNull();
    } finally {
        repository.clear();
    }
});

describe('Discussion post with a browser draft conflict', () => {
    it.each(['this Discussion', 'a Session'] as const)('frees the box for the next message when another tab changed the draft of %s', async conflicted => {
        await prepareSessionDraftPersistenceStorage();
        const observed = vi.fn();
        let accept = (): void => { throw new Error('The post has not started'); };
        const repository = createDiscussionRepository({ scope, address: home, client: client({
            post: input => new Promise(resolve => {
                accept = () => resolve({ kind: 'succeeded', value: { v: 1, serverId: home.serverId,
                    message: { ...message(1, input.localId), content: input.content }, messageSeq: 1 } });
            }),
        }) });
        const hook = await renderHook(() => {
            const snapshot = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
            const draft = useDiscussionDraft({ scope, address: draftAddress });
            const post = useDiscussionPost({ scope, discussionId, repository, mutations: snapshot.mutations,
                messages: snapshot.threads[discussionId]?.messages ?? [], draft, draftAddress, canPost: true,
                onObservedSuccess: observed, recipientSelection: { prepareContent: content => content } });
            return { draft, post };
        });
        try {
            await act(async () => { hook.getCurrent().draft.setText('First message'); });
            writeExistingSessionDraft({ scope, sessionId: 's1', patch: { text: 'Session draft' } });
            await flushSessionDraftLocally({ scope });

            let sending: Promise<void> | undefined;
            await act(async () => { sending = hook.getCurrent().post.send(buildDiscussionContent('First message', [])); });
            expect(hook.getCurrent().post.composerBlocked).toBe(true);
            await flushSessionDraftLocally({ scope });
            const otherTab = await openOtherDraftTab();
            if (conflicted === 'this Discussion') otherTab.writeDiscussionSessionDraft({ scope, address: draftAddress, patch: { text: 'Other tab text' } });
            else otherTab.writeExistingSessionDraft({ scope, sessionId: 's1', patch: { text: 'Other tab text' } });
            await otherTab.flushSessionDraftLocally({ scope });
            if (conflicted === 'a Session') writeExistingSessionDraft({ scope, sessionId: 's1', patch: { text: 'My Session text' } });
            await act(async () => { accept(); await sending; });

            await vi.waitFor(() => expect(observed).toHaveBeenCalledOnce());
            expect(hook.getCurrent().post.composerBlocked).toBe(false);
            expect(hook.getCurrent().draft.text).toBe('');
            if (conflicted === 'a Session') expect(hook.getCurrent().draft.status).not.toBe('error');
            expect([...(await records.listBrowserRecords('session-drafts-repository-v1:')).values()].join()).toContain('Other tab text');
        } finally {
            await hook.unmount();
        }
    });
});

it('keeps a created Discussion findable while the next question still waits in the closed editor', async () => {
    await prepareSessionDraftPersistenceStorage();
    const newAddress = { kind: 'newDiscussion' } as const;
    const answer = createDeferred<void>();
    const repository = createDiscussionRepository({ scope, address: home, client: client({
        create: async input => {
            await answer.promise;
            return { kind: 'succeeded', value: { v: 1, serverId: home.serverId,
                discussion: summary(discussionId, input.creationLocalId, 1),
                firstMessage: { ...message(1, input.messageLocalId), content: input.content } } };
        },
    }) });
    const hook = await renderHook(() => useDiscussionDraft({ scope, address: newAddress }));
    const content = buildDiscussionContent('First question', []);
    const attempt = { kind: 'create', creationLocalId: 'slow-create', messageLocalId: 'slow-root' } as const;
    await act(async () => { hook.getCurrent().setText('First question'); });
    let created!: Promise<unknown>;
    await act(async () => {
        const draftSubmission = hook.getCurrent().captureSubmittedCurrentness(attempt, { content, title: 'First question' });
        created = repository.create({ ...attempt, content, title: 'First question', draftSubmission });
    });
    await act(async () => { hook.getCurrent().setText('Next question'); });
    await hook.unmount();
    answer.resolve();
    await created;
    expect(repository.getSnapshot().mutations['slow-create']?.status).toBe('observed_success');
    const kept = getSessionDraftSnapshot(scope, newAddress);
    expect(kept?.document).toMatchObject({ composer: { text: { value: 'Next question' } } });
    expect(kept?.localSupplement.discussionMutationAttempt).toMatchObject({ creationLocalId: 'slow-create' });
    repository.clear();
});
