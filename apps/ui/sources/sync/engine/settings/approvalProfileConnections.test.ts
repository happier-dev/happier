import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ApprovalProfileContentV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ARTIFACT_APPROVAL_PROFILE_RULES_CHANGE_QUERY_V1 } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import { ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, AccountApiTokensReapplyProfileHttpInputV1Schema,
    AccountApiTokensUpdateHttpInputV1Schema, accountApiTokenLabelBindingV1, type AccountApiTokenApprovalProfileUpdateV1, type AccountApiTokenSummaryV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_FULL_GRANT_V1, materializeApiTokenApprovalProfileGrantV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';

import { renderHook } from '@/dev/testkit';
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
    /** `beforeReapply` and `beforeUpdate` run when an update reaches the Home. Throwing loses the connection before the Home sees it. */
    const updates: { reportPausedKeys?: true; olderHome?: true; beforeReapply?: () => void | Promise<void> } = {};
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
                const applied = (stored: ApiTokenGrantV1, update: AccountApiTokenApprovalProfileUpdateV1): ApiTokenGrantV1 => {
                    const { approvalProfileUpdating: _updating, approvalProfileUnavailable: _unavailable, actionPolicy: _old, ...base } = stored;
                    return { ...base, approvalProfile: update.binding, actions: update.actions, ...(update.actionPolicy ? { actionPolicy: update.actionPolicy } : {}) };
                };
                if (path === ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1) {
                    if (updates.olderHome) return new Response(null, { status: 404 });
                    const { profileUpdate } = AccountApiTokensReapplyProfileHttpInputV1Schema.parse(body);
                    await updates.beforeReapply?.();
                    const error = readRefusal(applied(API_TOKEN_FULL_GRANT_V1, profileUpdate));
                    if (error) return Response.json({ error }, { status: 403 });
                    const stopped = [...rows.values()].filter(row => row.grant.approvalProfileUpdating
                        && row.grant.approvalProfile?.profileId === profileUpdate.binding.profileId);
                    for (const row of stopped) rows.set(row.tokenId, { ...row, grant: applied(row.grant, profileUpdate) });
                    return Response.json({ updatedCount: stopped.length });
                }
                if (path === ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1) {
                    const update = AccountApiTokensUpdateHttpInputV1Schema.parse(body);
                    await beforeUpdate.get(update.tokenId)?.();
                    const stored = rows.get(update.tokenId);
                    if (!stored) return Response.json({ error: 'api_token_required' }, { status: 403 });
                    const { profileUpdate } = update;
                    if (profileUpdate?.kind === 'retry' && stored.grant.approvalProfile?.profileId !== profileUpdate.binding.profileId) {
                        return Response.json({ error: 'approval_profile_changed' }, { status: 403 });
                    }
                    const grant = profileUpdate ? applied(stored.grant, profileUpdate) : update.grant!;
                    const error = readRefusal(grant);
                    if (error) return Response.json({ error }, { status: 403 });
                    const row = { ...stored, grant };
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
                else if (accepted && (updates.reportPausedKeys || url.searchParams.get(ARTIFACT_APPROVAL_PROFILE_RULES_CHANGE_QUERY_V1) !== 'none')) {
                    stopKeys(profileId, { approvalProfileUpdating: true });
                    if (updates.reportPausedKeys) {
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
    return { rows, beforeUpdate, updates, scope, issue, change, keyRequests, boundary: fixture.boundary, requests: fixture.requests,
        async state(tokenId: string, profileId: string) {
            const { readApiTokenProfileState } = await connections();
            return readApiTokenProfileState(rows.get(tokenId)!, await this.progress(profileId));
        },
        async progress(profileId: string) {
            const { useApprovalProfileApplyProgress } = await connections();
            const hook = await renderHook(() => useApprovalProfileApplyProgress(scope, profileId));
            try { return hook.getCurrent(); } finally { await hook.unmount(); }
        },
        async dispose() { account.dispose(); await fixture.dispose(); } };
}

it('reapplies stopped keys when Home reports a rules change despite the rename hint', async () => {
    const home = await createHome();
    try {
        const profile = await home.change({ kind: 'create', profile: opened });
        home.issue(tokenIds.first, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile));
        home.updates.reportPausedKeys = true;
        const start = home.requests.length;
        await home.change({ kind: 'update', id: profile.id, expectedRevision: profile.revision, profile: { ...opened, name: 'Renamed' } });
        expect(home.requests.slice(start).some(request => request.path.includes(ARTIFACT_APPROVAL_PROFILE_RULES_CHANGE_QUERY_V1 + '=none'))).toBe(true);
        expect(home.keyRequests(start)).toEqual([ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1]);
        expect(await home.state(tokenIds.first, profile.id)).toEqual({ status: 'applied', profileId: profile.id });
    } finally { await home.dispose(); }
});

it('gives every paused key the saved rules in one request, or none, and Retry reaches exactly those left behind', async () => {
    const home = await createHome();
    try {
        const profile = await home.change({ kind: 'create', profile: opened });
        const bound = materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile);
        home.issue(tokenIds.first, bound);
        home.issue(tokenIds.second, { ...bound, targets: { sessions: [], machines: ['machine-1'] } });
        home.issue(tokenIds.unrelated, API_TOKEN_FULL_GRANT_V1);

        const beforeRename = home.requests.length;
        const renamed = await home.change({ kind: 'update', id: profile.id, expectedRevision: profile.revision, profile: { ...opened, name: 'Renamed' } });
        expect(home.keyRequests(beforeRename)).toEqual([]);
        expect(home.rows.get(tokenIds.first)!.grant).toEqual(bound);

        const beforeSave = home.requests.length;
        home.updates.beforeReapply = offline;
        const saved = await home.change({ kind: 'update', id: profile.id, expectedRevision: renamed.revision, profile: { ...narrowed, name: 'Renamed' } });
        const { listApprovalProfileConnections, retryApprovalProfileConnections } = await connections();
        expect(listApprovalProfileConnections([...home.rows.values()], profile.id).map(row => row.tokenId)).toEqual([tokenIds.first, tokenIds.second]);
        expect(home.keyRequests(beforeSave)).toEqual([ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1]);
        expect(await home.progress(profile.id)).toEqual({ running: false, updatedCount: 0, failure: 'offline' });
        for (const tokenId of [tokenIds.first, tokenIds.second]) {
            expect(await home.state(tokenId, profile.id)).toEqual({ status: 'out_of_date', profileId: profile.id, stopped: false });
        }
        expect(await home.state(tokenIds.unrelated, profile.id)).toEqual({ status: 'none' });

        // The person moves the first key to another profile meanwhile, so Retry leaves it alone.
        const moved = { ...API_TOKEN_FULL_GRANT_V1, approvalProfile: { profileId: READ_ONLY_APPROVAL_PROFILE_ID } };
        home.issue(tokenIds.first, moved);
        delete home.updates.beforeReapply;
        const beforeRetry = home.requests.length;
        await retryApprovalProfileConnections(home.scope, profile.id);
        expect(home.keyRequests(beforeRetry)).toEqual([ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1]);
        expect(home.requests.slice(beforeRetry).filter(request => request.path.startsWith('/v1/artifacts/read'))).toHaveLength(1);
        expect(home.rows.get(tokenIds.first)!.grant).toEqual(moved);
        expect(home.rows.get(tokenIds.second)!.grant).toEqual({ ...materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, saved),
            targets: { sessions: [], machines: ['machine-1'] } });
        expect(home.rows.get(tokenIds.unrelated)!.grant).toEqual(API_TOKEN_FULL_GRANT_V1);
        expect(await home.progress(profile.id)).toEqual({ running: false, updatedCount: 1, failure: null });
    } finally { await home.dispose(); }
});

it('leaves a key that now uses another profile alone on its own Retry, and still lets the person choose for it', async () => {
    const home = await createHome();
    try {
        const first = await home.change({ kind: 'create', profile: opened });
        const second = await home.change({ kind: 'create', profile: { ...opened, name: 'Another profile' } });
        // The page listed the key under the first profile; another device has since moved it to the second.
        const moved = materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, second);
        home.issue(tokenIds.first, moved);

        const { applyApprovalProfileToApiToken } = await connections();
        expect(await applyApprovalProfileToApiToken({ scope: home.scope, profileId: first.id, tokenId: tokenIds.first, retry: true }))
            .toEqual({ ok: false, reason: 'profile_changed' });
        expect(home.rows.get(tokenIds.first)!.grant).toEqual(moved);

        expect(await applyApprovalProfileToApiToken({ scope: home.scope, tokenId: tokenIds.first, profileId: first.id })).toMatchObject({ ok: true });
        expect(home.rows.get(tokenIds.first)!.grant.approvalProfile).toMatchObject({ profileId: first.id });
    } finally { await home.dispose(); }
});

it('reports only the newest update when a second save overtakes the first one', async () => {
    const home = await createHome();
    try {
        const profile = await home.change({ kind: 'create', profile: opened });
        home.issue(tokenIds.first, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile));
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        let arrive!: () => void;
        const arrived = new Promise<void>(resolve => { arrive = resolve; });
        home.updates.beforeReapply = async () => { arrive(); await held; };
        const slow = home.change({ kind: 'update', id: profile.id, expectedRevision: profile.revision, profile: narrowed });
        await arrived;
        expect(await home.state(tokenIds.first, profile.id)).toMatchObject({ status: 'updating' });

        delete home.updates.beforeReapply;
        const stored = home.boundary.read(profile.id)!;
        const latest = await home.change({ kind: 'update', id: profile.id,
            expectedRevision: { headerVersion: stored.headerVersion!, bodyVersion: stored.bodyVersion! }, profile: { ...opened, actions: { 'session.list': { enabled: true } } } });
        release();
        await slow;
        expect(await home.progress(profile.id)).toEqual({ running: false, updatedCount: 1, failure: null });
        expect(home.rows.get(tokenIds.first)!.grant).toEqual(materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, latest));
    } finally { await home.dispose(); }
});

it('claims nothing on an older Home, where the key stays out of date until its own Retry', async () => {
    const home = await createHome();
    try {
        const profile = await home.change({ kind: 'create', profile: opened });
        home.issue(tokenIds.first, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile));
        home.updates.olderHome = true;
        await home.change({ kind: 'update', id: profile.id, expectedRevision: profile.revision, profile: narrowed });
        expect(await home.progress(profile.id)).toEqual({ running: false, updatedCount: 0, failure: null });
        expect(await home.state(tokenIds.first, profile.id)).toMatchObject({ status: 'out_of_date' });
        const { applyApprovalProfileToApiToken } = await connections();
        expect(await applyApprovalProfileToApiToken({ scope: home.scope, tokenId: tokenIds.first, profileId: profile.id, retry: true })).toMatchObject({ ok: true });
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

it('does not request the key collection when the rules save reports no connections to update', async () => {
    const home = await createHome();
    try {
        home.updates.reportPausedKeys = true;
        const profile = await home.change({ kind: 'create', profile: opened });
        home.issue(tokenIds.unrelated, API_TOKEN_FULL_GRANT_V1);

        const before = home.requests.length;
        const updated = await home.change({ kind: 'update', id: profile.id, expectedRevision: profile.revision, profile: narrowed });
        expect(updated.profile.actions).toEqual(narrowed.actions);
        expect(home.keyRequests(before)).toEqual([]);
    } finally { await home.dispose(); }
});
