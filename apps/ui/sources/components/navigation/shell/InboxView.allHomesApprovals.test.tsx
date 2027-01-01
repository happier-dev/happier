import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { homeAccountCredentialScope } from '@/auth/storage/tokenStorage';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { teamCredentialPoolProfileFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createInboxApprovalArtifactFixture } from '@/dev/testkit/fixtures/inboxFixtures';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { encodeBase64 } from '@/encryption/base64';
import {
    createProviderSettingsAccountHarness,
    createProviderSettingsHarness,
    installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { ALL_HOMES_SELECTION_TARGET_ID } from '@/sync/domains/server/selection/allHomesSelectionTarget';
import { updateEffectiveHomeViewState } from '@/sync/domains/server/selection/homeViewSelectionState';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

// The recycler is a renderer/platform boundary: this substitute draws every row it is given.
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock());
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({
      width: 1280,
      height: 844,
      scale: 1,
      fontScale: 1,
    }),
  }),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key) => key,
  }),
);
vi.mock('expo-image', () => ({ Image: 'Image' }));
vi.mock('@expo/vector-icons', async () =>
  (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);
vi.mock('@/track/tracking', () => ({ tracking: null }));

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();

afterEach(async () => { standardCleanup(); await account.reset(); });

it('shows and answers both Accounts’ approvals and refreshes only the changed Home while open', async () => {
    const active = await account.restore({ accountId: 'inbox-first-account', machines: [] });
    const peerAccountId = 'inbox-second-account';
    const peerIdentity = 'srv_inbox_peer';
    const secret = new Uint8Array(32).fill(42);
    const peer = await account.addHome({
        name: 'Second Home', serverUrl: 'https://inbox-peer.test', accountId: peerAccountId,
        serverIdentityId: peerIdentity, accountEncryptionMode: 'e2ee',
        credentials: { token: createAccountTokenForTests(peerAccountId), secret: encodeBase64(secret, 'base64url') },
    });
    account.home.answer(peer, '/v1/account/encryption/currentness', {
        body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId: peerAccountId, homeId: peerIdentity, secret }),
    });
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    async function addPeerApproval(approval: ReturnType<typeof createInboxApprovalArtifactFixture>) {
        if (!approval.header || typeof approval.body !== 'string') throw new Error('Approval fixture must have a header and body');
        const peerAccount = await captureLazyActionAccountContext(peer);
        try {
            const created = await peerAccount.createArtifactDocument({ artifactId: approval.id, header: approval.header, body: approval.body });
            expect(created.artifactId).toBe(approval.id);
            expect(account.home.artifacts(peer).list().find(row => row.id === approval.id)?.encryptionMode).toBe('e2ee');
        } finally { peerAccount.dispose(); }
    }
    const first = createInboxApprovalArtifactFixture({ id: 'approval-first', title: 'First request', serverId: active.serverId });
    const second = createInboxApprovalArtifactFixture({ id: 'approval-second', title: 'Second request', serverId: peer });
    account.home.artifacts(active.serverId).replaceStoredRow(createPlainArtifactHttpFixture(first, active.accountId));
    await addPeerApproval(second);
    const { storage } = await import('@/sync/domains/state/storage');
    await act(async () => { storage.getState().applyArtifacts([{ ...first, ownerAccountId: active.accountId, sourceServerId: active.serverId }]); });
    await updateEffectiveHomeViewState(state => ({
        ...state, activeTargetKind: 'group', activeTargetId: ALL_HOMES_SELECTION_TARGET_ID,
    }), { scope: 'device' });

    const { InboxView } = await import('./InboxView');
    const { InboxSummaryProvider, useSharedInboxSummary } = await import('@/hooks/inbox/useInboxSummary');
    const { Text } = await import('react-native');
    const { publishHomeAccountChangeWake } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { deriveArtifactStoredKindV1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
    const rowId = (id: string) => `inbox.approval.${id}`;
    const listReads = (serverId: string) => account.home.requests.filter(request => {
        const url = new URL(request.path, request.serverUrl);
        return request.serverId === serverId && request.method === 'GET'
            && url.pathname === '/v1/artifacts' && url.searchParams.has('approvalStates');
    }).length;
    function SummaryProbe() {
        const summary = useSharedInboxSummary();
        return <Text testID="summary-count">{summary.needsYouCount ?? 'unknown'}</Text>;
    }
    function Page({ open }: { open: boolean }) {
        return <InboxSummaryProvider><SummaryProbe />{open && <InboxView />}</InboxSummaryProvider>;
    }
    const screen = await renderScreen(<Page open={false} />);
    expect(listReads(peer)).toBe(0);
    const activeReadsBeforeOpen = listReads(active.serverId);
    await screen.update(<Page open />);
    await act(async () => { await vi.dynamicImportSettled(); });
    await vi.waitFor(() => {
        for (const [id, home] of [[first.id, 'Provider settings'], [second.id, 'Second Home']]) {
            const row = screen.findByTestId(rowId(id));
            expect(row).not.toBeNull();
            expect(screen.getTextContent(row!)).toContain(home);
        }
        expect(screen.findByTestId('summary-count')?.props.children).toBe(2);
    });
    expect(listReads(peer)).toBe(1);
    expect(listReads(active.serverId) - activeReadsBeforeOpen).toBeLessThanOrEqual(1);

    for (const [artifact, serverId] of [[first, active.serverId], [second, peer]] as const) {
        const writeStart = account.home.requests.length;
        const decision = `${rowId(artifact.id)}.deny`;
        await vi.waitFor(() => expect(screen.findHostByTestId(decision)).not.toBeNull());
        await screen.pressByTestIdAsync(decision);
        await vi.waitFor(() => expect(screen.findByTestId(rowId(artifact.id))).toBeNull());
        const write = account.home.requests.slice(writeStart).find(request => request.method !== 'GET'
            && new URL(request.path, request.serverUrl).pathname === `/v1/artifacts/${artifact.id}`);
        expect(write?.serverId).toBe(serverId);
        expect(homeAccountCredentialScope(write!.serverId, write!.token ?? undefined)?.accountId)
            .toBe(serverId === active.serverId ? active.accountId : peerAccountId);
        const owner = await captureLazyActionAccountContext(serverId);
        try {
            const settled = await owner.readArtifact(artifact.id, { fresh: true });
            expect(settled?.header?.approvalStatus).toBe('rejected');
        } finally { owner.dispose(); }
    }

    const beforeWake = { active: listReads(active.serverId), peer: listReads(peer) };
    const newApproval = createInboxApprovalArtifactFixture({ id: 'approval-new', serverId: peer });
    await addPeerApproval(newApproval);
    await act(async () => {
        publishHomeAccountChangeWake(peer, { t: 'account-change', changeKinds: ['artifact'],
            entityIds: [newApproval.id], artifactKinds: [deriveArtifactStoredKindV1(newApproval.header!)] }, 'socket');
    });
    await vi.waitFor(() => {
        expect(screen.findByTestId(rowId(newApproval.id))).not.toBeNull();
        expect(screen.findByTestId('summary-count')?.props.children).toBe(1);
    });
    expect(listReads(peer) - beforeWake.peer).toBe(1);
    expect(listReads(active.serverId) - beforeWake.active).toBe(0);

    let peerUnavailable = true;
    account.home.answer(peer, 'GET /v1/artifacts', {
        select: async (_input, request) => {
            if (peerUnavailable) return { status: 503 };
            const url = new URL(request.url);
            const response = await account.home.artifacts(peer).handle(url.pathname + url.search, request.init);
            if (!response) throw new Error('Artifact list fixture did not handle the request');
            return { status: response.status, body: await response.json() };
        },
    });
    const activeAgain = createInboxApprovalArtifactFixture({ id: 'approval-first-again', serverId: active.serverId });
    account.home.artifacts(active.serverId).replaceStoredRow(createPlainArtifactHttpFixture(activeAgain, active.accountId));
    await act(async () => {
        storage.getState().applyArtifacts([{ ...activeAgain, ownerAccountId: active.accountId, sourceServerId: active.serverId }]);
        publishHomeAccountChangeWake(peer, { t: 'account-change', changeKinds: ['artifact'],
            entityIds: [newApproval.id], artifactKinds: [deriveArtifactStoredKindV1(newApproval.header!)] }, 'socket');
    });
    const retryId = `inbox.approvals_unavailable.${resolveServerProfileScopeIdForIdentifier(peer)}`;
    await vi.waitFor(() => {
        expect(listReads(peer) - beforeWake.peer).toBe(2);
        expect(screen.findByTestId(retryId)).not.toBeNull();
        expect(screen.findHostByTestId(`${retryId}-action`)).not.toBeNull();
        expect(screen.getTextContent(screen.findByTestId(retryId)!)).toContain('Second Home');
        expect(screen.findByTestId(rowId(activeAgain.id))).not.toBeNull();
        expect(screen.findByTestId(rowId(newApproval.id))).not.toBeNull();
    });
    peerUnavailable = false;
    await screen.pressByTestIdAsync(`${retryId}-action`);
    await vi.waitFor(() => expect(screen.findByTestId(retryId)).toBeNull());
    expect(listReads(peer) - beforeWake.peer).toBe(3);

    await act(async () => {
        await updateEffectiveHomeViewState(state => ({
            ...state, activeTargetKind: 'server', activeTargetId: active.serverId,
        }), { scope: 'device' });
    });
    await vi.waitFor(() => expect(screen.findByTestId(rowId(newApproval.id))).toBeNull());
    await act(async () => {
        publishHomeAccountChangeWake(peer, { t: 'account-change', changeKinds: ['artifact'],
            entityIds: [newApproval.id] }, 'socket');
    });
    expect(listReads(peer) - beforeWake.peer).toBe(3);
    await screen.update(<Page open={false} />);
    expect(listReads(peer) - beforeWake.peer).toBe(3);
});

it('shows a Home’s refused sign-in without a Session and opens reconnect for that Home', async () => {
    await account.restore({ accountId: 'inbox-profile-first', machines: [] });
    const accountId = 'inbox-profile-second';
    const peer = await account.addHome({
        name: 'Code Home', serverUrl: 'https://inbox-profile-peer.test', accountId,
        serverIdentityId: 'srv_inbox_profile_peer',
        credentials: { token: createAccountTokenForTests(accountId) },
    });
    const service = { pluginId: 'happier.scm.forge.github', localId: 'github-account' };
    const profile = teamCredentialPoolProfileFixture({ id: accountId, service, accounts: [
        { accountId: 'work', name: 'Work GitHub' }, { accountId: 'personal', name: 'Personal GitHub' },
    ] });
    account.home.answer(peer, '/v1/account/profile', { body: {
        ...profile, connectedAccountsV4: profile.connectedAccountsV4.map(entry =>
            entry.ref.accountId === 'work' ? { ...entry, status: 'needs_reauth', lastRefreshFailureAt: 12345 } : entry),
    } });
    await updateEffectiveHomeViewState(state => ({
        ...state, activeTargetKind: 'group', activeTargetId: ALL_HOMES_SELECTION_TARGET_ID,
    }), { scope: 'device' });
    const { InboxView } = await import('./InboxView');
    const { InboxSummaryProvider, useSharedInboxSummary } = await import('@/hooks/inbox/useInboxSummary');
    const { publishHomeAccountChangeWake } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { Modal } = await import('@/modal');
    const { Text } = await import('react-native');
    function SummaryProbe() {
        return <Text testID="sign-in-count">{useSharedInboxSummary().needsYouCount}</Text>;
    }
    const screen = await renderScreen(<InboxSummaryProvider><SummaryProbe /><InboxView /></InboxSummaryProvider>);
    const row = 'inbox.cause.work';
    const profileReads = () => account.home.requests.filter(request =>
        request.serverId === peer && new URL(request.path, request.serverUrl).pathname === '/v1/account/profile').length;
    await vi.waitFor(() => {
        expect(screen.findHostByTestId(`${row}.repair`)).not.toBeNull();
        expect(screen.findByTestId('sign-in-count')?.props.children).toBe(1);
    });
    expect(screen.getTextContent(screen.findByTestId(row)!)).toContain('Work GitHub');
    expect(screen.getTextContent(screen.findByTestId(row)!)).not.toContain('inbox.work.sharedCause.waitToGoOn');
    expect(screen.findByTestId('inbox.cause.personal')).toBeNull();
    expect(profileReads()).toBe(1);
    await screen.pressByTestIdAsync(`${row}.repair`);
    expect(vi.mocked(Modal.show).mock.lastCall?.[0].props).toMatchObject({
        request: { intent: 'reconnect', account: { service, accountId: 'work' }, scope: { serverId: resolveServerProfileScopeIdForIdentifier(peer), accountId } },
    });

    account.home.answer(peer, '/v1/account/profile', { body: profile });
    await act(async () => {
        publishHomeAccountChangeWake(peer, { t: 'account-change', changeKinds: ['account'],
            entityIds: ['connected-services'] }, 'socket');
    });
    await vi.waitFor(() => {
        expect(screen.findByTestId(row)).toBeNull();
        expect(screen.findByTestId('sign-in-count')?.props.children).toBe(0);
    });
    expect(profileReads()).toBe(2);
});
