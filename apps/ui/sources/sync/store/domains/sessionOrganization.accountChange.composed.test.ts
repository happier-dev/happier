import { describe, expect, it, onTestFinished } from 'vitest';
import { SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1 } from '@happier-dev/protocol/sessions/organization/batch';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { storage } from '@/sync/domains/state/storage';
import { sessionOrganizationTupleKeyBelongsToServer } from '@/sync/domains/session/organization/keys';
import { createDeferred } from '@/dev/testkit';
import { fetchAndApplySessionOrganizationSnapshot } from '@/sync/ops/sessionOrganization/fetchSessionOrganizationSnapshot';
import { fetchAndApplySessionFolderAssignments } from '@/sync/ops/sessionOrganization/fetchSessionFolderAssignments';
import { setSessionPins } from '@/sync/ops/sessionOrganization/setSessionPin';
import { setSessionFolderAssignments } from '@/sync/ops/sessionOrganization/setSessionFolderAssignment';
import { setSessionTagAssignments } from '@/sync/ops/sessionOrganization/setSessionTagAssignments';
import { upsertSessionFolder } from '@/sync/ops/sessionOrganization/upsertSessionFolder';
import { upsertSessionTag } from '@/sync/ops/sessionOrganization/upsertSessionTag';
import type { SessionOrganizationBatchTransport } from '@/sync/ops/sessionOrganization/sessionOrganizationBatch';

function organization(version: number, folderId: string) {
    return {
        schemaVersion: 1 as const, version, pins: [],
        folders: [{ folderId, folderKey: `${folderId}-key`, parentFolderId: null, parentFolderKey: null, sortKey: null, archivedAt: null,
            createdAt: 1, updatedAt: 1, display: { t: 'plain' as const, v: { name: folderId } } }],
        folderAssignments: [], tags: [], tagAssignments: [], orderEntries: [], labels: [],
    };
}

/** Folder names, pins and labels are one Account's private organization, and their version is per Account. */
describe('Session Organization across an Account change on one Home', () => {
    const readFolderIds = (serverId: string) => Object.entries(storage.getState().sessionOrganizationFoldersByFolderKey)
        .filter(([key]) => sessionOrganizationTupleKeyBelongsToServer(key, serverId)).map(([, folder]) => folder?.folderId);

    it.each(['signed-out', 'switched'] as const)('withdraws the previous Account organization once the Home has %s, and admits the next Account at its own version', async change => {
        const network = await installSessionOpsNetworkBoundary();
        onTestFinished(() => network.dispose());
        const home = await network.addHome('https://account-change-organization', 'organization-account-a');
        await loadSyncSingletonForTests();
        const apply = (snapshot: ReturnType<typeof organization>) => storage.getState().applySessionOrganizationSnapshot(home.id, snapshot as never);
        apply(organization(50, 'a-private-folder'));
        expect(readFolderIds(home.id)).toEqual(['a-private-folder']);

        if (change === 'signed-out') await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
        expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id },
            { token: createAccountTokenForTests('organization-account-b') })).toBe(true);
        expect(readFolderIds(home.id)).toEqual([]);

        apply(organization(0, 'b-own-folder'));
        expect(readFolderIds(home.id)).toEqual(['b-own-folder']);
    });

    async function homeWithAccountA(suffix: string) {
        const network = await installSessionOpsNetworkBoundary();
        onTestFinished(() => network.dispose());
        const home = await network.addHome(`https://account-change-organization-${suffix}`, `organization-race-a-${suffix}`);
        await loadSyncSingletonForTests();
        const credentials = (await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id }))!;
        const admitAccountB = async () => expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id },
            { token: createAccountTokenForTests(`organization-race-b-${suffix}`) })).toBe(true);
        return { home, credentials, admitAccountB, network };
    }
    const organizationContent = () => JSON.stringify([
        storage.getState().sessionOrganizationFoldersByFolderKey, storage.getState().sessionOrganizationTagsByTagKey,
        storage.getState().sessionOrganizationPinsBySessionKey, storage.getState().sessionOrganizationFolderAssignmentsBySessionKey,
        storage.getState().sessionOrganizationTagAssignmentsBySessionKey,
    ]);

    it('drops the previous Account snapshot landing after the next Account was admitted, and does not block that Account', async () => {
        const { home, credentials, admitAccountB } = await homeWithAccountA('snapshot');
        const held = createDeferred<Response>();
        const issued = fetchAndApplySessionOrganizationSnapshot({ credentials, serverId: home.id, serverUrl: home.serverUrl, requestAtEndpoint: () => held.promise });
        await admitAccountB();
        held.resolve(Response.json({ snapshot: organization(50, 'a-late-folder') }));
        await issued;
        expect(readFolderIds(home.id)).toEqual([]);
        storage.getState().applySessionOrganizationSnapshot(home.id, organization(0, 'b-own-folder') as never);
        expect(readFolderIds(home.id)).toEqual(['b-own-folder']);
    });

    it('drops the previous Account folder assignments landing after the change', async () => {
        const { home, credentials, admitAccountB, network } = await homeWithAccountA('assignment-list');
        const held = createDeferred<Response>();
        network.setHttpResponder(async (input) => new URL(String(input)).pathname.includes('organization') ? await held.promise : null);
        const issued = fetchAndApplySessionFolderAssignments({ credentials, serverId: home.id, serverUrl: home.serverUrl, sessionIds: ['s-a'] });
        await new Promise(resolve => setTimeout(resolve, 20));
        await admitAccountB();
        held.resolve(Response.json({ snapshot: { ...organization(50, 'unused'), folders: [], folderAssignments: [{ sessionId: 's-a', folderId: 'a-late-folder' }] } }));
        await issued;
        expect(organizationContent()).not.toContain('a-late-folder');
    });

    const batchBody = (result: unknown) => ({ results: [{ sessionId: 'a-late-session', ok: true, result }] });
    const folderBody = { folderId: 'a-late-folder', folderKey: 'a-late-folder-key', parentFolderId: null, parentFolderKey: null, sortKey: null,
        archivedAt: null, createdAt: 1, updatedAt: 1, display: { t: 'plain', v: { name: 'a-late-folder' } } };
    const tagBody = { tagId: 'a-late-tag', tagKey: 'a-late-tag-key', sortKey: null, archivedAt: null, createdAt: 1, updatedAt: 1,
        display: { t: 'plain' as const, v: { label: 'a-late-tag' } } };
    it.each([
        ['pin', SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, batchBody({ pin: { sessionId: 'a-late-session', sortKey: null, pinnedAt: 1, listPinned: true, railPinned: false } }),
            (scope: SessionOrganizationBatchTransport) => setSessionPins({ ...scope, sessionIds: ['a-late-session'], pinned: true })],
        ['tag assignment', SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, batchBody({ sessionId: 'a-late-session', tagIds: ['a-late-tag'] }),
            (scope: SessionOrganizationBatchTransport) => setSessionTagAssignments({ ...scope, sessionIds: ['a-late-session'], tagIds: ['a-late-tag'] })],
        ['folder assignment', SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, batchBody({ sessionId: 'a-late-session', folderId: 'a-late-folder' }),
            (scope: SessionOrganizationBatchTransport) => setSessionFolderAssignments({ ...scope, sessionIds: ['a-late-session'], folderId: 'a-late-folder' })],
        ['folder', '/v2/session-organization/folders', { folder: folderBody },
            (scope: SessionOrganizationBatchTransport) => upsertSessionFolder({ ...scope, request: { folderId: 'a-late-folder', folderKey: 'a-late-folder-key', parentFolderId: null, parentFolderKey: null, sortKey: null, display: { t: 'plain', v: { name: 'a-late-folder' } } } })],
        ['tag', '/v2/session-organization/tags', { tag: tagBody },
            (scope: SessionOrganizationBatchTransport) => upsertSessionTag({ ...scope, request: { tagId: tagBody.tagId, tagKey: tagBody.tagKey, sortKey: tagBody.sortKey, display: tagBody.display } })],
    ] as const)('keeps a %s reply for the previous Account out of the store once the next Account was admitted', async (name, writePath, body, run) => {
        const { home, credentials, admitAccountB, network } = await homeWithAccountA(name.replace(' ', '-'));
        const requested = createDeferred<void>();
        const held = createDeferred<Response>();
        const requestAtEndpoint = (path: string, init?: RequestInit): Promise<Response> => {
            if (path === writePath && init?.method === 'POST') {
                requested.resolve();
                return held.promise;
            }
            return network.request(new URL(path, home.serverUrl), init);
        };
        const issued = run({ credentials, serverId: home.id, serverUrl: home.serverUrl, requestAtEndpoint });
        try {
            await Promise.race([requested.promise, issued.then(() => {
                throw new Error('The previous Account write settled before reaching HTTP');
            })]);
            await admitAccountB();
        } finally {
            held.resolve(Response.json(body));
        }
        await expect(issued).rejects.toMatchObject({ code: 'action_account_scope_changed' });
        expect(organizationContent()).not.toContain('a-late');
    });
});
