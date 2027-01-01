import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionSystemRecordStoredSchema } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';

import { act, renderHook } from '@/dev/testkit';
import { createLockedEncryptedSessionByIdResponseFixture, createPlainSessionByIdResponseFixture, createSessionDataKeyFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const { readDestinationInstanceTitle, resolveCompactAppDestinations, resolveDestinationRefFromHref, useDestinationInstanceTitles, useDestinationInstanceTitleSources } = await import('./compactAppDestinationCatalog');
const { t } = await import('@/text');

const sessionId = 'board-tabs';
const recordsPath = `/v2/sessions/${sessionId}/system-records`;
const itemPath = (itemId: string, targetSessionId = sessionId) =>
    `/v2/sessions/${targetSessionId}/system-records/record?owner=host&namespace=surface&kind=item.v1&localId=${itemId}`;
const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });

const note = (text: string) => ({ kind: 'declarative', document: { version: 1, root: { kind: 'markdown', text } } });
const installedWidget = { kind: 'widget', instance: { v: 1, id: 'instance-1',
    definition: { kind: 'installed', surface: { pluginId: 'acme.metrics', localId: 'burn-rate' } }, bindings: {} } };

function storedItem(itemId: string, title: string, source: unknown = note(title), revision = 'ssr1.AAAACHN5c3JlY18xAAAAAQ') {
    return SessionSystemRecordStoredSchema.parse({ id: itemId, revision,
        address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: itemId },
        content: { t: 'plain', v: { v: 1, destination: 'board', title, frame: 'card', height: { mode: 'auto', fallback: 'regular' }, source } },
        createdAt: '2026-09-05T00:00:00.000Z', updatedAt: '2026-09-05T00:00:00.000Z' });
}

/** A restored tab: its address is all this device kept, and its page is not mounted. */
function restoredTab(key: string, serverId: string | null, itemId?: string, targetSessionId = sessionId) {
    const ref = resolveDestinationRefFromHref(catalog, `/session/${targetSessionId}/details?details=board${itemId ? `&boardItemId=${itemId}` : ''}${serverId ? `&serverId=${serverId}` : ''}`);
    if (!ref) throw new Error(`Unregistered fixture destination: ${key}`);
    return { key, ref };
}

describe('Board item tab titles', () => {
    let serverId: string;
    beforeEach(async () => {
        await homes.reset();
        serverId = await homes.addHome({ name: 'Board tabs', serverUrl: 'https://board-tabs.example.test', accountId: 'alice' });
        homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: createPlainSessionByIdResponseFixture(createSessionFixture({ id: sessionId, serverId })) });
    });
    afterEach(async () => { await homes.reset(); });

    it('names each restored item tab after its own item, leaves the whole Board as Board, and follows a rename', async () => {
        homes.answer(serverId, itemPath('plan'), { body: { record: storedItem('plan', 'Release plan') } });
        homes.answer(serverId, itemPath('risks'), { body: { record: storedItem('risks', 'Open risks') } });
        const entries = [restoredTab('board', serverId), restoredTab('plan', serverId, 'plan'), restoredTab('risks', serverId, 'risks')];
        const hook = await renderHook(() => useDestinationInstanceTitles(catalog, entries));
        try {
            await waitForHomeGovernance(() => expect([...hook.getCurrent()]).toEqual([
                ['board', t('sessionBoard.title')], ['plan', 'Release plan'], ['risks', 'Open risks'],
            ]));
            // The phone switcher, drag preview and Recents read the same names without subscribing.
            expect(entries.map(entry => readDestinationInstanceTitle(catalog, entry.ref))).toEqual([t('sessionBoard.title'), 'Release plan', 'Open risks']);
            // Naming a tab reads that one item, never the Board's inventory.
            expect(homes.requestsFor(itemPath('plan'))).toHaveLength(1);
            expect(homes.requests.filter(request => request.path.startsWith(`${recordsPath}?`))).toEqual([]);

            homes.answer(serverId, itemPath('plan'), { body: { record: storedItem('plan', 'Launch plan', note('Launch plan'), 'ssr1.AAAACHN5c3JlY18xAAAAAg') } });
            const { sync } = await import('@/sync/sync');
            await act(async () => sync.readSessionSystemRecordObservation({ serverId, sessionId })!.repository.invalidate(
                { serverId, sessionId }, [{ owner: 'host', namespace: 'surface', kind: 'item.v1', localId: 'plan' }]));
            await waitForHomeGovernance(() => expect(hook.getCurrent().get('plan')).toBe('Launch plan'));
            expect(hook.getCurrent().get('risks')).toBe('Open risks');
        } finally { await hook.unmount(); }
    });

    it('uses the Board-item kind mark for a restored tab', async () => {
        homes.answer(serverId, itemPath('plan'), { body: { record: storedItem('plan', 'Release plan') } });
        const entries = [restoredTab('board', serverId), restoredTab('plan', serverId, 'plan')];
        const hook = await renderHook(() => useDestinationInstanceTitleSources(catalog, entries));
        try {
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent().get('plan')?.getSnapshot()).toBe('Release plan');
                expect(hook.getCurrent().get('plan')?.icon).toBe('note');
            });
            expect(hook.getCurrent().get('board')?.icon).toBe('chats-circle');
        } finally { await hook.unmount(); }
    });

    it('names an item on the active Home when its address carries no Home', async () => {
        homes.answer(serverId, itemPath('plan'), { body: { record: storedItem('plan', 'Release plan') } });
        const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
        await act(async () => { await setActiveServerId(serverId); });
        const entries = [restoredTab('plan', null, 'plan')];
        const hook = await renderHook(() => useDestinationInstanceTitles(catalog, entries));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().get('plan')).toBe('Release plan'));
            expect(readDestinationInstanceTitle(catalog, entries[0]!.ref)).toBe('Release plan');
        } finally { await hook.unmount(); }
    });

    it('stays Board for a removed item and for a widget that only has an internal id', async () => {
        homes.answer(serverId, itemPath('gone'), { body: { record: null } });
        homes.answer(serverId, itemPath('widget'), { body: { record: storedItem('widget', 'burn-rate', installedWidget) } });
        homes.answer(serverId, itemPath('plan'), { body: { record: storedItem('plan', 'Release plan') } });
        const entries = [restoredTab('gone', serverId, 'gone'), restoredTab('widget', serverId, 'widget'), restoredTab('plan', serverId, 'plan')];
        const hook = await renderHook(() => useDestinationInstanceTitles(catalog, entries));
        try {
            const { sync } = await import('@/sync/sync');
            const settled = (itemId: string) => sync.readSessionSystemRecordObservation({ serverId, sessionId })?.repository
                .getSnapshot({ serverId, sessionId }, { type: 'read', address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: itemId } });
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent().get('plan')).toBe('Release plan');
                expect(settled('gone')?.lastError?.status).toBe('not_found');
                expect(settled('widget')?.data?.id).toBe('widget');
            });
            await act(async () => undefined);
            expect(hook.getCurrent().get('gone')).toBe(t('sessionBoard.title'));
            expect(hook.getCurrent().get('widget')).toBe(t('sessionBoard.title'));
        } finally { await hook.unmount(); }
    });

    it('stays Board for an item this device cannot open', async () => {
        // A recipient keeps transcript access while awaiting its Session key envelope.
        const lockedSessionId = 'board-tabs-locked';
        const session = createSessionFixture({
            id: lockedSessionId, serverId, accessLevel: 'view', encryptionMode: 'e2ee',
            encryptedContentAvailability: 'encrypted_access_pending',
        });
        homes.answer(serverId, `/v2/sessions/${lockedSessionId}`, { body: await createLockedEncryptedSessionByIdResponseFixture(session) });

        const { AES256Encryption } = await import('@/sync/encryption/encryptor');
        const { encodeBase64 } = await import('@/encryption/base64');
        const record = storedItem('sealed', 'Sealed plan');
        if (record.content.t !== 'plain') throw new Error('Expected plaintext Board-item fixture');
        const [ciphertext] = await new AES256Encryption(createSessionDataKeyFixture()).encrypt([record.content.v]);
        if (!ciphertext) throw new Error('Expected encrypted Board-item fixture');
        homes.answer(serverId, itemPath('sealed', lockedSessionId), {
            body: { record: { ...record, content: { t: 'encrypted', c: encodeBase64(ciphertext, 'base64') } } },
        });
        const entries = [restoredTab('sealed', serverId, 'sealed', lockedSessionId)];
        const hook = await renderHook(() => useDestinationInstanceTitles(catalog, entries));
        try {
            const { sync } = await import('@/sync/sync');
            const { readRetainedSessionSurfaceItem } = await import('@/sync/domains/session/board/observeSessionSurfaceItem');
            // The record arrived and was tried, so Board is the settled name and not the loading one.
            await waitForHomeGovernance(() => {
                const held = sync.readSessionSystemRecordObservation({ serverId, sessionId: lockedSessionId });
                expect(held && readRetainedSessionSurfaceItem({ ...held, itemId: 'sealed' })).toMatchObject({ status: 'ready', item: { state: { kind: 'locked' } } });
            });
            expect(hook.getCurrent().get('sealed')).toBe(t('sessionBoard.title'));
            expect(readDestinationInstanceTitle(catalog, entries[0]!.ref)).toBe(t('sessionBoard.title'));
        } finally { await hook.unmount(); }
    });
});
