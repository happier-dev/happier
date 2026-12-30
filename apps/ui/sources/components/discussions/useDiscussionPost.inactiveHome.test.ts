import '@happier-dev/protocol/actions/actionApprovalPolicy';
import { useSyncExternalStore } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import {
    SESSION_DRAFT_V2_ROUTE_MUTATE,
    SESSION_DRAFT_V2_ROUTE_READ,
    SessionDraftMutateRequestV2Schema,
    SessionDraftMutateResponseV2Schema,
    SessionDraftReadRequestV2Schema,
    SessionDraftReadResponseV2Schema,
    type SessionDraftRecordV2,
} from '@happier-dev/protocol/drafts/sessionDraftsV2';

import { act, createDeferred, renderHook } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionDraftAccountStorageFixture, requireComposerDraftDocument } from '@/dev/testkit/fixtures/sessionDraftFixtures';
import {
    answerDiscussionThreadForTests,
    createAccountTokenForTests,
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadPreparedSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const drafts = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const { discardSessionDraftPersistenceWrites } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { createApiSessionDraftsTransport } = await import('@/sync/api/account/apiSessionDrafts');
const { createSessionDraftCipher } = await import('@/sync/encryption/sessionDraftEncryption');
const { createDiscussionClient } = await import('@/sync/api/discussions/discussionActions');
const { createDiscussionRepository } = await import('@/sync/ops/discussions/discussionRepository');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
const { buildDiscussionContent } = await import('./discussionComposerDocument');
const { useDiscussionDraft } = await import('./useDiscussionDraft');
const { useDiscussionPost } = await import('./useDiscussionPost');

const discussionId = 'save-during-send';
const draftAddress = { kind: 'discussion', discussionId } as const;

function readRecordText(record: SessionDraftRecordV2 | undefined) {
    return record?.content?.t === 'plain'
        ? requireComposerDraftDocument(record.content.v.document).composer.text.value
        : undefined;
}

afterEach(async () => {
    await discardSessionDraftPersistenceWrites();
    drafts.configureSessionDraftRepository({ syncEnabled: false });
    drafts.resetSessionDraftRepositoryForTests();
    await homes.reset();
});

it('reopens only the next Discussion draft on both devices after sending during an inactive Home save', async () => {
    await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
    const activeId = await homes.addHome({ name: 'Active Home', serverUrl: 'https://draft-send-a.test',
        serverIdentityId: 'srv_draft_send_a', accountId: 'account-a', currentAccount: true });
    const serverUrl = 'https://draft-send-b.test';
    const serverIdentityId = 'srv_draft_send_b';
    const accountId = 'account-b';
    const homeId = await homes.addHome({ name: 'Discussion Home', serverUrl, serverIdentityId, accountId,
        currentAccount: true, active: false });
    const binding = await resolveServerCredentialAccountScope(homeId);
    if (binding.kind !== 'bound') throw new Error(`Discussion Home Account scope: ${binding.kind}`);
    const { scope } = binding;
    const accountLifetime = captureServerCredentialAccountScopeLifetime(binding);
    const features = createRootLayoutFeaturesResponse({
        features: { sessions: { enabled: true, conversations: { enabled: true }, drafts: { enabled: true } } },
        capabilities: { serverIdentity: { serverIdentityId } },
    });
    homes.answer(homeId, '/v1/features', { body: features });
    homes.answer(homeId, '/v1/features/authenticated', { body: features });
    const homeThread = answerDiscussionThreadForTests(homes, homeId, { discussionId, accountId, loseCreate: false, loseFirstRejoin: false });
    const releaseFirstSave = createDeferred<void>();
    const accountToken = createAccountTokenForTests(accountId, { currentAccount: true });
    let record: SessionDraftRecordV2 | undefined;
    homes.answer(homeId, `POST ${SESSION_DRAFT_V2_ROUTE_MUTATE}`, { select: (input, { init }) => {
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${accountToken}`);
        const mutation = SessionDraftMutateRequestV2Schema.parse(input);
        expect(mutation.address).toEqual(draftAddress);
        if (mutation.expectedRevision !== (record?.revision ?? 'absent')) {
            return { body: SessionDraftMutateResponseV2Schema.parse({ status: 'conflict', current: record ?? { status: 'absent' } }) };
        }
        const revision = (record?.revision ?? 0) + 1;
        record = { address: draftAddress, content: mutation.content, revision, createdAt: 1, updatedAt: revision };
        return {
            body: SessionDraftMutateResponseV2Schema.parse({ status: 'updated', record }),
            ...(revision === 1 ? { respondAfter: releaseFirstSave.promise } : {}),
        };
    } });
    homes.answer(homeId, `POST ${SESSION_DRAFT_V2_ROUTE_READ}`, { select: (input, { init }) => {
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${accountToken}`);
        expect(SessionDraftReadRequestV2Schema.parse(input).address).toEqual(draftAddress);
        return { body: SessionDraftReadResponseV2Schema.parse(record
            ? { status: record.content ? 'present' : 'deleted', record }
            : { status: 'absent' }) };
    } });
    const exactReads = () => homes.requestsFor(SESSION_DRAFT_V2_ROUTE_READ).filter(request => request.serverId === homeId).length;
    const activeHome = () => resolveServerProfileScopeIdForIdentifier(getActiveServerSnapshot().serverId);
    const draftProps = { scope, accountLifetime, address: draftAddress };
    const client = createDiscussionClient({ scope, availability: 'available' });
    const created = await client.create({ creationLocalId: 'fixture-thread', messageLocalId: 'fixture-root',
        title: 'Discussion on Home B', content: buildDiscussionContent('A first message', []) });
    expect(created).toMatchObject({ kind: 'succeeded', value: { discussion: { id: discussionId } } });
    expect(activeHome()).toBe(resolveServerProfileScopeIdForIdentifier(activeId));
    const repository = createDiscussionRepository({ scope, address: { serverId: scope.serverId }, client });
    await repository.refreshDiscussion(discussionId);
    expect(repository.getSnapshot().threads[discussionId]).toMatchObject({
        status: 'ready', summary: { capabilities: { postMessages: true } },
    });
    const leave = repository.mount({ discussionId });
    const composer = await renderHook(() => {
        const snapshot = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
        const thread = snapshot.threads[discussionId];
        const draft = useDiscussionDraft(draftProps);
        const post = useDiscussionPost({ scope, discussionId, repository, mutations: snapshot.mutations,
            messages: thread?.messages ?? [], draft, draftAddress, canPost: thread?.summary?.capabilities.postMessages === true,
            threadStatus: thread?.status, recipientSelection: { prepareContent: (content, options) =>
                draft.prepareContent(content, { ...options, recipients: [] }) } });
        return { draft, post };
    });
    const sentText = 'This reply was sent';
    const sentContent = buildDiscussionContent(sentText, []);
    const nextText = 'This is the next unsent reply';
    try {
        await vi.waitFor(() => expect(exactReads()).toBeGreaterThan(0));
        await act(async () => { composer.getCurrent().draft.setText(sentText); });
        await vi.waitFor(() => expect(readRecordText(record)).toBe(sentText), { timeout: 10_000 });
        await act(async () => {
            const { draft, post } = composer.getCurrent();
            await post.send(buildDiscussionContent(draft.text, draft.mentions), undefined, { askNobody: true });
        });
        expect(homeThread.messages).toHaveLength(2);
        expect(homeThread.messages[1]?.content).toEqual({ t: 'plain', v: sentContent });
        await vi.waitFor(() => expect(composer.getCurrent().draft.text).toBe(''));
        expect(readRecordText(record)).toBe(sentText);
        await act(async () => { composer.getCurrent().draft.setText(nextText); });
        expect(composer.getCurrent().draft.text).toBe(nextText);
        await act(async () => { releaseFirstSave.resolve(); });
        await vi.waitFor(() => {
            expect(readRecordText(record)).toBe(nextText);
            expect(composer.getCurrent().draft).toMatchObject({ status: 'clean', text: nextText, pendingMutationAttempt: null });
        }, { timeout: 10_000 });
    } finally {
        releaseFirstSave.resolve();
        await composer.unmount();
        leave();
        repository.clear();
    }

    const beforeReopen = exactReads();
    drafts.resetSessionDraftRepositoryForTests();
    const sender = await renderHook(() => useDiscussionDraft(draftProps));
    try {
        await vi.waitFor(() => {
            expect(exactReads()).toBeGreaterThan(beforeReopen);
            expect(sender.getCurrent().text).toBe(nextText);
        });
    } finally {
        await sender.unmount();
    }

    const otherDeviceStorage = new Map<string, string>();
    const otherDevice = drafts.createSessionDraftRepository({
        scope, syncEnabled: true,
        storage: {
            getAllKeys: () => [...otherDeviceStorage.keys()],
            getString: key => otherDeviceStorage.get(key),
            set: (key, value) => { otherDeviceStorage.set(key, value); },
            delete: key => { otherDeviceStorage.delete(key); },
        },
        cipher: createSessionDraftCipher({ accountStorage: createSessionDraftAccountStorageFixture('plain'),
            getSessionContext: () => null, randomBytes: length => new Uint8Array(length) }),
        transport: createApiSessionDraftsTransport({ request: (path, init) => {
            const headers = new Headers(init?.headers);
            headers.set('authorization', `Bearer ${accountToken}`);
            return homes.request(new URL(path, serverUrl), { ...init, headers });
        } }),
    });
    await otherDevice.materializeExact(scope, draftAddress);
    expect(otherDevice.getSessionComposerDraftSnapshot(scope, draftAddress)?.composer.text.value).toBe(nextText);
    expect(homeThread.messages).toHaveLength(2);
    expect(activeHome()).toBe(resolveServerProfileScopeIdForIdentifier(activeId));
});
