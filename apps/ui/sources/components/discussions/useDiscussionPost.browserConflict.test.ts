import { act } from 'react-test-renderer';
import { useSyncExternalStore } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/sync/domains/state/browserRecordStorage', async () =>
    (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());

import { renderHook } from '@/dev/testkit';
import * as records from '@/sync/domains/state/browserRecordStorage';
import { createDiscussionRepository } from '@/sync/ops/discussions/discussionRepository';
import { address as home, client, message, scope } from '@/sync/ops/discussions/discussionRepository.testkit';
import { openOtherDraftTab } from '@/sync/ops/sessionDrafts/sessionDraftOtherTab.testkit';
import { discardSessionDraftPersistenceWrites, prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { flushSessionDraftLocally, resetSessionDraftRepositoryForTests, writeExistingSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { buildDiscussionContent } from './discussionComposerDocument';
import { useDiscussionDraft } from './useDiscussionDraft';
import { useDiscussionPost } from './useDiscussionPost';

const discussionId = 'discussion-a';
const draftAddress = { kind: 'discussion', discussionId } as const;

afterEach(async () => {
    await discardSessionDraftPersistenceWrites();
    resetSessionDraftRepositoryForTests();
    await records.clearBrowserRecords();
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
