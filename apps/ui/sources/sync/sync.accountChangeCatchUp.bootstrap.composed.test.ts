// Load the Account fixture before modules that depend on its platform boundaries.
import { ACCOUNT_ID, ACCOUNT_TOKEN, type SyncAccountChangeWakeSchedulingHarness, accountChangeWake, changesResponse, domainHttp, jsonResponse, restoreTestAccount, syncRuntime } from './accountChangeCatchUpTestFixture';
import { describe, expect, it, vi } from 'vitest';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { ApiChangeEntry } from '@/sync/api/types/apiTypes';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { createCompactSessionListRowFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';

describe('sync AccountChange catch-up projection · foreground bootstrap', () => {
    it('shows a last sync time after adopting the verified first cursor on a quiet Home', async () => {
        await restoreTestAccount({ connectedSocket: true });
        const { storage } = await import('./domains/state/storage');
        expect((syncRuntime as unknown as SyncAccountChangeWakeSchedulingHarness).changesCursor).toBe('0');
        expect(changesResponse).not.toHaveBeenCalled();
        expect(storage.getState().lastSyncAt).toEqual(expect.any(Number));
    });

    it('FLOWBUDGET foregrounds an acquired 1000-Session list and applies one changed Session', async () => {
        const rows = Array.from({ length: 1_000 }, (_, index) =>
            createPlainSessionCurrentProjectionRecordFixture({ id: `flowbudget-session-${index}` }));
        const http: string[] = [];
        const batchIds: string[][] = [];
        await restoreTestAccount({ connectedSocket: true, physicalRequest: (url, init) => {
            const path = new URL(url).pathname;
            http.push(`${init?.method ?? 'GET'} ${path}`);
            if (path === '/v2/sessions/read-batch') {
                batchIds.push(SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body))).sessionIds);
            }
            return undefined;
        }, runtimeRequest: path => {
            if (path === '/v2/sessions') return jsonResponse({ sessions: rows.map(createCompactSessionListRowFixture),
                nextCursor: null, hasNext: false });
            const row = rows.find(row => path === `/v2/sessions/${row.id}`);
            return row ? jsonResponse({ session: row }) : undefined;
        } });
        if (!syncRuntime) throw new Error('Expected restored Sync');
        await syncRuntime.refreshSessions({ awaitSessionListHydration: true });
        const { storage } = await import('./domains/state/storage');
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const scope = getActiveServerAccountScope();
        if (!scope) throw new Error('Expected restored Account scope');
        expect(Object.keys(storage.getState().sessionListRowsByServerId[scope.serverId] ?? {})).toHaveLength(1_000);
        const counts = () => Object.fromEntries([...new Set(http)].map(route => [route, http.filter(value => value === route).length]));
        const runtime = syncRuntime as unknown as SyncAccountChangeWakeSchedulingHarness;
        http.length = 0;
        batchIds.length = 0;
        await runtime.resumeSync('app-foreground');
        console.info('FLOWBUDGET_FOREGROUND_UNCHANGED', JSON.stringify(counts()));
        // Measured 2 HTTP calls (informational). An unchanged foreground consumes
        // one empty changes page and does not re-read any of the 1,000 resources.
        expect(http.filter(route => route === 'GET /v2/changes')).toHaveLength(1);
        expect(batchIds).toEqual([]);
        expect(http.filter(route => route === 'GET /v2/sessions')).toEqual([]);
        // Nothing changed while away: the metadata-upgrade census has no new authority signal to answer.
        expect(http.filter(route => route === 'GET /v2/sessions/metadata-upgrades')).toEqual([]);
        rows[0] = { ...rows[0]!, metadataVersion: rows[0]!.metadataVersion + 1 };
        changesResponse.mockResolvedValueOnce({ changes: [{ kind: 'session', entityId: rows[0]!.id,
            cursor: 1, changedAt: 1 }], nextCursor: 1 });
        http.length = 0;
        batchIds.length = 0;
        await runtime.resumeSync('app-foreground');
        expect(storage.getState().sessionListRowsByServerId[scope.serverId]?.[rows[0]!.id]?.metadataVersion)
            .toBe(rows[0]!.metadataVersion);
        console.info('FLOWBUDGET_FOREGROUND_CHANGED', JSON.stringify(counts()));
        // Measured 4 HTTP calls. Work follows the one changed Session, not the
        // acquired inventory or the number of consumers/layers.
        expect(batchIds).toEqual([[rows[0]!.id]]);
        expect(http.filter(route => route === 'GET /v2/changes')).toHaveLength(1);
        expect(http.filter(route => route === 'GET /v2/sessions')).toEqual([]);
    });

    it('delivers a KV key written while away to its prefix subscriber once, through the foreground catch-up', async () => {
        await restoreTestAccount({});
        if (!syncRuntime) throw new Error('Expected restored Sync');
        const runtime = syncRuntime as unknown as SyncAccountChangeWakeSchedulingHarness;
        const { subscribeKvPrefixChanges, dispatchKvBatchUpdate } = await import('./engine/socket/kvUpdateDispatcher');
        const heard: { key: string | null; version: number | null }[] = [];
        const dispose = subscribeKvPrefixChanges('workspace:', changes => heard.push(...changes),
            { credentials: { token: ACCOUNT_TOKEN }, shouldContinue: () => true });
        try {
            // Another device moved the shared tabs while this client was away: no socket push reached it.
            changesResponse.mockResolvedValueOnce({ changes: [{ kind: 'kv', entityId: 'self', cursor: 7, changedAt: 7,
                hint: { keys: ['workspace:tabs:v1'] } }], nextCursor: 7 });
            await runtime.resumeSync('app-foreground');
            expect(heard).toEqual([{ key: 'workspace:tabs:v1', version: null }]);

            // Online, the socket push and the catch-up page carry the same write: it is heard once.
            heard.length = 0;
            await dispatchKvBatchUpdate({ kvUpdate: { changes: [{ key: 'workspace:tabs:v1', value: null, version: 3 }] },
                credentials: { token: ACCOUNT_TOKEN }, cursor: 9, shouldContinue: () => true, });
            changesResponse.mockResolvedValueOnce({ changes: [{ kind: 'kv', entityId: 'self', cursor: 9, changedAt: 9,
                hint: { keys: ['workspace:tabs:v1'] } }], nextCursor: 9 });
            await runtime.resumeSync('changes-catch-up');
            expect(heard.map(change => change.key)).toEqual(['workspace:tabs:v1']);
        } finally { dispose(); }
    });

    it('keeps a Discussion-only change local through the real socket and change feed', async () => {
        const { createEmptyAccountMigrationCensusHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
        const { DISCUSSION_READ_STATE_CHANGE_HINT_V1 } = await import('@happier-dev/protocol/discussions');
        const { TeamsPageV1Schema } = await import('@happier-dev/protocol/teams');
        const requests: string[] = [];
        domainHttp.mockImplementation(async ({ url, init }) =>
            createEmptyAccountMigrationCensusHttpResponse(new URL(url).pathname, init)
                ?? createEmptyAccountBootstrapHttpResponse(new URL(url).pathname, init)
                ?? Response.json({}, { status: 404 }));
        await restoreTestAccount({ onRequest: path => { requests.push(path); }, runtimeRequest: path => {
            if (path === '/v2/account/settings') return jsonResponse({ content: { t: 'plain', v: {} }, version: 0 });
            if (path === '/v1/teams/list') return jsonResponse(TeamsPageV1Schema.parse({ teams: [], nextCursor: null }));
            return undefined;
        } });
        const { sync } = await import('./syncEngine');
        const runtime = sync as unknown as SyncAccountChangeWakeSchedulingHarness;
        await runtime.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() });
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const scope = getActiveServerAccountScope()!;
        const { observeProfileCatalog, refreshProfileCatalog } = await import('./engine/settings/profileCatalogEngine');
        const { getProfileCatalogSnapshot } = await import('./store/settings/profileCatalogSnapshot');
        const { observeTeamsDirectory } = await import('./engine/teams/teamsDirectoryEngine');
        const releaseProfile = observeProfileCatalog(scope);
        const releaseTeams = observeTeamsDirectory(scope, {});
        try {
            await refreshProfileCatalog(scope);
            await waitForHomeGovernance(() => expect(getProfileCatalogSnapshot(scope)?.catalog.status).toBe('ready'));
            await vi.dynamicImportSettled();
            const retained = getProfileCatalogSnapshot(scope);
            requests.length = 0;
            const changes: ApiChangeEntry[] = [{ cursor: 1, kind: 'discussion', entityId: 'discussion-one', changedAt: 1,
                hint: DISCUSSION_READ_STATE_CHANGE_HINT_V1 }];
            changesResponse.mockResolvedValue({ changes, nextCursor: 1 });
            await runtime.handleUpdate({ ...accountChangeWake('h30-discussion'), body: {
                t: 'account-change', changeKinds: [changes[0]!.kind], entityIds: [changes[0]!.entityId],
            } });
            await waitForHomeGovernance(() => {
                expect(runtime.changesCursor).toBe('1');
                expect(runtime.resumeInFlight).toBeNull();
            });
            await vi.dynamicImportSettled();
            // Private Discussion progress changes neither Account source nor
            // authority. The feed cursor must still be consumed normally.
            expect.soft(requests.filter(path => path === '/v1/account/profile')).toHaveLength(0);
            expect.soft(requests.filter(path => path.startsWith('/v1/teams/'))).toHaveLength(0);
            expect(requests.filter(path => path.startsWith('/v1/account/') || path === '/v2/account/settings')).toEqual([]);
            expect(getProfileCatalogSnapshot(scope)).toBe(retained);
        } finally { releaseProfile(); releaseTeams(); }
    });
});
