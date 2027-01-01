import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { createPlainSessionCurrentProjectionRecordFixture, requireComposerDraftDocument } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createReducer } from '@happier-dev/session-core/reducer';
import { MessageMetaSchema, type UserTextMessage } from '@happier-dev/session-core/messages';
import { FIRST_PROMPT_FORK_STRATEGY } from '@happier-dev/protocol/sessions/metadata/sessionForkV1';
import { V2SessionByIdResponseSchema, type V2SessionRecord } from '@happier-dev/protocol/sessions/control/contract';
import type { ForkInitialPromptV1 } from './forkInitialPromptV1';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { getSessionDraftSnapshot, resetSessionDraftRepositoryForTests, subscribeSessionDraft } =
    await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const { getSessionDraftPersistenceStorage, prepareSessionDraftPersistenceStorage } =
    await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { readSessionOwnerMetadataView } = await import('@/sync/domains/session/readSessionOwnerMetadataView');
const { CREATED_SESSION_NOT_AVAILABLE_LOCALLY_ERROR } = await import('@/sync/runtime/sessionMessageDeliveryErrors');
const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } =
    await import('@/sync/domains/scope/serverCredentialAccountScope');
const { sync } = await import('@/sync/sync');
const { completeSessionForkNavigation } = await import('./completeSessionForkNavigation');
const savedHomeUrl = 'https://saved-fork.test';

async function bindHomeAccount(serverId: string) {
    const account = await resolveServerCredentialAccountScope(serverId);
    if (account.kind !== 'bound') throw new Error('Expected the signed-in Home Account');
    return captureServerCredentialAccountScopeLifetime(account);
}

describe('completeSessionForkNavigation', () => {
    let serverId: string;
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
    let accountId: string;
    let accountNumber = 0;
    let accountLifetime: Awaited<ReturnType<typeof bindHomeAccount>>;
    let row: V2SessionRecord;
    const events: string[] = [];
    const address = { kind: 'session', sessionId: 'child' } as const;
    const scope = () => ({ serverId, accountId });
    const draftText = () => {
        const snapshot = getSessionDraftSnapshot(scope(), address);
        return snapshot ? requireComposerDraftDocument(snapshot.document).composer.text.value : undefined;
    };

    beforeEach(async () => {
        installHomeGovernanceBoundaries(homes);
        accountId = 'fork-account-' + ++accountNumber;
        serverId = await homes.addHome({ name: 'Fork Home', serverUrl: 'https://fork-navigation.test', accountId });
        row = createPlainSessionCurrentProjectionRecordFixture({ id: 'child', metadata: {
            path: '/repo', host: 'test',
            forkV1: { v: 1, parentSessionId: 'parent', parentCutoffSeqInclusive: 0, createdAtMs: 1, strategy: 'replay' },
        } });
        events.length = 0;
        homes.answer(serverId, 'GET /v2/sessions/child', { select: () => {
            if (!events.includes('hydrate')) events.push('hydrate');
            return { body: { session: row } };
        } });
        homes.answer(serverId, 'PATCH /v2/sessions/child', { select: () => {
            events.push('persist');
            return { status: 403, body: { error: 'Forbidden' } };
        } });
        connection = await restoreServerAccountForTest({ serverUrl: 'https://fork-navigation.test', accountId,
            additionalRequestOrigins: [savedHomeUrl],
            request: createSessionReadBatchFetchBoundary(homes.request), configureSocket: configureConnectedServerSocketBoundary });
        accountLifetime = await bindHomeAccount(serverId);
        resetSessionDraftRepositoryForTests();
        await prepareSessionDraftPersistenceStorage();
        events.length = 0;
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await connection?.dispose();
        await homes.reset();
        resetSessionDraftRepositoryForTests();
    });

    it.each([
        { layout: 'legacy', forkPoint: { type: 'seq', upToSeqInclusive: 7 }, restores: true },
        { layout: 'current', forkPoint: { type: 'latest' }, restores: true },
        { layout: 'current', forkPoint: { type: 'seq', upToSeqInclusive: 7 }, restores: false },
    ] as const)('uses the acknowledged draft fallback only for legacy or Latest ($layout/$forkPoint.type)', async ({ layout, forkPoint, restores }) => {
        if (layout === 'legacy') {
            const { ownerMetadata: _ownerMetadata, ...wire } = row;
            row = V2SessionByIdResponseSchema.parse({ session: {
                ...wire,
                metadataLayoutVersion: 0,
                metadata: JSON.stringify({ path: '/repo', host: 'test',
                    forkV1: { v: 1, parentSessionId: 'parent', parentCutoffSeqInclusive: 6, createdAtMs: 1, strategy: 'replay' } }),
            } }).session;
        }
        const unsubscribe = subscribeSessionDraft(scope(), address, () => {
            if (draftText() === '  retry this  ' && !events.includes('draft')) events.push('draft');
        });
        const navigate = vi.fn(async () => {
            expect(draftText()).toBe(restores ? '  retry this  ' : undefined);
            expect(storage.getState().sessions.child).toBeDefined();
            events.push('navigate');
        });
        try {
            await completeSessionForkNavigation({ childSessionId: 'child', parentSessionId: 'parent', serverId,
                navigate, accountLifetime, acknowledgedDraftFallback: { forkPoint, text: '  retry this  ', sourceMessageId: 'm1' } });

            expect(navigate).toHaveBeenCalledWith('child', { serverId });
            expect(events).toEqual(restores ? ['hydrate', 'draft', 'navigate'] : ['hydrate', 'navigate']);
        } finally { unsubscribe(); }
    });

    it.each(['replay', FIRST_PROMPT_FORK_STRATEGY])('restores inline references from the source envelope for %s', async (strategy) => {
        homes.answer(serverId, 'GET /v2/sessions/parent', { body: { session: createPlainSessionCurrentProjectionRecordFixture({
            id: 'parent', metadata: { path: '/repo', host: 'test' },
        }) } });
        await sync.ensureSessionVisibleForMessageRoute('parent', { serverId });
        const token = '[Auth fix](happier-ref:session:auth)';
        const attachmentToken = '[Issue #42](happier-ref:attachment:issue-42)';
        const attachment = { v: 1, instanceId: 'issue-42', attachment: { pluginId: 'acme.issues', localId: 'issue' },
            key: '42', value: { issueId: 42 }, presentation: { label: 'Issue #42', typeLabel: 'Issue' } };
        const message: UserTextMessage = { id: 'reference-source', kind: 'user-text', localId: null, createdAt: 1, seq: 7,
            text: `Continue ${token} / ${token} / ${attachmentToken} / [Literal](happier-ref:session:auth)`, meta: MessageMetaSchema.parse({ happierStructuredInputV1: { v: 1, mentions: [
                { kind: 'happier.session', ref: 'session:auth', label: 'Auth fix', token },
            ], composerAttachments: [{ ...attachment,
                presentation: { ...attachment.presentation, dispatchContext: 'Earlier issue text' } }] } }) };
        const messagesById = { [message.id]: message };
        storage.setState(state => ({ sessionMessages: { ...state.sessionMessages, parent: {
            messagesById, messagesMap: messagesById, messageIdsOldestFirst: [message.id], messagesVersion: 1,
            reducerState: createReducer(), latestThinkingMessageId: null, latestThinkingMessageActivityAtMs: null, isLoaded: true,
        } } }));
        const ownerPrompt: ForkInitialPromptV1 = { v: 1, text: message.text, createdAtMs: 1, sourceMessageId: message.id };
        row = createPlainSessionCurrentProjectionRecordFixture({ id: 'child', metadata: {
            path: '/repo', host: 'test', forkInitialPromptV1: ownerPrompt,
            forkV1: { v: 1, parentSessionId: 'parent', parentCutoffSeqInclusive: 0, createdAtMs: 1, strategy },
        } });
        await completeSessionForkNavigation({ childSessionId: 'child', parentSessionId: 'parent', serverId,
            navigate: () => {}, accountLifetime, acknowledgedDraftFallback: {
                forkPoint: { type: 'latest' }, text: 'stale local preview', sourceMessageId: 'stale-message',
            } });
        const snapshot = getSessionDraftSnapshot(scope(), address);
        if (!snapshot) throw new Error('Expected the restored fork draft');
        const composer = requireComposerDraftDocument(snapshot.document).composer;
        expect(composer.mentions?.value).toEqual([
            expect.objectContaining({ ref: 'session:auth', tokenText: token, start: 9, end: 9 + token.length }),
            expect.objectContaining({ ref: 'session:auth', tokenText: token, start: 12 + token.length, end: 12 + token.length * 2 }),
            expect.objectContaining({ ref: 'attachment:issue-42', tokenText: attachmentToken, start: 15 + token.length * 2,
                end: 15 + token.length * 2 + attachmentToken.length }),
        ]);
        expect(composer.attachments?.value).toEqual([attachment]);
        expect(draftText()).toBe(message.text);
        expect(readSessionOwnerMetadataView(storage.getState().sessions.child!)?.forkInitialPromptV1).toEqual(ownerPrompt);
        expect(events).not.toContain('persist');
    });

    it('opens a fork on a saved Home with its draft in that Home’s signed-in Account', async () => {
        const targetAccountId = 'target-fork-account';
        const targetServerId = await homes.addHome({ name: 'Saved fork Home', serverUrl: savedHomeUrl,
            accountId: targetAccountId, active: false });
        const foreignReference = '[Private](happier-ref:session:private)';
        const text = `Continue the fork from the saved Home: ${foreignReference}`;
        homes.answer(serverId, 'GET /v2/sessions/parent', { body: { session: createPlainSessionCurrentProjectionRecordFixture({
            id: 'parent', metadata: { path: '/repo', host: 'test' },
        }) } });
        await sync.ensureSessionVisibleForMessageRoute('parent', { serverId });
        const foreignSource: UserTextMessage = { id: 'saved-prompt', kind: 'user-text', localId: null, createdAt: 1, seq: 1,
            text: foreignReference, meta: MessageMetaSchema.parse({ happierStructuredInputV1: { v: 1, mentions: [
                { kind: 'happier.session', ref: 'session:private', label: 'Private', token: foreignReference },
            ] } }) };
        const messagesById = { [foreignSource.id]: foreignSource };
        storage.setState(state => ({ sessionMessages: { ...state.sessionMessages, parent: {
            messagesById, messagesMap: messagesById, messageIdsOldestFirst: [foreignSource.id], messagesVersion: 1,
            reducerState: createReducer(), latestThinkingMessageId: null, latestThinkingMessageActivityAtMs: null, isLoaded: true,
        } } }));
        const targetRow = createPlainSessionCurrentProjectionRecordFixture({ id: 'child', metadata: {
            path: '/saved/repo', host: 'saved',
            forkV1: { v: 1, parentSessionId: 'parent', parentCutoffSeqInclusive: 6, createdAtMs: 1, strategy: 'replay' },
            forkInitialPromptV1: { v: 1, text, createdAtMs: 1, sourceMessageId: 'saved-prompt' },
        } });
        homes.answer(targetServerId, 'GET /v2/sessions/child', { body: { session: targetRow } });
        const navigate = vi.fn(async () => {
            const snapshot = getSessionDraftSnapshot({ serverId: targetServerId, accountId: targetAccountId }, address);
            const composer = snapshot && requireComposerDraftDocument(snapshot.document).composer;
            expect(composer?.text.value).toBe(text);
            expect(composer?.mentions?.value ?? []).toEqual([]);
        });

        await completeSessionForkNavigation({ childSessionId: 'child', parentSessionId: 'parent', serverId: targetServerId,
            accountLifetime: await bindHomeAccount(targetServerId), navigate });

        expect(navigate).toHaveBeenCalledWith('child', { serverId: targetServerId });
        expect(getSessionDraftSnapshot({ serverId: targetServerId, accountId }, address)).toBeNull();
    });

    it('does not write a restored draft, navigate, or persist prompt metadata for a wrong child', async () => {
        row = createPlainSessionCurrentProjectionRecordFixture({ id: 'child', metadata: {
            path: '/repo', host: 'test',
            forkV1: { v: 1, parentSessionId: 'another-parent', parentCutoffSeqInclusive: 0, createdAtMs: 1, strategy: 'replay' },
        } });
        const navigate = vi.fn();
        await expect(completeSessionForkNavigation({ childSessionId: 'child', parentSessionId: 'parent', serverId,
            navigate, accountLifetime, acknowledgedDraftFallback: { forkPoint: { type: 'latest' }, text: 'retry this' } }))
            .rejects.toThrow(CREATED_SESSION_NOT_AVAILABLE_LOCALLY_ERROR);

        expect(getSessionDraftSnapshot(scope(), address)).toBeNull();
        expect(navigate).not.toHaveBeenCalled();
        expect(events).toEqual(['hydrate']);
    });

    it('opens the child with its owner prompt intact when local draft storage fails', async () => {
        const ownerPrompt = { v: 1 as const, text: '  retry this  ', createdAtMs: 1, sourceMessageId: 'm1' };
        row = createPlainSessionCurrentProjectionRecordFixture({ id: 'child', metadata: {
            path: '/repo', host: 'test', forkInitialPromptV1: ownerPrompt,
            forkV1: { v: 1, parentSessionId: 'parent', parentCutoffSeqInclusive: 6, createdAtMs: 1, strategy: 'replay' },
        } });
        // Device persistence is the genuine boundary; draft mutation and navigation remain real.
        const persistence: { set(key: string, value: string): void } = getSessionDraftPersistenceStorage();
        const set = persistence.set.bind(persistence);
        vi.spyOn(persistence, 'set').mockImplementation((key, value) => {
            if (key.startsWith('session-drafts-repository-v1:')) throw new Error('local draft unavailable');
            return set(key, value);
        });
        const navigate = vi.fn(async () => { events.push('navigate'); });

        await completeSessionForkNavigation({ childSessionId: 'child', parentSessionId: 'parent', serverId, accountLifetime, navigate });
        expect(navigate).toHaveBeenCalledWith('child', { serverId });
        expect(readSessionOwnerMetadataView(storage.getState().sessions.child!)?.forkInitialPromptV1).toEqual(ownerPrompt);
        expect(events).toEqual(['hydrate', 'navigate']);
    });
});
