import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { SESSION_DRAFT_ROUTE_MUTATE } from '@happier-dev/protocol/drafts/sessionDrafts';
import {
    SESSION_DRAFT_V2_ROUTE_MUTATE,
    SESSION_DRAFT_V2_ROUTE_READ,
    SessionDraftMutateRequestV2Schema,
    SessionDraftMutateResponseV2Schema,
    SessionDraftReadRequestV2Schema,
    SessionDraftReadResponseV2Schema,
    type SessionDraftAddressV2,
    type SessionDraftRecordV2,
} from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { act, createDeferred, createSessionFixture, renderHook } from '@/dev/testkit';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionDraftAccountStorageFixture, requireComposerDraftDocument } from '@/dev/testkit/fixtures/sessionDraftFixtures';
import {
    createAccountTokenForTests,
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadPreparedSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const drafts = await import('./sessionDraftRepository');
const { createApiSessionDraftsTransport } = await import('@/sync/api/account/apiSessionDrafts');
const { createSessionDraftCipher } = await import('@/sync/encryption/sessionDraftEncryption');
const { getActiveServerSnapshot, setActiveServer } = await import('@/sync/domains/server/serverRuntime');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
const { getHomeAccountChangeDemandedServerIds, publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { parseToken } = await import('@/utils/auth/parseToken');
const { encodeBase64 } = await import('@/encryption/base64');
const { useDiscussionDraft } = await import('@/components/discussions/useDiscussionDraft');
const { createSessionDraftPersistenceStorage, discardSessionDraftPersistenceWrites, prepareSessionDraftPersistenceStorage } = await import('./sessionDraftPersistenceStorage');
const { listBrowserRecords, readBrowserRecord, updateBrowserRecords, writeBrowserRecord } = await import('@/sync/domains/state/browserRecordStorage');
const { createServerFetchAtEndpoint } = await import('@/sync/http/client');
const { resolveAccountScopedStorageContext } = await import('@/sync/encryption/accountStorageContext');
const { deleteExistingSessionDraft } = await import('@/components/sessions/drafts/deleteExistingSessionDraft');

type Scope = Readonly<{ serverId: string; accountId: string }>;
type DraftStorage = Parameters<typeof drafts.createSessionDraftRepository>[0]['storage'];
type Writer = Pick<ReturnType<typeof drafts.createSessionDraftRepository>,
    'writeExistingSessionDraft' | 'writeNewSessionDraft' | 'writeDiscussionSessionDraft'>;

const accountId = 'account-b';
const replacementAccountId = 'account-c';
const mutationRoutes = [SESSION_DRAFT_ROUTE_MUTATE, SESSION_DRAFT_V2_ROUTE_MUTATE];
const session = { kind: 'session', sessionId: 'draft-session' } as const;
const newSession = { kind: 'newSession', draftId: '00000000-0000-4000-8000-000000000001' } as const;
const discussion = { kind: 'discussion', discussionId: 'draft-discussion' } as const;
const addresses = [session, newSession, discussion] satisfies SessionDraftAddressV2[];

beforeEach(async () => {
    await homes.reset();
});

afterEach(async () => {
    await discardSessionDraftPersistenceWrites();
    drafts.configureSessionDraftRepository({ syncEnabled: false });
    drafts.resetSessionDraftRepositoryForTests();
    await homes.reset();
});

function typeText(writer: Writer, scope: Scope, address: SessionDraftAddressV2, text: string) {
    const patch = { text };
    if (address.kind === 'session') {
        writer.writeExistingSessionDraft({ scope, sessionId: address.sessionId, patch });
    } else if (address.kind === 'newSession') {
        writer.writeNewSessionDraft({ scope, draftId: address.draftId, materializationIntent: 'userEdit', patch });
    } else if (address.kind === 'discussion') {
        writer.writeDiscussionSessionDraft({ scope, address, patch });
    } else {
        throw new Error('Unsupported composer fixture address');
    }
}

function createClient(scope: Scope, transport: ReturnType<typeof createApiSessionDraftsTransport>, secret?: Uint8Array, storage?: DraftStorage) {
    const values = new Map<string, string>();
    return drafts.createSessionDraftRepository({
        storage: storage ?? {
            getString: key => values.get(key),
            getAllKeys: () => [...values.keys()],
            set: (key, value) => { values.set(key, value); },
            delete: key => { values.delete(key); },
        },
        scope,
        syncEnabled: true,
        transport,
        cipher: createSessionDraftCipher({
            accountStorage: secret
                ? createSessionDraftAccountStorageFixture('e2ee', { type: 'legacy', secret })
                : createSessionDraftAccountStorageFixture('plain'),
            getSessionContext: () => ({ mode: 'plain' }),
            randomBytes: size => new Uint8Array(size),
        }),
    });
}

async function requireHomeScope(profileId: string): Promise<Scope> {
    const resolution = await resolveServerCredentialAccountScope(profileId);
    if (resolution.kind !== 'bound') throw new Error(`The fixture Home has no credential scope: ${resolution.kind}`);
    return resolution.scope;
}

async function makeHomes(address: SessionDraftAddressV2, scenario: string, secret?: Uint8Array) {
    const activeProfileId = await homes.addHome({
        name: 'Active Home', serverUrl: 'https://draft-a.test', serverIdentityId: 'srv_draft_active',
        accountId: 'account-a', currentAccount: true,
    });
    const targetUrl = `https://draft-${scenario}.test`;
    const serverIdentityId = `srv_draft_${scenario}`;
    const targetProfileId = await homes.addHome({
        name: 'Other Home', serverUrl: targetUrl, serverIdentityId, accountId, currentAccount: true, active: false,
        ...(secret ? {
            accountEncryptionMode: 'e2ee',
            credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(secret, 'base64url') },
        } : {}),
    });
    if (secret) {
        homes.answer(targetProfileId, ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, {
            body: createLegacyAccountEncryptionCurrentnessFixture({ secret }),
        });
    }
    const [active, target] = await Promise.all([requireHomeScope(activeProfileId), requireHomeScope(targetProfileId)]);
    const features = createRootLayoutFeaturesResponse({
        features: { sessions: { enabled: true, drafts: { enabled: true } } },
        capabilities: { serverIdentity: { serverIdentityId } },
    });
    for (const path of ['/v1/features', '/v1/features/authenticated']) {
        homes.answer(targetProfileId, path, { body: features });
    }
    if (address.kind === 'session') {
        homes.answer(targetProfileId, `GET /v2/sessions/${address.sessionId}`, {
            body: createPlainSessionByIdResponseFixture(createSessionFixture({
                id: address.sessionId, serverId: target.serverId, encryptionMode: 'plain',
            })),
        });
    }
    const rows = new Map<string, SessionDraftRecordV2>();
    const rowFor = (id = accountId) => rows.get(id);
    const readAccount = (init?: RequestInit): string => {
        const bearer = new Headers(init?.headers).get('authorization');
        if (!bearer?.startsWith('Bearer ')) throw new Error('A draft request needs a signed-in Account');
        return parseToken(bearer.slice('Bearer '.length));
    };
    let online = true;
    for (const path of mutationRoutes) {
        homes.answer(targetProfileId, `POST ${path}`, { select: (input, { init }) => {
            if (!online) return { dispatchThenFail: true };
            const id = readAccount(init);
            const request = SessionDraftMutateRequestV2Schema.parse(input);
            expect(request.address).toEqual(address);
            const current = rows.get(id);
            if (request.expectedRevision !== (current?.revision ?? 'absent')) {
                return { body: SessionDraftMutateResponseV2Schema.parse({ status: 'conflict', current: current ?? { status: 'absent' } }) };
            }
            const revision = (current?.revision ?? 0) + 1;
            const record = {
                address, content: request.content, revision, createdAt: 1, updatedAt: revision,
            };
            rows.set(id, record);
            return { body: SessionDraftMutateResponseV2Schema.parse({ status: 'updated', record }) };
        } });
    }
    homes.answer(targetProfileId, `POST ${SESSION_DRAFT_V2_ROUTE_READ}`, { select: (input, { init }) => {
        expect(SessionDraftReadRequestV2Schema.parse(input).address).toEqual(address);
        const record = rowFor(readAccount(init));
        return { body: SessionDraftReadResponseV2Schema.parse(record
            ? { status: record.content ? 'present' : 'deleted', record }
            : { status: 'absent' }) };
    } });
    const writerWithStorage = (storage?: DraftStorage) => createClient(active, createApiSessionDraftsTransport({
        request: async () => { throw new Error('Other Home draft used the active Home transport'); },
    }), undefined, storage);
    const writer = writerWithStorage();
    const anotherDevice = (id = accountId, storage?: DraftStorage) => {
        const scope = { ...target, accountId: id };
        return createClient(scope, createApiSessionDraftsTransport({
            request: (path, init) => {
                const headers = new Headers(init?.headers);
                headers.set('Authorization', `Bearer ${createAccountTokenForTests(id, { currentAccount: true })}`);
                return homes.request(new URL(path, targetUrl), { ...init, headers });
            },
        }), secret, storage);
    };
    const reopen = async (id = accountId) => {
        const reader = anotherDevice(id);
        const scope = { ...target, accountId: id };
        await reader.materializeExact(scope, address);
        return requireComposerDraftDocument(reader.getSessionDraftSnapshot(scope, address)?.document)?.composer.text.value;
    };
    return {
        active, target, targetProfileId, targetUrl, writer, writerWithStorage, anotherDevice, reopen, rowFor,
        setOnline: (value: boolean) => { online = value; },
        mutations: () => mutationRoutes.flatMap(path => homes.requestsFor(path)),
    };
}

function openDraftTabStorage() {
    return createSessionDraftPersistenceStorage({
        legacy: { getAllKeys: () => [], getString: () => undefined, delete: () => {} },
        records: {
            list: () => listBrowserRecords('session-drafts-repository-v1:'),
            read: readBrowserRecord,
            updateMany: updateBrowserRecords,
        },
    });
}

function publishReadyHome(home: Awaited<ReturnType<typeof makeHomes>>) {
    publishHomeAccountChange(home.target.serverId, undefined, { source: 'connected', changesCatchUp: true, firstConnect: true });
}

describe('recovering draft saves to an inactive Home', () => {
    it('defers startup recovery and waits for the offline draft’s original Account without opening the draft', async () => {
        const home = await makeHomes(discussion, 'restart');
        const params = { scope: home.target, address: discussion };
        const text = 'These unsent words survived closing the app';
        const previousTab = home.writerWithStorage(openDraftTabStorage());
        await previousTab.flushSessionDraftLocally(params);
        home.setOnline(false);
        try {
            typeText(previousTab, home.target, discussion, text);
            await expect(previousTab.flushSessionDraft(params)).resolves.toMatchObject({ status: 'offline' });
            await previousTab.flushSessionDraftLocally(params);
            expect(home.rowFor()).toBeUndefined();
        } finally {
            previousTab.resetForTests();
        }
        expect(getHomeAccountChangeDemandedServerIds()).not.toContain(home.target.serverId);

        const attemptsBeforeRecovery = home.mutations().length;
        // Prepares the singleton's previously unopened browser storage, reading committed IndexedDB bytes.
        await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
        expect(getHomeAccountChangeDemandedServerIds()).not.toContain(home.target.serverId);
        expect(home.mutations()).toHaveLength(attemptsBeforeRecovery);

        await homes.switchAccount(home.targetProfileId, replacementAccountId, { currentAccount: true });
        home.setOnline(true);
        await drafts.recoverStoredHomeDrafts();
        expect(getHomeAccountChangeDemandedServerIds()).not.toContain(home.target.serverId);
        expect(home.mutations()).toHaveLength(attemptsBeforeRecovery);
        expect(await home.reopen(replacementAccountId)).toBeUndefined();

        await homes.switchAccount(home.targetProfileId, accountId, { currentAccount: true });
        await vi.waitFor(() => {
            expect(home.rowFor()?.revision).toBe(1);
            expect(getHomeAccountChangeDemandedServerIds()).not.toContain(home.target.serverId);
        }, { timeout: 10_000 });
        expect(await home.reopen()).toBe(text);
        expect(resolveServerProfileScopeIdForIdentifier(getActiveServerSnapshot().serverId)).toBe(home.active.serverId);
    });

    it.each([
        { status: 'error', httpStatus: 400 },
        { status: 'unsupported', httpStatus: 404 },
    ])('keeps a $status draft for an explicit save on either Home', async ({ status, httpStatus }) => {
        const home = await makeHomes(discussion, status);
        const params = { scope: home.target, address: discussion };
        const localStorage = openDraftTabStorage();
        await localStorage.prepare();
        const previousTab = home.anotherDevice(accountId, localStorage);
        const text = 'Keep these words until the user can save them';
        homes.answer(home.targetProfileId, `POST ${SESSION_DRAFT_V2_ROUTE_MUTATE}`, { status: httpStatus, body: {} });
        try {
            typeText(previousTab, home.target, discussion, text);
            await expect(previousTab.flushSessionDraft(params)).resolves.toMatchObject({ status: 'error' });
            expect(previousTab.getSessionDraftSnapshot(home.target, discussion)?.status).toBe(status);
            await previousTab.flushSessionDraftLocally(params);
            await previousTab.retryPendingSessionDrafts(home.target);
        } finally {
            previousTab.resetForTests();
        }

        await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
        await drafts.reloadSessionDraftFromLocalPersistence(params);
        await drafts.recoverStoredHomeDrafts();
        expect({
            attempts: home.mutations().length,
            observed: getHomeAccountChangeDemandedServerIds().includes(home.target.serverId),
            draft: drafts.getSessionComposerDraftSnapshot(home.target, discussion)?.composer.text.value,
        }).toEqual({ attempts: 1, observed: false, draft: text });
    });

    it('saves an older clean replica with pending field edits against its stored CAS revision on reconnect', async () => {
        await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
        const home = await makeHomes(discussion, 'legacy');
        const params = { scope: home.target, address: discussion };
        const localStorage = openDraftTabStorage();
        const previousTab = home.anotherDevice(accountId, localStorage);
        await localStorage.prepare();
        const originalKeys = new Set(localStorage.getAllKeys());
        typeText(previousTab, home.target, discussion, 'Base saved by the earlier app');
        await expect(previousTab.flushSessionDraft(params)).resolves.toEqual({ status: 'clean' });
        const pendingText = 'Unsent edit written by the earlier app';
        typeText(previousTab, home.target, discussion, pendingText);
        await previousTab.flushSessionDraftLocally(params);
        const newKeys = localStorage.getAllKeys().filter(key => !originalKeys.has(key));
        expect(newKeys).toHaveLength(1);
        const key = newKeys[0]!;
        const raw = await readBrowserRecord(key);
        if (raw === undefined) throw new Error('The previous tab did not commit the draft');
        const replica: Record<string, unknown> = JSON.parse(raw);
        expect(replica).toMatchObject({ baseRevision: 1, pendingFieldMutations: [expect.any(Object)] });
        // The b412bd1a8be repository wrote inactive edits with clean status and retained field mutations.
        await writeBrowserRecord(key, JSON.stringify({ ...replica, status: 'clean' }));
        previousTab.resetForTests();
        await drafts.reloadSessionDraftFromLocalPersistence(params);
        await prepareSessionDraftPersistenceStorage();

        expect(await home.reopen()).toBe('Base saved by the earlier app');
        await drafts.recoverStoredHomeDrafts();
        publishReadyHome(home);
        await vi.waitFor(() => expect(home.rowFor()?.revision).toBe(2), { timeout: 10_000 });
        expect(home.mutations().map(request => SessionDraftMutateRequestV2Schema.parse(request.input).expectedRevision)).toEqual(['absent', 1]);
        expect(await home.reopen()).toBe(pendingText);
    });

    it('saves once to the original Home after its active runtime retires during Account sealing', async () => {
        await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
        const home = await makeHomes(discussion, 'switch');
        const params = { scope: home.target, address: discussion };
        const releaseSeal = createDeferred<void>();
        const currentness = createPlainAccountEncryptionCurrentnessFixture();
        let holdNextRead = true;
        homes.answer(home.targetProfileId, ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, { select: () => {
            if (!holdNextRead) return { body: currentness };
            holdNextRead = false;
            return { body: currentness, respondAfter: releaseSeal.promise };
        } });
        await setActiveServer({ serverId: home.targetProfileId });
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.targetUrl, { serverId: home.targetProfileId });
        if (!credentials) throw new Error('The active Home needs its signed-in Account');
        const request = createServerFetchAtEndpoint({ endpointUrl: home.targetUrl, serverId: home.target.serverId, credentials });
        // Install the real repository cipher with its normal Account currentness read at the HTTP boundary.
        drafts.configureSessionDraftRepository({
            scope: home.target,
            syncEnabled: true,
            transport: createApiSessionDraftsTransport({ request }),
            cipher: createSessionDraftCipher({
                accountStorage: usage => resolveAccountScopedStorageContext(credentials, { usage, request, serverId: home.target.serverId }),
                getSessionContext: () => null,
                randomBytes: size => new Uint8Array(size),
            }),
        });
        const text = 'Typed before changing to another Home';
        typeText(drafts, home.target, discussion, text);
        const saving = drafts.flushSessionDraft(params);
        try {
            await vi.waitFor(() => expect(holdNextRead).toBe(false), { timeout: 10_000 });
            expect(home.mutations()).toHaveLength(0);
            await setActiveServer({ serverId: home.active.serverId });
            drafts.configureSessionDraftRepository({ scope: home.active, syncEnabled: false });
            expect(resolveServerProfileScopeIdForIdentifier(getActiveServerSnapshot().serverId)).toBe(home.active.serverId);
        } finally {
            releaseSeal.resolve();
            await saving;
        }
        await vi.waitFor(() => expect(home.rowFor()?.revision).toBe(1), { timeout: 10_000 });
        expect(home.mutations().map(request => request.serverId)).toEqual([home.targetProfileId]);
        expect(await home.reopen()).toBe(text);
    });

    it('keeps an inactive Home with drafts disabled local-only and lets the Session Delete remove it', async () => {
        await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
        const home = await makeHomes(session, 'disabled');
        const params = { scope: home.target, address: session };
        const features = createRootLayoutFeaturesResponse({
            features: { sessions: { enabled: true, drafts: { enabled: false } } },
            capabilities: { serverIdentity: { serverIdentityId: home.target.serverId } },
        });
        for (const path of ['/v1/features', '/v1/features/authenticated']) {
            homes.answer(home.targetProfileId, path, { body: features });
        }
        const text = 'Only this device should see these words';
        typeText(drafts, home.target, session, text);
        const autosave = await drafts.flushSessionDraft(params);
        expect(drafts.getSessionComposerDraftSnapshot(home.target, session)?.composer.text.value).toBe(text);
        expect(home.mutations()).toHaveLength(0);
        await drafts.flushSessionDraftLocally(params);
        drafts.resetSessionDraftRepositoryForTests();
        await drafts.recoverStoredHomeDrafts();
        expect(getHomeAccountChangeDemandedServerIds()).not.toContain(home.target.serverId);
        await deleteExistingSessionDraft({ scope: home.target, sessionId: session.sessionId });
        expect(drafts.getSessionComposerDraftSnapshot(home.target, session)?.composer.text.value).toBeUndefined();
        expect(autosave).toEqual({ status: 'local-only' });
        expect(home.mutations()).toHaveLength(0);
        expect(await home.reopen()).toBeUndefined();
    });
});

describe('draft saves to a Home while another Home is active', () => {
    beforeEach(async () => {
        await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
    });

    it.each(addresses)('sends a $kind draft to its Home and lets a second device read it', async address => {
        const home = await makeHomes(address, address.kind.toLowerCase());
        const text = 'Words for the other Home';
        typeText(home.writer, home.target, address, text);
        expect(requireComposerDraftDocument(home.writer.getSessionDraftSnapshot(home.target, address)?.document)?.composer.text.value).toBe(text);
        await expect(home.writer.flushSessionDraft({ scope: home.target, address })).resolves.toEqual({ status: 'clean' });
        expect(home.mutations().map(request => request.serverId)).toEqual([home.targetProfileId]);
        expect(home.rowFor()?.content?.t).toBe('plain');
        expect(await home.reopen()).toBe(text);
        expect(resolveServerProfileScopeIdForIdentifier(getActiveServerSnapshot().serverId)).toBe(home.active.serverId);
    });

    it('saves once after twenty Discussion keystrokes and clears the sent draft on the second device', async () => {
        const home = await makeHomes(discussion, 'debounce');
        const text = 'abcdefghijklmnopqrst';
        const hook = await renderHook(() => useDiscussionDraft({ scope: home.target, address: discussion }));
        try {
            await act(async () => {
                for (let length = 1; length <= text.length; length += 1) {
                    hook.getCurrent().setText(text.slice(0, length));
                }
            });
            expect(home.mutations()).toHaveLength(0);
            await vi.waitFor(() => {
                expect(drafts.getSessionDraftSnapshot(home.target, discussion)?.status).toBe('clean');
                expect(home.mutations()).toHaveLength(1);
            }, { timeout: 10_000 });
            expect(await home.reopen()).toBe(text);

            const submission = hook.getCurrent().captureSubmittedCurrentness();
            await act(async () => {
                await expect(hook.getCurrent().clearAfterObservedSuccess(submission)).resolves.toBe(true);
            });
            await vi.waitFor(() => {
                expect(home.rowFor()?.content).toBeNull();
                expect(home.mutations()).toHaveLength(2);
            }, { timeout: 10_000 });
            expect(await home.reopen()).toBeUndefined();
        } finally {
            await hook.unmount();
        }
    });

    it('saves a conflict resolution on the inactive Home and lets another device reopen the chosen text', async () => {
        const home = await makeHomes(newSession, 'conflict');
        const params = { scope: home.target, address: newSession };
        typeText(home.writer, home.target, newSession, 'Shared text');
        await expect(home.writer.flushSessionDraft(params)).resolves.toEqual({ status: 'clean' });

        const other = home.anotherDevice();
        await other.materializeExact(home.target, newSession);
        typeText(other, home.target, newSession, 'Words from the second device');
        await expect(other.flushSessionDraft(params)).resolves.toEqual({ status: 'clean' });

        const chosen = 'Words I want to keep';
        typeText(home.writer, home.target, newSession, chosen);
        await expect(home.writer.flushSessionDraft(params)).resolves.toEqual({ status: 'conflict' });
        const field = home.writer.getSessionDraftSnapshot(home.target, newSession)?.conflict?.fields[0];
        expect(field).toMatchObject({ mine: chosen, synced: 'Words from the second device' });
        await home.writer.resolveSessionDraftConflict({ ...params, fieldId: field!.fieldId, action: 'keepDevice' });
        expect(await home.reopen()).toBe(chosen);
    });

    it('uses the inactive E2EE Account key for a draft that another device can decrypt', async () => {
        const home = await makeHomes(newSession, 'encrypted', new Uint8Array(32).fill(17));
        const text = 'Private text belonging on the other Home';
        typeText(home.writer, home.target, newSession, text);
        await expect(home.writer.flushSessionDraft({ scope: home.target, address: newSession })).resolves.toEqual({ status: 'clean' });
        expect(home.rowFor()?.content?.t).toBe('encrypted');
        expect(JSON.stringify(home.mutations()[0]?.input)).not.toContain(text);
        expect(await home.reopen()).toBe(text);
    });

    it('retries a locally retained draft when the inactive Home reconnects', async () => {
        const home = await makeHomes(discussion, 'offline');
        const params = { scope: home.target, address: discussion };
        const text = 'Typed while the other Home was offline';
        home.setOnline(false);
        typeText(drafts, home.target, discussion, text);
        await drafts.flushSessionDraft(params);
        expect(home.rowFor()).toBeUndefined();
        expect(drafts.getSessionComposerDraftSnapshot(home.target, discussion)?.composer.text.value).toBe(text);
        expect(getHomeAccountChangeDemandedServerIds()).toContain(home.target.serverId);

        home.setOnline(true);
        publishHomeAccountChange(home.target.serverId, undefined, { source: 'connected', changesCatchUp: true, firstConnect: true });
        await vi.waitFor(() => {
            expect(home.rowFor()?.content?.t).toBe('plain');
            expect(drafts.getSessionDraftSnapshot(home.target, discussion)?.status).toBe('clean');
            expect(getHomeAccountChangeDemandedServerIds()).not.toContain(home.target.serverId);
        }, { timeout: 10_000 });
        expect(await home.reopen()).toBe(text);
        expect(resolveServerProfileScopeIdForIdentifier(getActiveServerSnapshot().serverId)).toBe(home.active.serverId);
    });

    it.each(['sign-out', 'replacement'] as const)('releases draft reconnect demand after %s and resumes when the original Account returns', async departure => {
        const home = await makeHomes(discussion, departure);
        const params = { scope: home.target, address: discussion };
        const text = 'This belongs to the signed-out Account';
        home.setOnline(false);
        typeText(drafts, home.target, discussion, text);
        await expect(drafts.flushSessionDraft(params)).resolves.toMatchObject({ status: 'offline' });
        expect(getHomeAccountChangeDemandedServerIds()).toContain(home.target.serverId);
        const attemptsBeforeDeparture = home.mutations().length;

        if (departure === 'sign-out') {
            await expect(TokenStorage.removeCredentialsForServerUrl(home.targetUrl, { serverId: home.targetProfileId })).resolves.toBe(true);
            expect(getHomeAccountChangeDemandedServerIds()).not.toContain(home.target.serverId);
        }
        home.setOnline(true);
        await homes.switchAccount(home.targetProfileId, replacementAccountId, { currentAccount: true });
        expect(getHomeAccountChangeDemandedServerIds()).not.toContain(home.target.serverId);
        expect(home.mutations()).toHaveLength(attemptsBeforeDeparture);
        expect(await home.reopen(replacementAccountId)).toBeUndefined();
        expect(drafts.getSessionComposerDraftSnapshot(home.target, discussion)?.composer.text.value).toBe(text);

        await homes.switchAccount(home.targetProfileId, accountId, { currentAccount: true });
        await vi.waitFor(() => {
            expect(home.rowFor()?.content?.t).toBe('plain');
            expect(drafts.getSessionDraftSnapshot(home.target, discussion)?.status).toBe('clean');
            expect(getHomeAccountChangeDemandedServerIds()).not.toContain(home.target.serverId);
        }, { timeout: 10_000 });
        expect(home.rowFor(replacementAccountId)).toBeUndefined();
        expect(home.mutations()).toHaveLength(attemptsBeforeDeparture + 1);
        expect(await home.reopen()).toBe(text);
        expect(resolveServerProfileScopeIdForIdentifier(getActiveServerSnapshot().serverId)).toBe(home.active.serverId);
    });
});
