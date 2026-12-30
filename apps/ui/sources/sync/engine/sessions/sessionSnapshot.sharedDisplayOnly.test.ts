import { createPredecessorSessionOwnerWriteContentFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, expect, it, vi } from 'vitest';
import { applyDisplayTitleSessionMetadata, buildScopedSessionBirthMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { projectSessionDisplayV1, SessionDisplayProjectionV1Schema } from '@happier-dev/protocol/sessions';
import { V2SessionListResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { SESSION_READ_BATCH_OWNER_METADATA_PROJECTION } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { storage } from '@/sync/domains/state/storage';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createCompactSessionListRowFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createSessionDisplayCrypto } from '@/sync/encryption/sessionDisplayCrypto';
import { Encryption } from '@/sync/encryption/encryption';
import { encodeBase64 } from '@/encryption/base64';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { isUserFacingSession } from '@/sync/domains/session/listing/isUserFacingSession';
import { fetchAndApplySessions } from './sessionSnapshot';
import { fetchAndApplySessionById } from './sessionById';

const initialState = storage.getState();
afterEach(() => { vi.restoreAllMocks(); storage.setState(initialState, true); });

type Leaves = 'both leaves' | 'shared leaf only';

/** Encrypted Sessions of this Account whose title is only in the shared document, as every current writer stores it. */
async function createColdList(params: Readonly<{ leaves: Leaves; count: number; hidden?: string; withoutOwnerMetadata?: string }>) {
    const serverId = 'shared-title-home';
    const secret = new Uint8Array(32).fill(81);
    const credentials = { token: 'shared-title', secret: encodeBase64(secret) };
    const accountCurrentness = createLegacyAccountEncryptionCurrentnessFixture({ secret });
    const encoder = await Encryption.create(secret);
    const encryption = await Encryption.create(secret);
    const ids = Array.from({ length: params.count }, (_, index) => `shared-title-${index}`);
    const dataKey = new Uint8Array(32).fill(83);
    await encoder.initializeSessions(new Map(ids.map(id => [id, dataKey])), { serverId });
    const dataEncryptionKey = encodeBase64(await encoder.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' }));
    const viewer = createSessionOwnerViewerFixture(createSessionFixture({ id: 'shared-title-viewer' }));
    const birth = buildScopedSessionBirthMetadata('other-computer', { directory: { kind: 'path', path: '~' } });
    const sessions = await Promise.all(ids.map(async (id, index) => {
        const owner = createSessionOwnerMetadataV1({ metadata: id === params.hidden
            ? { ...birth, systemSessionV1: { v: 1, key: 'voice_carrier', hidden: true } } : birth });
        if (!owner.ok) throw new Error('Expected owner metadata');
        const sessionEncryption = encoder.getSessionEncryption(id)!;
        const sharedMetadata = projectSessionSharedMetadataV1({ metadata: applyDisplayTitleSessionMetadata(birth, {
            title: `Title ${index}`, updatedAt: 3, staleBehavior: 'bump-if-value-changed',
        }) });
        const display = projectSessionDisplayV1({ sharedMetadata,
            ownerMetadata: params.leaves === 'both leaves' ? owner.ownerMetadata : undefined });
        const crypto = createSessionDisplayCrypto({ sessionMode: 'e2ee', accountMode: 'e2ee', credentials, sessionEncryption,
            accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('e2ee', credentials) });
        return {
            ...createPlainSessionCurrentProjectionRecordFixture({ id, metadataVersion: 3 }),
            viewer, encryptionMode: 'e2ee' as const, metadata: await sessionEncryption.encryptRaw(sharedMetadata), dataEncryptionKey,
            ownerMetadata: id === params.withoutOwnerMetadata ? null : sealSessionOwnerMetadataEnvelopeV1({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                material: { type: 'legacy', secret }, ownerMetadata: owner.ownerMetadata,
                randomBytes: size => new Uint8Array(size).fill(84),
            }),
            displayProjectionV1: SessionDisplayProjectionV1Schema.parse({ v: 1, sourceMetadataVersion: 3, metadataLayoutVersion: 1,
                shared: await crypto.encodeSharedDisplay(display.shared),
                ...(display.owner ? { owner: crypto.encodeOwnerDisplay(display.owner) } : {}) }),
        };
    }));
    const wire = V2SessionListResponseSchema.parse({ sessions: sessions.map(createCompactSessionListRowFixture) });
    const sessionDataKeys = new Map<string, Uint8Array>();
    const batches: { ids: string[]; projection: string | null }[] = [];
    const openedKeys = vi.spyOn(encryption, 'decryptEncryptionKeys');
    const readRow = (id: string) => storage.getState().sessionListRowsByServerId[serverId]?.[id];
    return {
        ids, batches, readRow,
        openedKeyCount: () => openedKeys.mock.calls.reduce((sum, [values]) => sum + values.length, 0),
        listed: () => ids.filter(id => isUserFacingSession(readRow(id)!)),
        names: () => ids.map(id => getSessionName(readRow(id)!, serverId, { snapshotOnly: true })),
        load: () => fetchAndApplySessions({
            serverId, credentials, encryption, sessionDataKeys, accountCurrentness, sessionListBackgroundHydrationMaxRows: 0,
            request: async (path, init) => {
                const url = new URL(path, 'https://shared-title.test');
                if (url.pathname === '/v2/sessions/active') return Response.json({ sessions: [] });
                if (url.pathname === '/v2/sessions') return Response.json(wire);
                if (url.pathname !== '/v2/sessions/read-batch') return Response.json({ error: 'unavailable' }, { status: 503 });
                const wanted: string[] = JSON.parse(String(init.body)).sessionIds;
                batches.push({ ids: wanted, projection: url.searchParams.get('projection') });
                return Response.json({ results: sessions.filter(({ id }) => wanted.includes(id)).map(session => ({
                    sessionId: session.id, detail: { status: 200, body: { session } } })) });
            },
            getCurrentSessionListRenderable: readRow,
            applySessionListRenderables: rows => storage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'ordinary', mode: 'replace' }),
            applySessionListRenderablePatches: patches => storage.getState().applyServerScopedSessionListRowPatches(serverId, patches),
            applySessions: rows => storage.getState().applySessions(rows), log: { log() {} },
        }),
        /** What a row entering the viewport reads. */
        show: (id: string) => fetchAndApplySessionById({
            serverId, sessionId: id, credentials, encryption, sessionDataKeys, accountCurrentness,
            contentDemand: 'list-display', includeTurnsProjection: false,
            request: async () => Response.json({ session: sessions.find(session => session.id === id) }),
            applySessions: rows => storage.getState().applySessions(rows), getCurrentSessionListRenderable: readRow,
            applySessionListRows: entries => storage.getState().applyServerScopedSessionListRows(
                serverId, entries.map(entry => entry.row), { source: 'rowOnly', mode: 'append' }),
            log: { log() {} },
        }),
    };
}

it('lists own Sessions whose runner wrote only the shared display, and names them once shown', async () => {
    const list = await createColdList({ leaves: 'shared leaf only', count: 3, hidden: 'shared-title-2' });
    await list.load();
    expect(list.listed()).toEqual(['shared-title-0', 'shared-title-1']);
    expect(list.batches).toEqual([{ ids: list.ids, projection: SESSION_READ_BATCH_OWNER_METADATA_PROJECTION }]);
    expect(list.openedKeyCount()).toBe(0);

    await list.load();
    expect(list.batches).toHaveLength(1);

    for (const id of list.listed()) expect((await list.show(id)).ok).toBe(true);
    expect(list.names().slice(0, 2)).toEqual(['Title 0', 'Title 1']);
    await list.load();
    expect(list.names().slice(0, 2)).toEqual(['Title 0', 'Title 1']);
    expect(list.batches).toHaveLength(1);
});

it('opens no Session key for rows of a cold list that nobody shows', async () => {
    const list = await createColdList({ leaves: 'both leaves', count: 200 });
    await list.load();
    expect(list.listed()).toHaveLength(200);
    expect(list.openedKeyCount()).toBe(0);
    expect(list.batches).toEqual([]);

    expect((await list.show('shared-title-0')).ok).toBe(true);
    expect(list.names()[0]).toBe('Title 0');
});
