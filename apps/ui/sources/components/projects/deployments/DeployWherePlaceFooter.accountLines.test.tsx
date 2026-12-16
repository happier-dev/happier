import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { __resetQualifiedConnectedAccountQuotaSnapshotStore } from '@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore';
import {
  createQualifiedQuotaTestHarness,
  quotaTestRef as ref,
  quotaTestResponse,
  quotaTestSnapshot as snapshot,
} from '@/hooks/server/connectedServices/qualifiedConnectedAccountQuotaTestHarness';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

vi.mock('socket.io-client', async (importOriginal) =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { useDeployWhereAccountLines } = await import('./DeployWherePlaceFooter');
type AccountTarget = import('./DeployWherePlaceFooter').DeployWhereAccountTarget;
type DeployWhereChosenAccount = import('./DeployWherePlaceFooter').DeployWhereChosenAccount;

const plans = [
  { id: 'hobby', title: 'Hobby', price: { amount: '0', currency: 'USD', unit: 'month' }, facts: [],
    source: { url: 'https://vercel.com/docs/plans/hobby', checkedAt: '2026-11-16' } },
  { id: 'pro', title: 'Pro', price: { amount: '20', currency: 'USD', unit: 'month' }, facts: [],
    source: { url: 'https://vercel.com/docs/plans/pro-plan', checkedAt: '2026-11-16' } },
] satisfies AccountTarget['plans'];

function Lines(props: Readonly<{ lifetime: ServerAccountScopeLifetime; tick: number; chosen?: DeployWhereChosenAccount | null }>) {
  // A fresh target list every render, as the Draft builds it.
  const targets: AccountTarget[] = [
    { key: 'vercel', service: ref.service, plans },
    { key: 'railway', service: { pluginId: 'happier.deploy.railway', localId: 'railway' }, plans: [] },
  ];
  const lines = useDeployWhereAccountLines(props.lifetime, targets, props.chosen ?? null);
  return <>{`${props.tick}|${lines.get('vercel') ?? '-'}|${lines.get('railway') ?? '-'}`}</>;
}

/** Deploy an app's Where rows name each platform's account with its plan: one plan read per account, none per render. */
describe('Where platform rows: account · plan', () => {
  let boundary: Awaited<ReturnType<typeof createQualifiedQuotaTestHarness>>;
  beforeEach(async () => {
    __resetQualifiedConnectedAccountQuotaSnapshotStore();
    boundary = await createQualifiedQuotaTestHarness();
    boundary.read.mockImplementation(async () => Response.json(quotaTestResponse({ ...snapshot, fetchedAt: Date.now(), planLabel: 'Pro' })));
  });
  afterEach(async () => {
    standardCleanup();
    __resetQualifiedConnectedAccountQuotaSnapshotStore();
    await boundary?.dispose();
    vi.restoreAllMocks();
  });

  it('names the requester\'s account with its plan, reads it once across re-renders and a reopen, and names nothing from another Account\'s profile', async () => {
    const accountId = storage.getState().profile.id;
    const lifetime: ServerAccountScopeLifetime = {
      scope: { serverId: getActiveServerSnapshot().serverId, accountId },
      isCurrent: () => true,
      onRetire: () => ({ dispose: () => {} }),
    };
    const held = { ref, status: 'connected', authenticationModeId: 'token', revisionSemantics: 'revisioned',
      credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', configurationReady: true, configurationRevision: null,
      displayName: 'fathom', scopes: [] };
    // Another Account's profile: nothing is named and nothing is read.
    await act(async () => storage.setState({ profile: AccountProfileSchema.parse({ id: 'someone-else', connectedAccountsV4: [held] }) }));
    const render = (tick: number) => <InjectedAuthProvider credentials={boundary.account.credentials}>
      <Lines lifetime={lifetime} tick={tick} />
    </InjectedAuthProvider>;
    const screen = await renderScreen(render(0));
    await act(async () => {});
    expect(screen.getTextContent()).toBe('0|-|-');
    expect(boundary.read).not.toHaveBeenCalled();

    await act(async () => storage.setState({ profile: AccountProfileSchema.parse({ id: accountId, connectedAccountsV4: [held] }) }));
    await vi.waitFor(() => expect(screen.getTextContent()).toBe('0|fathom · Pro|-'));
    for (let tick = 1; tick <= 5; tick += 1) await act(async () => { screen.tree.update(render(tick)); });
    expect(screen.getTextContent()).toBe('5|fathom · Pro|-');
    expect(boundary.read).toHaveBeenCalledTimes(1);
    await screen.unmount();

    // Reopening Where in the same session reads the same store entry; no second read.
    const reopened = await renderScreen(render(6));
    await vi.waitFor(() => expect(reopened.getTextContent()).toBe('6|fathom · Pro|-'));
    expect(boundary.read).toHaveBeenCalledTimes(1);
    await reopened.unmount();
  });

  it('with two accounts for a platform names none until the editor has one, then names that one', async () => {
    const accountId = storage.getState().profile.id;
    const lifetime: ServerAccountScopeLifetime = {
      scope: { serverId: getActiveServerSnapshot().serverId, accountId },
      isCurrent: () => true,
      onRetire: () => ({ dispose: () => {} }),
    };
    const connected = (id: string, displayName: string) => ({ ref: { ...ref, accountId: id }, status: 'connected',
      authenticationModeId: 'token', revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
      configurationReady: true, configurationRevision: null, displayName, scopes: [] });
    await act(async () => storage.setState({ profile: AccountProfileSchema.parse({ id: accountId,
      connectedAccountsV4: [connected('studio', 'Lumen Studio'), connected(ref.accountId, 'fathom')] }) }));
    const render = (chosen: DeployWhereChosenAccount | null) => <InjectedAuthProvider credentials={boundary.account.credentials}>
      <Lines lifetime={lifetime} tick={0} chosen={chosen} />
    </InjectedAuthProvider>;
    // Nothing chosen and no sole account: the editor preselects none, so the row names none and reads nothing.
    const screen = await renderScreen(render({ targetKey: 'vercel', account: null }));
    await act(async () => {});
    expect(screen.getTextContent()).toBe('0|-|-');
    expect(boundary.read).not.toHaveBeenCalled();
    // The editor's own choice (here the second of the two): the row names exactly that account and reads its plan once.
    await act(async () => { screen.tree.update(render({ targetKey: 'vercel', account: ref })); });
    await vi.waitFor(() => expect(screen.getTextContent()).toBe('0|fathom · Pro|-'));
    expect(boundary.read).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });
});
