import { afterEach, expect, it, vi } from 'vitest';
import { encodeV2SessionListCursorV1 } from '@happier-dev/protocol/sessions/control/contract';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { createSessionFixture, createPlainSessionByIdResponseFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { readActivitySessionRuleMatches, type ActivitySessionRuleMatchSource } from '@/activity/source/readActivitySessionRulePolicies';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionListSourceFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

installDisconnectedServerSocketBoundary();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { getStorage } = await import('@/sync/domains/state/storage');
const { executeSessionFollowAction } = await import('./sessionFollowApi');
const { readSessionFollowRuleInputs } = await import('./sessionFollowRulesApi');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
let restored: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
afterEach(async () => { await restored?.dispose(); restored = undefined; await homes.reset(); installDisconnectedServerSocketBoundary(); });

it('uses comparison rules to read source facts for an unfiltered draft', async () => {
    const accountId = 'overlap-preview-account';
    const serverUrl = 'https://overlap-preview.test';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const home = await homes.addHome({ name: 'Overlap preview', serverUrl, accountId, currentAccount: true, credentials });
    const sessions = ['first', 'sibling'].map(id => createSessionFixture({
        id, serverId: home, ownerAccountId: accountId, ...(id === 'sibling' ? { currentStorageState: 'machine_only' } : {}),
    }));
    const rows = sessions.map(session => ({ ...createPlainSessionByIdResponseFixture(session).session,
        viewer: createSessionOwnerViewerFixture(session), currentStorageState: session.currentStorageState }));
    homes.answer(home, '/v2/sessions', { body: { sessions: [], nextCursor: null, hasNext: false } });
    homes.answer(home, '/v2/sessions/query', { body: createSessionListSourceFixture({ sessions: rows, nextCursor: null,
        hasNext: false, attentionNextCursor: null, attentionHasNext: false }) });
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { following: { enabled: true }, filteredListing: { enabled: true } } } });
    homes.answer(home, '/v1/features', { body: features });
    homes.answer(home, '/v1/features/authenticated', { body: features });
    restored = await restoreServerAccountForTest({ serverUrl, accountId, credentials, request: homes.request,
        configureSocket: configureConnectedServerSocketBoundary });
    const { sync } = await import('@/sync/sync');
    await sync.awaitBootstrapForegroundAcquisition();
    await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
    const serverId = getStorage().getState().profileScope!.serverId;
    const filter = normalizeSessionListFilterV1({ show: ['sessions'], scope: 'all_accessible', homeServerIds: [serverId],
        startedBy: ['you', 'other_account', 'triggers', 'agents'] });
    homes.answer(home, '/v2/account/session-follow-rules', { body: { rules: [
        { ruleId: 'persisted', receiver: { kind: 'session', sessionId: 'persisted-receiver' }, version: 1,
            content: { t: 'plain', v: { v: 1, enabled: true, filter: { ...filter, source: 'persisted' }, policy: { preset: 'quiet' } } } },
        { ruleId: 'section', receiver: { kind: 'session', sessionId: 'section-receiver' }, version: 1,
            content: { t: 'plain', v: { v: 1, enabled: true,
                filter: { ...filter, sections: { include: [{ serverId, sectionId: 'unknown-section' }], exclude: [] } }, policy: { preset: 'quiet' } } } },
    ] } });
    const rules = await readSessionFollowRuleInputs(serverId);
    expect(rules).toMatchObject({ status: 'ready' });
    const matches = rows.map(({ id }) => ({ serverId, source: { kind: 'session', sessionId: id } }));
    const result = await executeSessionFollowAction({ actionId: 'follow.preview',
        input: { receiver: { kind: 'account' }, filter }, serverId, expectedAccountId: accountId, readInputs: { rules } });
    expect(result).toMatchObject({ kind: 'ok', value: { coverage: 'partial', matchCount: 2, matches, unavailable: [],
        overlaps: [{ ruleId: 'persisted', matches: [matches[0]] }] } });
    const storageSources = ['persisted', 'direct'] as const;
    const activitySource = { personalFollowRulesByServerId: { [serverId]: { status: 'ready', accountId,
        rules: storageSources.map(source => ({ ruleId: source, receiver: { kind: 'account' }, version: 1,
            definition: { v: 1, enabled: true, filter: { ...filter, source }, policy: { preset: 'quiet' } } })),
    } } } satisfies ActivitySessionRuleMatchSource;
    for (const [index, source] of storageSources.entries()) {
        expect(await executeSessionFollowAction({ actionId: 'follow.preview',
            input: { receiver: { kind: 'account' }, filter: { ...filter, source } },
            serverId, expectedAccountId: accountId, readInputs: { rules } }))
            .toMatchObject({ kind: 'ok', value: { matchCount: 1, matches: [matches[index]] } });
        const session = sessions[index]!;
        expect(readActivitySessionRuleMatches(activitySource, { serverId, sessionId: session.id }, session, 1_000)
            .map(match => match.rule.ruleId)).toEqual([source]);
    }
});

it.each([true, false])('previews Project matches with bounded body reads and safe older-Home paging (selector: %s)', async supported => {
    await homes.reset();
    installHomeGovernanceBoundaries(homes);
    const accountId = 'project-preview-account';
    const serverUrl = 'https://project-preview.test';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    let serverId = await homes.addHome({ name: 'Project preview', serverUrl, accountId, currentAccount: true, credentials });
    // Reuse the listing owner's 2,748-row workload, above the measured heavy
    // Account's 2,450 null-key Sessions (project-null-counts.txt).
    const rows = Array.from({ length: 2748 }, (_, index) => {
        const session = createSessionFixture({ id: `project-session-${index}`, serverId, ownerAccountId: accountId,
            projectKey: index < 3 ? 'payments' : 'other',
            metadata: { path: '/repo', host: 'test', workspaceId: 'checkout' } });
        return { ...createPlainSessionByIdResponseFixture(session).session, viewer: createSessionOwnerViewerFixture(session) };
    });
    homes.answer(serverId, '/v2/sessions', { body: { sessions: [], nextCursor: null, hasNext: false } });
    homes.answer(serverId, '/v2/account/session-follow-rules', { body: { rules: [] } });
    const base = createRootLayoutFeaturesResponse({ features: { sessions: { following: { enabled: true }, filteredListing: { enabled: true } } } });
    const features: ReturnType<typeof createRootLayoutFeaturesResponse> = { ...base, features: { ...base.features, sessions: { ...base.features.sessions,
        filteredListing: { enabled: true, ...(supported ? { projectSelectorVersion: 1 as const } : {}) } } } };
    // Bootstrap and explicit previews must observe the same Home advertisement,
    // including feature reads dispatched while the Account is restoring.
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const cursors = new Map<string, number>();
    homes.answer(serverId, '/v2/sessions/query', { select: input => {
        const query = input as { cursor?: string; limit?: number; projectKeys?: { include: string[]; exclude: string[] } };
        const candidates = query.projectKeys ? rows.filter(row => row.projectKey === null
            || ((!query.projectKeys!.include.length || query.projectKeys!.include.includes(row.projectKey!))
                && !query.projectKeys!.exclude.includes(row.projectKey!))) : rows;
        const offset = query.cursor ? cursors.get(query.cursor) ?? 0 : 0;
        const end = Math.min(offset + (query.limit ?? 200), candidates.length);
        const nextCursor = end < candidates.length ? encodeV2SessionListCursorV1(candidates[end - 1]!.id) : null;
        if (nextCursor) cursors.set(nextCursor, end);
        return { body: createSessionListSourceFixture({ sessions: candidates.slice(offset, end), nextCursor,
            hasNext: nextCursor !== null, attentionNextCursor: null, attentionHasNext: false }) };
    } });
    restored = await restoreServerAccountForTest({ serverUrl, accountId, credentials, request: homes.request,
        configureSocket: configureConnectedServerSocketBoundary });
    const { sync } = await import('@/sync/sync');
    await sync.awaitBootstrapForegroundAcquisition();
    await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
    const admittedScope = getStorage().getState().profileScope;
    if (!admittedScope || admittedScope.accountId !== accountId) throw new Error('Expected restored preview Account');
    serverId = admittedScope.serverId;
    applyProjectAccountRowsFixture(getStorage(), { workspaceRefs: [{ id: 'checkout', serverId, machineId: 'machine',
        rootPath: '/repo', projectKey: 'payments', createdAtMs: 1 }] });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    const rules = await readSessionFollowRuleInputs(serverId);
    const filter = normalizeSessionListFilterV1({ show: ['sessions'], homeServerIds: [serverId], scope: 'all_accessible',
        startedBy: ['you', 'other_account', 'triggers', 'agents'],
        projects: { include: [{ serverId, projectKey: 'payments' }], exclude: [] } });
    const read = () => executeSessionFollowAction({ actionId: 'follow.preview', input: { receiver: { kind: 'account' }, filter }, serverId, expectedAccountId: accountId, readInputs: { rules } });
    const before = homes.requests.length;
    const result = await read();
    expect(result).toMatchObject({ kind: 'ok', value: { coverage: 'complete', matchCount: 3 } });
    const requests = homes.requests.slice(before);
    const queries = requests.filter(request => request.path === '/v2/sessions/query');
    // The checkout's own id is part of its Project's scope (owner 11-08).
    if (supported) expect(queries[0]!.input).toMatchObject({ projectKeys: { include: ['payments', 'checkout'], exclude: [] } });
    const bodyReads = requests.filter(request => request.method === 'GET'
        && request.path.startsWith('/v2/sessions/project-session-'));
    const snapshotBatches = requests.filter(request => request.path === '/v2/sessions/read-batch')
        .map(request => SessionReadBatchRequestV1Schema.parse(request.input))
        .filter(request => request.includeSnapshot);
    // Published Project and owner facts are sufficient for this initial preview.
    expect(bodyReads).toEqual([]);
    expect(snapshotBatches).toEqual([]);
    expect(queries).toHaveLength(supported ? 1 : Math.ceil(rows.length / 200));
    if (!supported) expect(queries.every(request => !Object.hasOwn(request.input as object, 'projectKeys'))).toBe(true);

    // Unpublished candidates still use the SAME canonical Workspace resolver.
    const unpublished = { ...rows[3]!, id: 'project-session-unpublished', projectKey: null };
    rows.push(unpublished);
    publishHomeAccountChange(serverId, [unpublished.id], { changeKinds: ['session'], sessionListQueryAffects: 'structural' });
    expect(await read()).toMatchObject({ kind: 'ok', value: { coverage: 'complete', matchCount: 4 } });

    // A real accepted identity change must reach the preview, including a newly matching source.
    rows[4] = { ...rows[4]!, projectKey: 'payments', metadataVersion: rows[4]!.metadataVersion + 1,
        updatedAt: rows[4]!.updatedAt + 1 };
    publishHomeAccountChange(serverId, [rows[4]!.id], { changeKinds: ['session'], sessionListQueryAffects: 'structural' });
    expect(await read()).toMatchObject({ kind: 'ok', value: { coverage: 'complete', matchCount: 5 } });
});

it('keeps exact Home Section inclusion proof and distinguishes excluded and unknown assignments', async () => {
    const accountId = 'section-preview-account';
    const serverUrl = 'https://section-preview.test';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const home = await homes.addHome({ name: 'Section preview', serverUrl, accountId, currentAccount: true, credentials });
    const rows = ['included', 'excluded', 'unknown'].map(id => {
        const session = createSessionFixture({ id, serverId: home, ownerAccountId: accountId });
        return { ...createPlainSessionByIdResponseFixture(session).session, viewer: createSessionOwnerViewerFixture(session) };
    });
    homes.answer(home, '/v2/sessions', { body: { sessions: [], nextCursor: null, hasNext: false } });
    homes.answer(home, '/v2/sessions/query', { body: createSessionListSourceFixture({ sessions: rows, nextCursor: null,
        hasNext: false, attentionNextCursor: null, attentionHasNext: false }) });
    homes.answer(home, '/v2/account/session-follow-rules', { body: { rules: [] } });
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { following: { enabled: true }, filteredListing: { enabled: true } } } });
    homes.answer(home, '/v1/features', { body: features });
    homes.answer(home, '/v1/features/authenticated', { body: features });
    restored = await restoreServerAccountForTest({ serverUrl, accountId, credentials, request: homes.request,
        configureSocket: configureConnectedServerSocketBoundary });
    const { sync } = await import('@/sync/sync');
    await sync.awaitBootstrapForegroundAcquisition();
    await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
    const serverId = getStorage().getState().profileScope!.serverId;
    getStorage().getState().applySessionFolderAssignments(serverId, [
        { sessionId: 'included', folderId: 'work' }, { sessionId: 'excluded', folderId: 'private' },
    ]);
    const rules = await readSessionFollowRuleInputs(serverId);
    const include = [{ serverId, sectionId: 'work' }, { serverId, sectionId: 'private' }];
    const read = (exclude: typeof include) => executeSessionFollowAction({ actionId: 'follow.preview',
        input: { receiver: { kind: 'account' }, filter: normalizeSessionListFilterV1({ show: ['sessions'], scope: 'all_accessible',
            homeServerIds: [serverId], startedBy: ['you', 'other_account', 'triggers', 'agents'], sections: { include, exclude } }) },
        serverId, expectedAccountId: accountId, readInputs: { rules } });
    const source = (sessionId: string) => ({ serverId, source: { kind: 'session', sessionId } });
    expect(await read([])).toMatchObject({ kind: 'ok', value: { coverage: 'complete',
        matchCount: 3, matches: rows.map(row => source(row.id)), unavailable: [] } });
    const query = homes.requests.find(request => request.path === '/v2/sessions/query' && Array.isArray(
        (request.input as { folderIds?: unknown }).folderIds));
    expect(query?.input).toMatchObject({ folderIds: ['work', 'private'] });
    expect(await read([include[1]!])).toMatchObject({ kind: 'ok', value: { coverage: 'partial',
        matchCount: 1, matches: [source('included')], unavailable: [source('unknown')] } });
});
