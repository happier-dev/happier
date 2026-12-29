import { afterEach, expect, it, vi } from 'vitest';
import type { SessionOrganizationBatchResponseV1 } from '@happier-dev/protocol/sessions/organization/batch';

import { createDeferred } from '@/dev/testkit';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { getStorage } from '@/sync/domains/state/storageStore';

import { setSessionFolderAssignments } from './setSessionFolderAssignment';

const applyBatch = vi.hoisted(() => vi.fn());
vi.mock('@/sync/api/session/sessionOrganizationApi', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/api/session/sessionOrganizationApi')>(),
    applySessionOrganizationBatch: applyBatch,
}));

const serverId = 'section-move-home';
const sessionId = 'session-1';

afterEach(() => {
    applyBatch.mockReset();
    getStorage().getState().clearSessionOrganizationForServer(serverId);
});

it.each(['section-b', null])('keeps the newer move to %s when the older reply arrives last', async (destination) => {
    const reply = (folderId: string | null) => ({
        results: [{ sessionId, ok: true as const, result: { sessionId, folderId } }],
    });
    const first = createDeferred<ReturnType<typeof reply>>();
    const second = createDeferred<ReturnType<typeof reply>>();
    applyBatch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const scope = { credentials: { token: 'test-token', secret: 'test-secret' }, serverId, sessionIds: [sessionId] };
    const earlier = setSessionFolderAssignments({ ...scope, folderId: 'section-a' });
    const later = setSessionFolderAssignments({ ...scope, folderId: destination });
    const readFolder = () => getStorage().getState().sessionOrganizationFolderAssignmentsBySessionKey[
        buildSessionOrganizationSessionKey(serverId, sessionId)
    ]?.folderId ?? null;

    expect(readFolder()).toBe(destination);
    second.resolve(reply(destination));
    await later;
    first.resolve(reply('section-a'));
    await earlier;

    expect(readFolder()).toBe(destination);
});

it.each([
    { accepted: true, refreshedFolder: 'section-a' },
    { accepted: false, refreshedFolder: 'section-c' },
])('keeps the second move through a refresh (accepted: $accepted)', async ({ accepted, refreshedFolder }) => {
    const store = getStorage();
    const first = createDeferred<SessionOrganizationBatchResponseV1>();
    const second = createDeferred<SessionOrganizationBatchResponseV1>();
    applyBatch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const scope = { credentials: { token: 'test-token', secret: 'test-secret' }, serverId, sessionIds: [sessionId] };
    const earlier = setSessionFolderAssignments({ ...scope, folderId: 'section-a' });
    const later = setSessionFolderAssignments({ ...scope, folderId: 'section-b' });
    const readFolder = (id: string) => store.getState().sessionOrganizationFolderAssignmentsBySessionKey[
        buildSessionOrganizationSessionKey(serverId, id)
    ]?.folderId;

    first.resolve({ results: [{ sessionId, ok: true, result: { sessionId, folderId: 'section-a' } }] });
    await earlier;
    store.getState().applySessionOrganizationSnapshot(serverId, {
        schemaVersion: 1, version: 1, pins: [], folders: [],
        folderAssignments: [{ sessionId, folderId: refreshedFolder }, { sessionId: 'other', folderId: 'section-d' }],
        tags: [], tagAssignments: [], orderEntries: [], labels: [],
    }, { includeAllFolderAssignments: true });
    const duringRefresh = readFolder(sessionId);
    second.resolve({ results: [accepted
        ? { sessionId, ok: true, result: { sessionId, folderId: 'section-b' } }
        : { sessionId, ok: false, error: 'session-not-found' }] });
    await later;

    expect(readFolder(sessionId)).toBe(accepted ? 'section-b' : refreshedFolder);
    expect(duringRefresh).toBe('section-b');
    expect(readFolder('other')).toBe('section-d');
});
