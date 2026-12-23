import { createSessionDraftAccountStorageFixture } from '@/dev/testkit/fixtures/sessionDraftFixtures';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { act } from 'react-test-renderer';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { Session } from '@/sync/domains/state/storageTypes';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { canonicalSessionDraftAddressV1 } from '@happier-dev/protocol/drafts/sessionDrafts';

vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
installDisconnectedServerSocketBoundary();
vi.stubGlobal('indexedDB', new IDBFactory());
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
await loadSyncSingletonForTests();
const repository = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const persistence = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const scopeKeys = await import('@/sync/domains/scope/serverAccountScope');
const serialization = await import('@/sync/ops/sessionDrafts/sessionDraftSerializedScope');
const composer = await import('@/components/sessions/agentInput/composerTextStore');
const { useDraft } = await import('./useDraft');
const { createSessionFixture, createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
const { createPlainAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
const { SessionDraftDocumentV1Schema, SESSION_DRAFT_ROUTE_MUTATE } = await import('@happier-dev/protocol/drafts/sessionDrafts');
const { createSessionDraftPrivatePayloadV2, SessionDraftRecordV2Schema, SESSION_DRAFT_V2_ROUTE_READ } = await import('@happier-dev/protocol/drafts/sessionDraftsV2');
const { createApiSessionDraftsTransport } = await import('@/sync/api/account/apiSessionDrafts');
const { createSessionDraftCipher } = await import('@/sync/encryption/sessionDraftEncryption');

let account: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let sessions: Map<string, Session>;
let fixtureOrdinal = 0;

beforeEach(async () => {
    sessions = new Map();
    await persistence.prepareSessionDraftPersistenceStorage();
    account = await restoreServerAccountForTest({
        serverUrl: 'https://retained-session-drafts.test', accountId: `retained-draft-account-${++fixtureOrdinal}`,
        request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            const json = (value: unknown) => Response.json(value);
            if (path === '/v1/features' || path === '/v1/features/authenticated') return json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            const sessionId = path.startsWith('/v2/sessions/') ? decodeURIComponent(path.slice('/v2/sessions/'.length)) : null;
            const session = sessionId ? sessions.get(sessionId) : null;
            if (session && (!init?.method || init.method === 'GET')) {
                const record = createPlainSessionCurrentProjectionRecordFixture({ id: session.id });
                const { ownerMetadata: _ownerMetadata, ...legacyRecord } = record;
                return json({ session: SessionCurrentProjectionRecordV1Schema.parse({ ...legacyRecord,
                    metadataLayoutVersion: 0, metadata: JSON.stringify(session.metadata),
                }) });
            }
            return new Response('{}', { status: 404 });
        },
    });
});

afterEach(async () => {
    await standardCleanup();
    await account?.dispose();
    account = undefined;
    repository.resetSessionDraftRepositoryForTests();
});
afterAll(() => vi.unstubAllGlobals());

async function loadOwners() {
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected a restored Account lifetime');
    return {
        lifetime,
        repository, persistence, scopeKeys, serialization, composer, useDraft, createSessionFixture,
    };
}

describe('useDraft retained custody', () => {
    it('clears the accepted prompt in the text leaf without rendering the draft host', async () => {
        const owners = await loadOwners();
        const scope = owners.lifetime.scope;
        const session = owners.createSessionFixture({ id: 'accepted-draft', serverId: scope.serverId });
        const address = { kind: 'session' as const, sessionId: session.id };
        const textStore = owners.composer.createComposerTextStore('');
        let hostRenders = 0;
        const hook = await renderHook(() => {
            hostRenders += 1;
            owners.useDraft(session.id, textStore, { accountLifetime: owners.lifetime, session, active: true });
        });

        try {
            await act(async () => textStore.setPrompt('prompt sent to the runner'));
            const currentness = owners.repository.captureSessionDraftCurrentness({ scope, address, fieldIds: ['composer.text'] });
            expect(owners.repository.getSessionComposerDraftSnapshot(scope, address)?.composer.text.value)
                .toBe('prompt sent to the runner');
            const rendersBeforeReceipt = hostRenders;
            await act(async () => {
                expect(owners.repository.clearSessionDraftCurrentnessLocal({
                    scope, address, currentness, fieldIds: ['composer.text'], clearComposerReferencesWithCurrentText: true,
                })).toBe(true);
            });
            expect(textStore.getPrompt()).toBe('');
            expect(hostRenders).toBe(rendersBeforeReceipt);
        } finally {
            await hook.unmount();
        }
    });

    it.each(['the same Account', 'another Account'] as const)('keeps what is being typed when the sign-in is replaced only for %s', async next => {
        const owners = await loadOwners();
        const { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { scope } = owners.lifetime;
        const session = owners.createSessionFixture({ id: 'renewed-sign-in', serverId: scope.serverId });
        const textStore = owners.composer.createComposerTextStore('');
        // Somebody types: every key goes behind what the box holds at that moment.
        const type = (key: string) => act(async () => textStore.setPrompt(textStore.getPrompt() + key));
        const hook = await renderHook(({ lifetime }: { lifetime: typeof owners.lifetime }) => {
            owners.useDraft(session.id, textStore, { accountLifetime: lifetime, session, active: true });
        }, { initialProps: { lifetime: owners.lifetime } });
        try {
            await type('Stored draft. Fi');
            // The Home exchanged the 0.2 sign-in: the old lifetime ends and a new one begins.
            await act(async () => retireActiveServerAccountScopeLifetime());
            if (next === 'the same Account') await type('r');
            if (next === 'another Account') await act(async () => getStorage().getState().activateProfileScope({ ...scope, accountId: 'another-account' }));
            const renewed = captureActiveServerAccountScopeLifetime();
            if (!renewed) throw new Error('Expected the next Account lifetime');
            await hook.rerender({ lifetime: renewed });
            if (next === 'another Account') {
                expect(textStore.getPrompt(), 'no text of one person for another').toBe('');
                return;
            }
            await type('st');
            expect(textStore.getPrompt()).toBe('Stored draft. First');
            expect(owners.repository.getSessionComposerDraftSnapshot(scope, { kind: 'session', sessionId: session.id })?.composer.text.value)
                .toBe('Stored draft. First');
        } finally { await hook.unmount(); }
    });

    it('saves a file reference put into the text by the composer document, without another key press', async () => {
        const owners = await loadOwners();
        const scope = owners.lifetime.scope;
        const session = owners.createSessionFixture({ id: 'attached-draft', serverId: scope.serverId, encryptionMode: 'plain' });
        sessions.set(session.id, session);
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        getStorage().setState({ sessions: { [session.id]: session } });
        const { createExistingSessionComposerDocumentOwner } = await import('@/components/sessions/composer/existingSessionComposerDocumentOwner');
        const document = createExistingSessionComposerDocumentOwner({ scope, ref: { kind: 'session', sessionId: session.id } });
        const textStore = owners.composer.createComposerTextStore('');
        const hook = await renderHook(() => owners.useDraft(session.id, textStore,
            { accountLifetime: owners.lifetime, session, active: true, autoSaveInterval: 20,
                // No draft read of its own: it would replace the Home configured below.
                presented: { get: () => false, subscribe: () => () => undefined } }));
        const savedDrafts: Array<Readonly<{ text: unknown; mentions: unknown }>> = [];
        owners.repository.configureSessionDraftRepository({ scope, syncEnabled: true,
            transport: createApiSessionDraftsTransport({ request: async (path, init) => {
                if (path !== SESSION_DRAFT_ROUTE_MUTATE) return new Response('{}', { status: 404 });
                const { address, content } = JSON.parse(String(init?.body));
                const { composer: saved } = content.v.document;
                savedDrafts.push({ text: saved.text.value, mentions: saved.mentions.value });
                return Response.json({ status: 'updated',
                    record: { address, content, revision: savedDrafts.length, createdAt: 1, updatedAt: 1 } });
            } }),
            cipher: createSessionDraftCipher({ accountStorage: createSessionDraftAccountStorageFixture('plain'),
                getSessionContext: () => ({ mode: 'plain' }),
                randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)) }) });
        await act(async () => textStore.setPrompt('Read '));
        await act(async () => { await vi.waitFor(() => expect(savedDrafts.at(-1)?.text).toBe('Read '), { timeout: 5_000 }); });

        const ref = 'attachment:00000000-0000-4000-8000-000000000077';
        const token = `[note.txt](happier-ref:${ref})`;
        await act(async () => { expect(document.apply(document.read().revision, { text: `Read ${token}`, attachments: [],
            references: [{ ref, token, label: 'note.txt', kind: 'attachment', start: 5, end: 5 + token.length }] })).toMatchObject({ status: 'applied' }); });
        expect(textStore.getPrompt()).toBe(`Read ${token}`);
        await act(async () => { await vi.waitFor(() => expect(savedDrafts.at(-1)?.text).toBe(`Read ${token}`), { timeout: 5_000 }); });
        expect(savedDrafts.at(-1)?.mentions).toMatchObject([{ ref, label: 'note.txt' }]);
        await hook.unmount();
    });

    it.each([
        { seed: 'fork', switchSession: false },
        { seed: 'initial', switchSession: false },
        { seed: 'fork', switchSession: true },
        { seed: 'initial', switchSession: true },
    ] as const)('preserves unreadable retained content and $seed seed custody (Session switch: $switchSession)', async ({ seed, switchSession }) => {
        const owners = await loadOwners();
        const scope = owners.lifetime.scope;
        const address = { kind: 'session' as const, sessionId: 'retained-session' };
        owners.repository.writeExistingSessionDraft({ scope, sessionId: address.sessionId, patch: { text: 'Retained intent' }, materializationIntent: 'seeded' });
        const original = owners.repository.getSessionDraftSnapshot(scope, address)?.document;
        if (!original) throw new Error('Expected a genuine retained Session draft');
        const storage = owners.persistence.getSessionDraftPersistenceStorage();
        const key = owners.serialization.sessionDraftRowKey(
            owners.scopeKeys.serverAccountScopedStorageKey('session-drafts-repository-v1', scope), canonicalSessionDraftAddressV1(address));
        const replica: unknown = JSON.parse(storage.getString(key)!);
        if (!replica || typeof replica !== 'object' || Array.isArray(replica)) throw new Error('Expected retained replica');
        const retainedDocument = { ...original, v: 99 };
        const repairableAcknowledgedDraft = seed === 'initial' && !switchSession;
        storage.set(key, JSON.stringify({ ...replica, localRawDocument: retainedDocument,
            ...(repairableAcknowledgedDraft ? { baseRevision: 1, baseRawDocument: retainedDocument,
                pendingFieldMutations: [], status: 'clean' } : {}),
        }));
        owners.repository.resetSessionDraftRepositoryForTests();
        const base = owners.createSessionFixture({ id: address.sessionId, serverId: scope.serverId });
        if (!base.metadata) throw new Error('Expected Session fixture metadata');
        const metadata = seed === 'fork'
            ? { ...base.metadata, forkInitialPromptV1: { v: 1 as const, text: 'Pending seed', createdAtMs: 1 } }
            : { ...base.metadata, sessionInitialPromptV1: { v: 1, text: 'Pending seed', mode: 'append', createdAtMs: 1 } as const };
        const target = { ...base, metadata };
        const previous = owners.createSessionFixture({ id: 'previous-session', serverId: scope.serverId });
        sessions.set(target.id, target);
        sessions.set(previous.id, previous);
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        getStorage().setState({ sessions: { [target.id]: target, [previous.id]: previous } });
        if (switchSession) owners.repository.writeExistingSessionDraft({ scope, sessionId: previous.id, patch: { text: 'Previous unsent text' }, materializationIntent: 'seeded' });
        const textStore = owners.composer.createComposerTextStore('');
        let hostRenders = 0;
        const hook = await renderHook((session: Session) => {
            hostRenders += 1;
            owners.useDraft(session.id, textStore, { accountLifetime: owners.lifetime, session, active: true });
        }, { initialProps: switchSession ? previous : target });
        if (switchSession) {
            expect(textStore.getPrompt()).toBe('Previous unsent text');
            await hook.rerender(target);
        }
        await flushHookEffects();
        expect(owners.repository.getSessionDraftSnapshot(scope, address)?.document).toEqual(retainedDocument);
        expect(textStore.getPrompt()).toBe('');
        expect(getStorage().getState().sessions[target.id]?.metadata).toMatchObject(seed === 'fork'
            ? { forkInitialPromptV1: { text: 'Pending seed' } }
            : { sessionInitialPromptV1: { text: 'Pending seed' } });
        if (repairableAcknowledgedDraft) {
            // One genuine remote read replaces acknowledged retained custody with a readable
            // empty document. No intermediate absence may consume and then erase the seed.
            const readable = SessionDraftDocumentV1Schema.parse(original);
            const empty = { ...readable, composer: { ...readable.composer,
                text: { ...readable.composer.text, value: '' } } };
            const remoteRecord = SessionDraftRecordV2Schema.parse({ address, revision: 2, createdAt: 1, updatedAt: 2,
                content: { t: 'plain', v: createSessionDraftPrivatePayloadV2(address, empty) } });
            await act(async () => {
                await owners.repository.materializeExactSessionDraftWithScopedRuntime({ scope, address,
                    isCurrent: owners.lifetime.isCurrent,
                    runtime: {
                        transport: createApiSessionDraftsTransport({ request: async (path) => path === SESSION_DRAFT_V2_ROUTE_READ
                            ? Response.json({ status: 'present', record: remoteRecord }) : new Response('{}', { status: 404 }) }),
                        cipher: createSessionDraftCipher({ accountStorage: createSessionDraftAccountStorageFixture('plain'),
                            getSessionContext: (id) => sessions.get(id)?.encryptionMode === 'plain' ? { mode: 'plain' } : null,
                            randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)) }),
                    },
                });
            });
            await flushHookEffects();
            expect(textStore.getPrompt()).toBe('Pending seed');
            expect(owners.repository.getSessionComposerDraftSnapshot(scope, address)?.composer.text.value).toBe('Pending seed');
            const rendersBeforeTyping = hostRenders;
            await act(async () => textStore.setPrompt('Explicitly edited after recovery'));
            expect(owners.repository.getSessionComposerDraftSnapshot(scope, address)?.composer.text.value).toBe('Explicitly edited after recovery');
            expect(hostRenders).toBe(rendersBeforeTyping);
        }
        await hook.unmount();
    });
});
