import 'fake-indexeddb/auto';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { expect, it, vi } from 'vitest';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ApprovalProfileContentV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ARTIFACT_APPROVAL_PROFILE_RULES_UNCHANGED_QUERY_V1 } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import { ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, AccountApiTokensUpdateHttpInputV1Schema,
    accountApiTokenLabelBindingV1, type AccountApiTokenSummaryV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1, materializeApiTokenApprovalProfileGrantV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';

import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

import { executeUiApprovalProfileChange } from './approvalProfileCatalog';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const { initializeRealAppRuntimeForTests } = await import('@/dev/testkit/harness/realAppRuntimeHarness');
await initializeRealAppRuntimeForTests();

const connections = () => import('./approvalProfileConnections');

const tokenIds = { first: '00000000-0000-4000-8000-000000000001', second: '00000000-0000-4000-8000-000000000002',
    third: '00000000-0000-4000-8000-000000000003', unrelated: '00000000-0000-4000-8000-000000000004' };
const opened: ApprovalProfileContentV1 = { name: 'Assistant', unlistedDefault: 'off', actions: { [SESSION_MESSAGE_SEND_ACTION_ID_V1]: { enabled: true } } };
const narrowed: ApprovalProfileContentV1 = { ...opened, actions: {} };
const offline = () => { throw new TypeError('Failed to fetch'); };

/**
 * The Home's key rows behind its HTTP routes, following the Home's own rules: an accepted rules write or delete stops
 * the keys bound to that profile, and a key takes only the current revision of a profile nobody else can edit.
 * authRoutes.approvalProfileBinding.integration.spec.ts proves those rules on the real Home.
 */
async function createHome() {
    const rows = new Map<string, AccountApiTokenSummaryV1>();
    /** Runs when a key update reaches the Home. Throwing loses the connection before the Home sees it. */
    const tokenLists: (string | undefined)[] = [];
    const listedCounts: number[] = [];
    const listBoundary: { beforeReply?: () => Promise<void>; reportPausedKeys?: true } = {};
    const beforeUpdate = new Map<string, () => void | Promise<void>>();
    const readRefusal = ({ approvalProfile }: ApiTokenGrantV1) => {
        if (!approvalProfile || !('profileRevision' in approvalProfile)) return null;
        const profile = fixture.boundary.read(approvalProfile.profileId);
        if (!profile) return 'approval_profile_unavailable';
        if (fixture.boundary.readGrants(profile.id).some(grant => grant.accessLevel === 'edit')) return 'approval_profile_not_owner_exclusive';
        const { headerVersion, bodyVersion } = approvalProfile.profileRevision;
        return profile.headerVersion === headerVersion && profile.bodyVersion === bodyVersion ? null : 'approval_profile_changed';
    };
    const stopKeys = (profileId: string, state: Pick<ApiTokenGrantV1, 'approvalProfileUpdating' | 'approvalProfileUnavailable'>) => {
        for (const row of rows.values()) if (row.grant.approvalProfile?.profileId === profileId) {
            const { approvalProfileUpdating: _updating, approvalProfileUnavailable: _unavailable, ...grant } = row.grant;
            rows.set(row.tokenId, { ...row, grant: { ...grant, ...state } });
        }
    };
    const fixture: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> = await createPlainArtifactHomeFixture(
        `https://profile-connections-${Math.random().toString(36).slice(2)}.test`, {
            currentAccount: true,
            handleRequest: async (path, init) => {
                const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
                if (path === ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1) {
                    tokenLists.push(body.tokenId);
                    await listBoundary.beforeReply?.();
                    const tokens = [...rows.values()].filter(row => {
                        if (body.updatingApprovalProfileId !== undefined) {
                            return row.grant.approvalProfile?.profileId === body.updatingApprovalProfileId && row.grant.approvalProfileUpdating;
                        }
                        if (body.tokenIds !== undefined) return body.tokenIds.includes(row.tokenId);
                        return body.tokenId === undefined || row.tokenId === body.tokenId;
                    });
                    listedCounts.push(tokens.length);
                    return Response.json({ tokens });
                }
                if (path === ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1) {
                    const update = AccountApiTokensUpdateHttpInputV1Schema.parse(body);
                    await beforeUpdate.get(update.tokenId)?.();
                    const error = readRefusal(update.grant!);
                    if (error) return Response.json({ error }, { status: 403 });
                    const row = { ...rows.get(update.tokenId)!, grant: update.grant! };
                    rows.set(row.tokenId, row);
                    return Response.json({ apiToken: row });
                }
                const url = new URL(path, 'https://home.test');
                const profileId = /^\/v1\/artifacts\/([^/]+)(?:\/revision\/\d+\/\d+)?$/u.exec(url.pathname)?.[1];
                const writes = init?.method === 'DELETE' || init?.method === 'POST' && profileId !== 'read';
                if (!profileId || !writes) return null;
                const answer = await fixture.boundary.handle(path, init);
                if (!answer) return null;
                const accepted = answer.ok && (await answer.clone().json()).success === true;
                if (accepted && init?.method === 'DELETE') stopKeys(profileId, { approvalProfileUnavailable: 'deleted' });
                else if (accepted && (listBoundary.reportPausedKeys || url.searchParams.get(ARTIFACT_APPROVAL_PROFILE_RULES_UNCHANGED_QUERY_V1) !== 'true')) {
                    stopKeys(profileId, { approvalProfileUpdating: true });
                    if (listBoundary.reportPausedKeys) {
                        const reply = await answer.json();
                        return Response.json({ ...reply, approvalProfileConnectionsNeedUpdate:
                            [...rows.values()].some(row => row.grant.approvalProfile?.profileId === profileId && row.grant.approvalProfileUpdating) });
                    }
                }
                return answer;
            },
        });
    const account = await captureLazyActionAccountContext(fixture.home.id);
    const scope = account.accountLifetime.scope;
    const issue = (tokenId: string, grant: ApiTokenGrantV1) => {
        const label = sealPrivateLabelV1({ mode: 'plain', binding: accountApiTokenLabelBindingV1(tokenId), value: 'Assistant' });
        rows.set(tokenId, { tokenId, label: projectPrivateLabelForRecipientV1({ stored: label, recipientAccountId: scope.accountId }),
            displayPrefix: `hap_v1_${tokenId.slice(0, 8)}`, createdAt: '2026-12-15T00:00:00.000Z', lastUsedAt: null, expiresAt: null,
            hasEncryptionAccess: false, hasUnattendedTeamAccess: false, grant, parentTokenId: null, activeChildCount: 0, embedConfig: null });
    };
    const change = async (input: Parameters<typeof executeUiApprovalProfileChange>[1]) => {
        const result = await executeUiApprovalProfileChange(account, input);
        if (!result.ok) throw new Error(JSON.stringify(result));
        return result.profile!;
    };
    /** Key requests in order, from a point in the journey on. */
    const keyRequests = (from = 0) => fixture.requests.slice(from).map(request => request.path).filter(path => path.startsWith('/v1/auth/api-tokens'));
    return { rows, beforeUpdate, tokenLists, listedCounts, listBoundary, scope, issue, change, keyRequests, boundary: fixture.boundary, requests: fixture.requests,
        async state(tokenId: string, profileId: string) {
            const { readApiTokenProfileState, readApprovalProfileApplyProgress } = await connections();
            return readApiTokenProfileState(rows.get(tokenId)!, readApprovalProfileApplyProgress(scope, profileId));
        },
        async dispose() { account.dispose(); await fixture.dispose(); } };
}

/** Holds a key's update at the Home until told how it ends. */
function hold(home: Awaited<ReturnType<typeof createHome>>, tokenId: string) {
    let end!: (outcome: 'continue' | 'lose') => void;
    let signalReached!: () => void;
    const reached = new Promise<void>(resolve => { signalReached = resolve; });
    const ended = new Promise<'continue' | 'lose'>(resolve => { end = resolve; });
    home.beforeUpdate.set(tokenId, async () => {
        home.beforeUpdate.delete(tokenId);
        signalReached();
        if (await ended === 'lose') offline();
    });
    return { reached, end };
}

it('reapplies stopped keys when Home reports a rules change despite the rename hint', async () => {
    const home = await createHome();
    try {
        const profile = await home.change({ kind: 'create', profile: opened });
        home.issue(tokenIds.first, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile));
        home.listBoundary.reportPausedKeys = true;
        const start = home.requests.length;
        await home.change({ kind: 'update', id: profile.id, expectedRevision: profile.revision, profile: { ...opened, name: 'Renamed' } });
        expect(home.requests.slice(start).some(request => request.path.includes(ARTIFACT_APPROVAL_PROFILE_RULES_UNCHANGED_QUERY_V1 + '=true'))).toBe(true);
        expect(home.keyRequests(start)).toEqual([ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1]);
        expect(await home.state(tokenIds.first, profile.id)).toEqual({ status: 'applied', profileId: profile.id });
    } finally { await home.dispose(); }
});

it('updates every paused key on its own, reports the one left behind, and retries only that one', async () => {
    const home = await createHome();
    try {
        const profile = await home.change({ kind: 'create', profile: opened });
        const bound = materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile);
        home.issue(tokenIds.first, bound);
        home.issue(tokenIds.second, { ...bound, targets: { sessions: [], machines: ['machine-1'] } });
        home.issue(tokenIds.third, bound);
        home.issue(tokenIds.unrelated, API_TOKEN_FULL_GRANT_V1);

        const beforeRename = home.requests.length;
        const renamed = await home.change({ kind: 'update', id: profile.id, expectedRevision: profile.revision, profile: { ...opened, name: 'Renamed' } });
        expect(home.keyRequests(beforeRename)).toEqual([]);
        expect(home.rows.get(tokenIds.first)!.grant).toEqual(bound);

        const beforeSave = home.requests.length;
        home.beforeUpdate.set(tokenIds.second, offline);
        const saved = await home.change({ kind: 'update', id: profile.id, expectedRevision: renamed.revision, profile: { ...narrowed, name: 'Renamed' } });
        const { applyApprovalProfileToApiToken, listApprovalProfileConnections, readApprovalProfileApplyProgress } = await connections();
        expect(listApprovalProfileConnections([...home.rows.values()], profile.id).map(row => row.tokenId))
            .toEqual([tokenIds.first, tokenIds.second, tokenIds.third]);
        expect(readApprovalProfileApplyProgress(home.scope, profile.id)).toMatchObject({ profileId: profile.id, running: false, connectionsUnread: false,
            connections: { [tokenIds.first]: 'updated', [tokenIds.second]: 'offline', [tokenIds.third]: 'updated' } });
        expect(await home.state(tokenIds.first, profile.id)).toEqual({ status: 'applied', profileId: profile.id });
        expect(await home.state(tokenIds.second, profile.id)).toEqual({ status: 'out_of_date', profileId: profile.id });
        expect(await home.state(tokenIds.unrelated, profile.id)).toEqual({ status: 'none' });
        // One list, then one update for each paused key. The unrelated key costs nothing.
        expect(home.keyRequests(beforeSave)).toEqual([ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, ...Array(3).fill(ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1)]);
        expect(home.listedCounts).toEqual([3]);

        home.beforeUpdate.clear();
        const beforeRetry = home.requests.length;
        expect(await applyApprovalProfileToApiToken({ scope: home.scope, tokenId: tokenIds.second, profileId: profile.id })).toMatchObject({ ok: true });
        expect(home.keyRequests(beforeRetry)).toEqual([ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1]);
        expect(home.rows.get(tokenIds.second)!.grant).toEqual({ ...materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, saved),
            targets: { sessions: [], machines: ['machine-1'] } });
        expect(readApprovalProfileApplyProgress(home.scope, profile.id)?.connections)
            .toEqual({ [tokenIds.first]: 'updated', [tokenIds.second]: 'updated', [tokenIds.third]: 'updated' });
    } finally { await home.dispose(); }
});

it('retries every key left behind with one key list, one profile read and one update each', async () => {
    const home = await createHome();
    try {
        const profile = await home.change({ kind: 'create', profile: opened });
        const bound = materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile);
        for (const tokenId of [tokenIds.first, tokenIds.second, tokenIds.third]) {
            home.issue(tokenId, bound);
            home.beforeUpdate.set(tokenId, offline);
        }
        home.issue(tokenIds.unrelated, API_TOKEN_FULL_GRANT_V1);
        const saved = await home.change({ kind: 'update', id: profile.id, expectedRevision: profile.revision, profile: narrowed });
        home.beforeUpdate.clear();
        // The third key is revoked meanwhile; the person retries what the page still shows.
        home.rows.delete(tokenIds.third);

        const { applyApprovalProfileToApiTokens, readApprovalProfileApplyProgress } = await connections();
        const before = home.requests.length;
        expect(await applyApprovalProfileToApiTokens({ scope: home.scope, profileId: profile.id,
            tokenIds: [tokenIds.first, tokenIds.second, tokenIds.third], retry: true })).toMatchObject({
            [tokenIds.first]: { ok: true }, [tokenIds.second]: { ok: true }, [tokenIds.third]: { ok: false, reason: 'connection_gone' } });
        expect(home.keyRequests(before)).toEqual([ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1]);
        expect(home.listedCounts).toEqual([3, 2]);
        expect(home.requests.slice(before).filter(request => request.path.startsWith('/v1/artifacts/read'))).toHaveLength(1);
        for (const tokenId of [tokenIds.first, tokenIds.second]) {
            expect(home.rows.get(tokenId)!.grant).toEqual(materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, saved));
        }
        expect(home.rows.get(tokenIds.unrelated)!.grant).toEqual(API_TOKEN_FULL_GRANT_V1);
        expect(readApprovalProfileApplyProgress(home.scope, profile.id)).toMatchObject({ running: false,
            connections: { [tokenIds.first]: 'updated', [tokenIds.second]: 'updated', [tokenIds.third]: 'connection_gone' } });
    } finally { await home.dispose(); }
});

it('leaves a key that now uses another profile alone on Retry, and still lets the person choose for it', async () => {
    const home = await createHome();
    try {
        const first = await home.change({ kind: 'create', profile: opened });
        const second = await home.change({ kind: 'create', profile: { ...opened, name: 'Another profile' } });
        // The page listed the key under the first profile; another device has since moved it to the second.
        const moved = materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, second);
        home.issue(tokenIds.first, moved);

        const { applyApprovalProfileToApiTokens, applyApprovalProfileToApiToken } = await connections();
        const before = home.requests.length;
        expect(await applyApprovalProfileToApiTokens({ scope: home.scope, profileId: first.id, tokenIds: [tokenIds.first], retry: true }))
            .toEqual({ [tokenIds.first]: { ok: false, reason: 'profile_changed' } });
        expect(home.keyRequests(before)).toEqual([ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1]);
        expect(home.rows.get(tokenIds.first)!.grant).toEqual(moved);

        expect(await applyApprovalProfileToApiToken({ scope: home.scope, tokenId: tokenIds.first, profileId: first.id })).toMatchObject({ ok: true });
        expect(home.rows.get(tokenIds.first)!.grant.approvalProfile).toMatchObject({ profileId: first.id });
    } finally { await home.dispose(); }
});

it('reports profile changed for a key whose update arrives after another save of the profile', async () => {
    const home = await createHome();
    try {
        const profile = await home.change({ kind: 'create', profile: opened });
        const bound = materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile);
        home.issue(tokenIds.first, bound);
        home.issue(tokenIds.second, bound);
        home.beforeUpdate.set(tokenIds.first, offline);
        home.beforeUpdate.set(tokenIds.second, offline);
        const saved = await home.change({ kind: 'update', id: profile.id, expectedRevision: profile.revision, profile: narrowed });
        home.beforeUpdate.clear();
        // Another device saves the profile after this Retry read it and updated the first key.
        home.beforeUpdate.set(tokenIds.second, async () => {
            home.beforeUpdate.delete(tokenIds.second);
            await vi.waitFor(() => {
                expect(home.rows.get(tokenIds.first)?.grant.approvalProfileUpdating).toBeUndefined();
            });
            const stored = home.boundary.read(profile.id)!;
            home.boundary.replaceStoredRow({ ...stored, bodyVersion: stored.bodyVersion! + 1 });
        });

        const { applyApprovalProfileToApiTokens } = await connections();
        expect(await applyApprovalProfileToApiTokens({ scope: home.scope, profileId: profile.id,
            tokenIds: [tokenIds.first, tokenIds.second], retry: true })).toMatchObject({
            [tokenIds.first]: { ok: true }, [tokenIds.second]: { ok: false, reason: 'profile_changed' } });
        expect(home.rows.get(tokenIds.first)!.grant).toEqual(materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, saved));
        expect(await home.state(tokenIds.second, profile.id)).toMatchObject({ status: 'out_of_date' });
    } finally { await home.dispose(); }
});

it('keeps each overlapping Retry on its own key, so one that fails can be retried again', async () => {
    const home = await createHome();
    try {
        const profile = await home.change({ kind: 'create', profile: opened });
        const bound = materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile);
        home.issue(tokenIds.first, bound);
        home.issue(tokenIds.second, bound);
        home.beforeUpdate.set(tokenIds.first, offline);
        home.beforeUpdate.set(tokenIds.second, offline);
        await home.change({ kind: 'update', id: profile.id, expectedRevision: profile.revision, profile: narrowed });

        const { applyApprovalProfileToApiToken, readApprovalProfileApplyProgress } = await connections();
        const progress = () => readApprovalProfileApplyProgress(home.scope, profile.id);
        const retry = (tokenId: string) => applyApprovalProfileToApiToken({ scope: home.scope, tokenId, profileId: profile.id });
        const [first, second] = [hold(home, tokenIds.first), hold(home, tokenIds.second)];
        const firstRetry = retry(tokenIds.first);
        await first.reached;
        const secondRetry = retry(tokenIds.second);
        await second.reached;
        expect(await home.state(tokenIds.first, profile.id)).toMatchObject({ status: 'updating' });

        first.end('lose');
        expect(await firstRetry).toEqual({ ok: false, reason: 'offline', outcomeUnknown: true });
        expect(await home.state(tokenIds.first, profile.id)).toMatchObject({ status: 'out_of_date' });
        expect(await home.state(tokenIds.second, profile.id)).toMatchObject({ status: 'updating' });
        expect(progress()).toMatchObject({ running: true, connections: { [tokenIds.first]: 'offline', [tokenIds.second]: 'updating' } });

        second.end('continue');
        expect(await secondRetry).toMatchObject({ ok: true });
        expect(progress()).toMatchObject({ running: false, connections: { [tokenIds.first]: 'offline', [tokenIds.second]: 'updated' } });
    } finally { await home.dispose(); }
});

it('keeps reporting a save whose keys are still updating when the person retries another key', async () => {
    const home = await createHome();
    try {
        const profile = await home.change({ kind: 'create', profile: opened });
        const bound = materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile);
        home.issue(tokenIds.first, bound);
        home.issue(tokenIds.second, bound);
        home.beforeUpdate.set(tokenIds.first, offline);
        const second = hold(home, tokenIds.second);
        const saving = home.change({ kind: 'update', id: profile.id, expectedRevision: profile.revision, profile: narrowed });
        await second.reached;

        const { applyApprovalProfileToApiToken, readApprovalProfileApplyProgress } = await connections();
        await vi.waitFor(async () => {
            expect(await home.state(tokenIds.first, profile.id)).toMatchObject({ status: 'out_of_date' });
        });
        home.beforeUpdate.delete(tokenIds.first);
        expect(await applyApprovalProfileToApiToken({ scope: home.scope, tokenId: tokenIds.first, profileId: profile.id })).toMatchObject({ ok: true });
        expect(readApprovalProfileApplyProgress(home.scope, profile.id)).toMatchObject({ running: true,
            connections: { [tokenIds.first]: 'updated', [tokenIds.second]: 'updating' } });

        second.end('lose');
        await saving;
        expect(await home.state(tokenIds.second, profile.id)).toMatchObject({ status: 'out_of_date' });
        expect(readApprovalProfileApplyProgress(home.scope, profile.id)).toMatchObject({ running: false,
            connections: { [tokenIds.first]: 'updated', [tokenIds.second]: 'offline' } });
    } finally { await home.dispose(); }
});

it('says why a key could not take a profile, and lets the person choose another one', async () => {
    const home = await createHome();
    const { applyApprovalProfileToApiToken } = await connections();
    try {
        const apply = (tokenId: string, profileId: string) => applyApprovalProfileToApiToken({ scope: home.scope, tokenId, profileId });
        const removed = await home.change({ kind: 'create', profile: opened });
        home.issue(tokenIds.first, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, removed));
        expect(await apply(tokenIds.second, removed.id)).toEqual({ ok: false, reason: 'connection_gone' });
        await home.change({ kind: 'delete', id: removed.id, expectedRevision: removed.revision });
        expect(await home.state(tokenIds.first, removed.id)).toEqual({ status: 'unavailable', profileId: removed.id, reason: 'deleted' });
        expect(await apply(tokenIds.first, removed.id)).toEqual({ ok: false, reason: 'profile_unavailable' });

        // Another device saves the profile after this one read it, and before its key update arrives.
        const raced = await home.change({ kind: 'create', profile: { ...opened, name: 'Raced' } });
        // A real save: the Home seals each saved revision's private metadata to it, so a bare version bump is unreadable.
        home.beforeUpdate.set(tokenIds.first, async () => {
            home.beforeUpdate.delete(tokenIds.first);
            await home.change({ kind: 'update', id: raced.id, expectedRevision: raced.revision, profile: { ...opened, name: 'Raced again' } });
        });
        expect(await apply(tokenIds.first, raced.id)).toEqual({ ok: false, reason: 'profile_changed' });
        expect(await apply(tokenIds.first, raced.id)).toMatchObject({ ok: true });

        const shared = await home.change({ kind: 'create', profile: { ...opened, name: 'Shared' } });
        home.boundary.seedAccountGrant(shared.id, 'another-account', 'edit');
        expect(await apply(tokenIds.first, shared.id)).toEqual({ ok: false, reason: 'not_owner_exclusive' });

        expect(await apply(tokenIds.first, READ_ONLY_APPROVAL_PROFILE_ID)).toMatchObject({ ok: true });
        expect(home.rows.get(tokenIds.first)!.grant).toEqual({ ...API_TOKEN_FULL_GRANT_V1, approvalProfile: { profileId: READ_ONLY_APPROVAL_PROFILE_ID } });
        expect(await home.state(tokenIds.first, READ_ONLY_APPROVAL_PROFILE_ID)).toEqual({ status: 'applied', profileId: READ_ONLY_APPROVAL_PROFILE_ID });
    } finally { await home.dispose(); }
});

it('reads one key and starts reading the saved rules while the key lookup is pending on Retry', async () => {
    const home = await createHome();
    const listStarted = createDeferred<void>();
    const listReply = createDeferred<void>();
    let retry: Promise<unknown> | undefined;
    try {
        const profile = await home.change({ kind: 'create', profile: opened });
        const bound = materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile);
        home.issue(tokenIds.first, bound);
        home.issue(tokenIds.unrelated, API_TOKEN_FULL_GRANT_V1);
        home.listBoundary.beforeReply = () => {
            listStarted.resolve();
            return listReply.promise;
        };
        const before = home.requests.length;
        const { applyApprovalProfileToApiToken } = await connections();
        retry = applyApprovalProfileToApiToken({
            scope: home.scope, tokenId: tokenIds.first, profileId: profile.id, retry: true,
        });
        await Promise.race([listStarted.promise, retry]);
        console.log('[profile retry] key lookups before reading the reply', home.tokenLists);
        expect(home.tokenLists).toEqual([tokenIds.first]);
        await vi.waitFor(() => {
            expect(home.requests.slice(before).filter(request => request.path.startsWith('/v1/artifacts/read'))).toHaveLength(1);
        });
        listReply.resolve();
        expect(await retry).toMatchObject({ ok: true });
        expect(home.keyRequests(before)).toEqual([ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1]);
        expect(home.rows.get(tokenIds.unrelated)?.grant).toEqual(API_TOKEN_FULL_GRANT_V1);
    } finally {
        listReply.resolve();
        await retry;
        await home.dispose();
    }
});

it('does not request the key collection when the rules save reports no connections to update', async () => {
    const home = await createHome();
    try {
        home.listBoundary.reportPausedKeys = true;
        const profile = await home.change({ kind: 'create', profile: opened });
        home.issue(tokenIds.unrelated, API_TOKEN_FULL_GRANT_V1);

        const before = home.requests.length;
        const updated = await home.change({ kind: 'update', id: profile.id, expectedRevision: profile.revision, profile: narrowed });
        expect(updated.profile.actions).toEqual(narrowed.actions);
        expect(home.keyRequests(before)).toEqual([]);
    } finally { await home.dispose(); }
});

it('runs connection updates with bounded concurrency 4 across both save and batch apply while isolating single-token failures', async () => {
    const sixTokenIds = [
        '00000000-0000-4000-8000-000000000011',
        '00000000-0000-4000-8000-000000000012',
        '00000000-0000-4000-8000-000000000013',
        '00000000-0000-4000-8000-000000000014',
        '00000000-0000-4000-8000-000000000015',
        '00000000-0000-4000-8000-000000000016',
    ] as const;
    const failingTokenId = sixTokenIds[2];
    const succeedingTokenIds = sixTokenIds.filter(tokenId => tokenId !== failingTokenId);
    const home = await createHome();
    try {
        const profile = await home.change({ kind: 'create', profile: opened });
        const bound = materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile);
        for (const tokenId of sixTokenIds) home.issue(tokenId, bound);

        const installBoundedDelayHooks = () => {
            let inFlight = 0;
            let peakInFlight = 0;
            home.beforeUpdate.clear();
            for (const tokenId of sixTokenIds) {
                home.beforeUpdate.set(tokenId, async () => {
                    inFlight += 1;
                    peakInFlight = Math.max(peakInFlight, inFlight);
                    try {
                        await new Promise<void>(resolve => setTimeout(resolve, 20));
                        if (tokenId === failingTokenId) offline();
                    } finally {
                        inFlight -= 1;
                    }
                });
            }
            return () => peakInFlight;
        };

        const { applyApprovalProfileToApiTokens, readApprovalProfileApplyProgress } = await connections();

        // 1. applySavedApprovalProfileToConnections via profile rules update
        const readSavePeak = installBoundedDelayHooks();
        const saved = await home.change({ kind: 'update', id: profile.id, expectedRevision: profile.revision, profile: narrowed });
        expect(readSavePeak()).toBe(4);
        const expectedConnections = Object.fromEntries(
            sixTokenIds.map(tokenId => [tokenId, tokenId === failingTokenId ? 'offline' : 'updated']),
        );
        expect(readApprovalProfileApplyProgress(home.scope, profile.id)).toMatchObject({
            profileId: profile.id,
            running: false,
            connectionsUnread: false,
            connections: expectedConnections,
        });
        for (const tokenId of succeedingTokenIds) {
            expect(await home.state(tokenId, profile.id)).toEqual({ status: 'applied', profileId: profile.id });
        }
        expect(await home.state(failingTokenId, profile.id)).toEqual({ status: 'out_of_date', profileId: profile.id });

        // 2. applyApprovalProfileToApiTokens across all 6 tokens
        const readBatchPeak = installBoundedDelayHooks();
        const results = await applyApprovalProfileToApiTokens({
            scope: home.scope,
            profileId: saved.id,
            tokenIds: [...sixTokenIds],
            retry: true,
        });
        expect(readBatchPeak()).toBe(4);
        expect(Object.keys(results).sort()).toEqual([...sixTokenIds].sort());
        for (const tokenId of succeedingTokenIds) {
            expect(results[tokenId]).toMatchObject({ ok: true });
        }
        expect(results[failingTokenId]).toEqual({ ok: false, reason: 'offline', outcomeUnknown: true });
        expect(readApprovalProfileApplyProgress(home.scope, profile.id)).toMatchObject({
            profileId: profile.id,
            running: false,
            connections: expectedConnections,
        });
    } finally { await home.dispose(); }
});
