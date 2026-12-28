import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SpawnCapabilitiesPreviewOutputV1Schema } from '@happier-dev/protocol/actions/specs/sessionCapabilities';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { McpServerCatalogEntryV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { MCP_SIGN_IN_CONNECTED_SERVICE_REF_V1 as service, MCP_OAUTH_CALLBACK_URL_V1 as callbackUrl } from '@happier-dev/protocol/mcp/oauth/mcpOAuthClientIdentityV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installTimerCensus } from '@/dev/testkit/performance/timerCensus';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

const boundary = vi.hoisted(() => ({ rpc: vi.fn(), open: vi.fn(async (_url: string) => true) }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/utils/url/openExternalUrl', () => ({ openExternalUrl: boundary.open }));
// Only the daemon transport is replaced; Action admission and the authorization lifecycle remain real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
  (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(boundary.rpc));
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const browser = await installBrowserRuntimeForTests({ url: 'https://mcp-signing-lifecycle.test/settings/mcp' });
let documentVisible = true;
Object.defineProperty(browser.document, 'visibilityState', { configurable: true,
  get: () => documentVisible ? 'visible' : 'hidden' });
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { McpSignInSection } = await import('./McpSignInSection');
const { useMcpServerSignIn } = await import('./useMcpServerSignIn');
const { Modal } = await import('@/modal');
const { buildSessionCapabilitiesModel } = await import('@/components/sessions/capabilities/sessionCapabilitiesModel');
const { SessionCapabilitiesContent } = await import('@/components/sessions/capabilities/SessionCapabilitiesContent');
const { useSessionCapabilitiesDetail } = await import('@/components/sessions/capabilities/useSessionCapabilitiesDetail');

const server = McpServerCatalogEntryV1Schema.parse({ id: 'linear', name: 'linear', transport: 'http', env: {}, createdAt: 1, updatedAt: 1,
  remote: { url: 'https://mcp.linear.app/mcp', headers: {}, auth: { kind: 'oauth' } } });
let disposeActionLoader: (() => void) | undefined;
let harnessHomeId: string;

function SigningLifecycle() {
  const signIn = useMcpServerSignIn(server, [{ machineId: 'mcp-machine', name: 'This computer', online: true }]);
  return signIn.view ? <McpSignInSection name={server.name} signIn={{ ...signIn, view: signIn.view }} /> : null;
}

beforeEach(async () => {
  browser.activate();
  documentVisible = true;
  browser.document.dispatchEvent(new browser.window.Event('visibilitychange'));
  await harness.reset();
  const { resetScopedHomeActionExecutorsForTests } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
  resetScopedHomeActionExecutorsForTests();
  disposeActionLoader = await installRealActionExecutorModuleLoader();
  boundary.rpc.mockReset();
  const serverId = await harness.addHome({ name: 'MCP signing', serverUrl: 'https://mcp-signing-lifecycle.test',
    serverIdentityId: 'srv_mcp_signing_lifecycle', accountId: 'owner', currentAccount: true });
  harnessHomeId = serverId;
  const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
  const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'owner' };
  const machine = createMachineFixture({ id: 'mcp-machine', activeAt: Date.now(),
    access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } });
  const state = getStorage().getState();
  getStorage().setState({ settingsScope: scope, profileScope: scope, isDataReady: true,
    profile: { ...state.profile, connectedAccountsV4: [] },
    settings: { ...state.settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: {}, approvalWaivedSurfaces: {
      'mcp.servers.signIn.start': ['ui'],
    } }) } });
  harness.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
    actionsSettingsV1: getStorage().getState().settings.actionsSettingsV1,
  } }, version: 0 } });
  getStorage().getState().applyMachines([machine], true, { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
  harness.answer(serverId, '/v1/account/entity-rows/mcp', { body: {
    status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, servers: [server], bindings: [] } },
  } });
});
afterEach(async () => {
  await standardCleanup();
  disposeActionLoader?.();
  disposeActionLoader = undefined;
});
afterAll(() => browser.restore());

describe('MCP signing display lifecycle', () => {
  it('says it is checking a saved sign-in instead of asking for a new one', async () => {
    const tree = await renderScreen(<McpSignInSection name="linear" signIn={{ start: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
      complete: vi.fn(async () => true), signOut: vi.fn(async () => true), busy: false, view: { state: 'checking' } }} />);
    expect(tree.findByTestId('mcp.server.signin:checking')).not.toBeNull();
    expect(tree.getTextContent()).not.toContain('notConnectedTitle');
  });

  it.each(['revoked', 'unavailable', 'outcomeUnknown'] as const)('presents the admitted sign-out disposition and typed cause (%s)', async status => {
    const grant = QualifiedConnectedAccountProfileV4Schema.parse({
      ref: { service, accountId: server.id }, status: 'connected', authenticationModeId: 'oauth',
      configurationReady: true, configurationRevision: 'configuration-1', revisionSemantics: 'revisioned',
      credentialRevision: 'csr_0000000000000000000001', scopes: ['read', 'write'],
    });
    getStorage().setState(state => ({ profile: { ...state.profile, connectedAccountsV4: [grant] } }));
    vi.mocked(Modal.alert).mockClear();
    vi.mocked(Modal.confirm).mockClear().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    let revoked = false;
    boundary.rpc.mockImplementation(async request => {
      const operation = request.payload.command.operation;
      if (operation === 'readConfiguration') return { status: 'configuration',
        occurrenceId: 'host-mcp-runtime', sourceCustody: { kind: 'host' },
        target: { kind: 'account', account: grant.ref, modeId: 'oauth' },
        mode: { id: 'oauth', kind: 'oauthAuthorizationCode', callbackUrl, pkce: 'required', outcomeReconciliation: 'none' },
        configuration: { status: 'ready', revision: 'configuration-1',
          values: { serverId: server.id, resource: server.remote!.url, grantedScopes: ['read', 'write'], stepUpScopes: [] },
          configuredSecretFieldIds: [], missingFieldIds: [] } };
      if (operation === 'revokeAccount') {
        revoked = true;
        return status === 'revoked' ? { status, account: grant.ref, remoteStatus: 'remoteRevoked' }
          : status === 'outcomeUnknown' ? { status, account: grant.ref }
          : { status, code: 'issuer_revoke_refused', diagnostic: {
            code: 'issuer_revoke_refused', severity: 'error', message: 'Issuer refused to revoke this sign-in.',
          } };
      }
      throw new Error(`Unexpected sign-out RPC operation: ${operation}`);
    });
    const tree = await renderScreen(<SigningLifecycle />);
    await waitForHomeGovernance(() => expect(tree.findByTestId('mcp.server.signin:connected:action'), JSON.stringify({ text: tree.getTextContent(), operations: boundary.rpc.mock.calls.map(([request]) => request.payload.command.operation) })).not.toBeNull());
    await tree.pressByTestIdAsync('mcp.server.signin:connected:action');
    expect(vi.mocked(Modal.confirm).mock.calls.map(([title, text]) => [title, text])).toEqual([
      [expect.stringContaining('mcpSignIn.signOutTitle'), expect.stringContaining('mcpSignIn.signOutBody')]]);
    expect(revoked).toBe(false);
    await tree.pressByTestIdAsync('mcp.server.signin:connected:action');
    await waitForHomeGovernance(() => expect(revoked, JSON.stringify({ alerts: vi.mocked(Modal.alert).mock.calls,
      modals: vi.mocked(Modal.show).mock.calls.map(([config]) => config.chrome),
      operations: boundary.rpc.mock.calls.map(([request]) => request.payload.command.operation) })).toBe(true));
    if (status === 'revoked') {
      await waitForHomeGovernance(() => expect(tree.findByTestId('mcp.server.signin:revoked')).not.toBeNull());
      expect(Modal.alert).not.toHaveBeenCalled();
    } else {
      await waitForHomeGovernance(() => expect(vi.mocked(Modal.alert).mock.calls.at(-1)?.[1]).toContain(status === 'outcomeUnknown'
        ? 'connectedServices.errors.accountStateUncertain' : 'Issuer refused to revoke this sign-in.'));
      expect(tree.findByTestId('mcp.server.signin:connected')).not.toBeNull();
      const alert = vi.mocked(Modal.alert).mock.calls.at(-1);
      const details = alert?.[2]?.find(button => button.text === 'approvals.technicalDetails');
      expect(details).toBeDefined();
      details?.onPress?.();
      expect(vi.mocked(Modal.alert).mock.calls.at(-1)?.[1]).toContain(status === 'outcomeUnknown'
        ? 'connected_account_revoke_outcome_unknown' : 'issuer_revoke_refused');
    }
    // The one question about this server was the only one.
    expect(Modal.confirm).toHaveBeenCalledTimes(2);
  });

  it('reopens and cancels the pending Session sign-in when the automatic window is blocked', async () => {
    const authorizationUrl = new URL('/authorize', 'https://issuer.test').href;
    boundary.open.mockReset().mockResolvedValueOnce(false).mockResolvedValue(true);
    const attemptId = 'session-attempt';
    const attempts: string[] = [];
    const cancellations: string[] = [];
    boundary.rpc.mockImplementation(async request => {
      const command = request.payload.command;
      if (command.operation === 'describeService') return { status: 'described', service, descriptor: { id: service.localId,
        title: 'MCP sign-in', authentication: { defaultModeId: 'oauth', modes: [
          { id: 'oauth', kind: 'oauthAuthorizationCode', callbackUrl, pkce: 'required', outcomeReconciliation: 'none' },
        ] } }, accounts: [], operationTransport: { kind: 'v4' }, occurrenceId: 'session-signing', sourceCustody: { kind: 'host' } };
      if (command.operation === 'beginConnect') {
        attempts.push(attemptId);
        const now = Date.now();
        const expiresAtMs = now + 60_000;
        harness.answer(harnessHomeId, `GET /v2/connect/connected-account-attempt-transactions/${attemptId}`, { body: {
          kind: 'oauth', revision: 1, content: { t: 'plain', v: {} }, expiresAtMs,
          scope: { machineId: 'mcp-machine', service, modeId: 'oauth', intent: 'connect', phase: 'awaitingOAuth', createdAtMs: now },
        } });
        return { status: 'awaitingOAuth', attemptId, authorizationUrl, callbackUrl, expiresAtMs };
      }
      if (command.operation === 'cancel') {
        cancellations.push(command.attemptId);
        return { status: 'cancelled', attemptId: command.attemptId };
      }
      throw new Error(`Unexpected sign-in operation: ${command.operation}`);
    });
    const view = SpawnCapabilitiesPreviewOutputV1Schema.parse({ ok: true, machinePlatform: 'posix',
      mcp: { strictMode: false, items: [{ kind: 'mcp_server', id: server.id, name: server.name, selected: true,
        selectable: true, reason: 'rule_on', decidedBy: null, sessionOverride: null, source: 'catalog' }], detected: [] },
      skills: { items: [], plan: { plan: 'none', items: [], nativeDisables: [], diagnostics: [] } },
      applyTiming: { mcp: { t: 'next_turn' }, skills: { t: 'applied_now' } },
    });
    if (!view.ok) throw new Error('Expected successful capability preview');
    const modelInput = { view, selection: {}, state: 'ready' as const, readOnly: false };
    const target = { sessionId: 'c123456789012345678901288', metadata: { path: '/repo', host: 'This computer',
      machineId: 'mcp-machine', flavor: 'codex' } };
    function SessionSheet() {
      const { detail } = useSessionCapabilitiesDetail(harnessHomeId, true, () => {}, target, modelInput, 'This computer');
      return <SessionCapabilitiesContent model={buildSessionCapabilitiesModel({ ...modelInput, ...detail })}
        testID="session-capabilities" onChange={async () => {}} />;
    }
    const tree = await renderScreen(<SessionSheet />);
    const row = 'session-capabilities:row:mcp_server:linear';
    await waitForHomeGovernance(() => expect(tree.findByTestId(`${row}:fix`)).not.toBeNull());
    await tree.pressByTestIdAsync(`${row}:fix`);
    await waitForHomeGovernance(() => expect(boundary.open.mock.calls.length).toBe(1));
    expect(tree.findByTestId(`${row}:signing:open`)).not.toBeNull();
    await tree.pressByTestIdAsync(`${row}:signing:open`);
    expect(boundary.open.mock.calls.length).toBe(2);
    expect(boundary.open.mock.calls.every(([url]) => url === authorizationUrl)).toBe(true);
    expect(attempts).toEqual([attemptId]);
    await tree.pressByTestIdAsync(`${row}:signing:cancel`);
    await waitForHomeGovernance(() => expect(cancellations).toEqual([attemptId]));
    expect(tree.findByTestId(`${row}:signing:open`)).toBeNull();
  });

  it('starts sign-in with selected scopes and automatic client registration', async () => {
    const mode = { id: 'oauth', kind: 'oauthAuthorizationCode', callbackUrl, pkce: 'required', outcomeReconciliation: 'none' };
    const target = { kind: 'attempt', attemptId: 'scope-attempt', service, modeId: 'oauth' };
    const source = { occurrenceId: 'signing-runtime', sourceCustody: { kind: 'host' } };
    const now = Date.now();
    harness.answer(harnessHomeId, 'GET /v2/connect/connected-account-attempt-transactions/scope-attempt', { body: {
      kind: 'oauth', revision: 1, content: { t: 'plain', v: {} }, expiresAtMs: now + 60_000,
      scope: { machineId: 'mcp-machine', service, modeId: 'oauth', intent: 'connect', phase: 'configurationRequired', createdAtMs: now },
    } });
    let configuration: Record<string, unknown> | undefined;
    boundary.rpc.mockImplementation(async request => {
      const command = request.payload.command;
      switch (command.operation) {
        case 'describeService': return { status: 'described', service, descriptor: { id: service.localId, title: 'MCP sign-in', authentication: {
          defaultModeId: 'oauth', modes: [mode],
        } }, accounts: [], operationTransport: { kind: 'v4' }, ...source };
        case 'beginConnect': return { status: 'configurationRequired', attemptId: 'scope-attempt', target, missingFieldIds: ['serverId', 'resource'] };
        case 'readConfiguration': return { status: 'configuration', target, mode, ...source,
          configuration: { status: 'ready', revision: null, values: {}, configuredSecretFieldIds: [], missingFieldIds: [] } };
        case 'replaceConfiguration':
          configuration = command.values;
          expect(command.secretValues).toEqual({});
          return { status: 'configurationCommitted', target, mode, ...source,
            configuration: { status: 'ready', revision: 'config-1', values: command.values, configuredSecretFieldIds: [], missingFieldIds: [] } };
        case 'continueConnect': return { status: 'awaitingOAuth', attemptId: 'scope-attempt',
          authorizationUrl: 'https://issuer.test/authorize?state=scope-attempt.nonce', callbackUrl, expiresAtMs: Date.now() + 60_000 };
        default: throw new Error(`Unexpected signing RPC operation: ${command.operation}`);
      }
    });
    vi.mocked(Modal.prompt).mockResolvedValueOnce('tools:read');
    const tree = await renderScreen(<SigningLifecycle />);
    await waitForHomeGovernance(() => expect(tree.findByTestId('mcp.server.signin:choose-scopes')).not.toBeNull());
    await tree.pressByTestIdAsync('mcp.server.signin:choose-scopes');
    await waitForHomeGovernance(() => expect(tree.findByTestId('mcp.server.signin:signing'), JSON.stringify({
      view: tree.findByType(McpSignInSection).props.signIn.view.state,
      operations: boundary.rpc.mock.calls.map(([request]) => request.payload.command.operation),
    })).not.toBeNull());
    expect(configuration).toMatchObject({ serverId: server.id, requestedScopes: ['tools:read'] });
    // A browser can drop the page's own late window without telling it: the waiting row opens the same sign-in on a press.
    boundary.open.mockClear();
    await tree.pressByTestIdAsync('mcp.server.signin:signing:open');
    expect(boundary.open.mock.calls).toEqual([['https://issuer.test/authorize?state=scope-attempt.nonce']]);
  });

  it.each(['layout', 'document'] as const)('keeps signing display quiet while %s is hidden without extending authorization', async hiddenOwner => {
    const expiresAtMs = Date.now() + 60_000;
    boundary.rpc.mockImplementation(async request => {
      const operation = request.payload.command.operation;
      if (operation === 'describeService') return { status: 'described', service, descriptor: { id: service.localId, title: 'MCP sign-in', authentication: {
        defaultModeId: 'oauth', modes: [{ id: 'oauth', kind: 'oauthAuthorizationCode', callbackUrl, pkce: 'required', outcomeReconciliation: 'none' }],
      } }, accounts: [], operationTransport: { kind: 'v4' }, occurrenceId: 'signing-runtime', sourceCustody: { kind: 'host' } };
      if (operation === 'beginConnect') return { status: 'awaitingOAuth', attemptId: 'signing-attempt',
        authorizationUrl: 'https://issuer.test/authorize?state=signing-attempt.nonce', callbackUrl, expiresAtMs };
      if (operation === 'cancel') return { status: 'cancelled', attemptId: 'signing-attempt' };
      throw new Error(`Unexpected signing RPC operation: ${operation}`);
    });
    let presented = true;
    const tree = await renderScreen(<SigningLifecycle />, { wrapper: props =>
      <PluginSurfaceFocusEligibilityProvider active={presented}>{props.children}</PluginSurfaceFocusEligibilityProvider> });
    await waitForHomeGovernance(() => expect(tree.findByTestId('mcp.server.signin:not-connected:action')?.props.disabled).toBeFalsy());
    // The clock the page can keep running. The simulated browser parses its document in immediate steps of its own.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(expiresAtMs - 60_000);
    const census = installTimerCensus(stack => stack.includes('McpSignInSection.tsx:') ? 'signing-display'
      : stack.includes('useMcpServerSignIn.ts:') ? 'authorization-deadline' : null);
    const displayTimers = () => census.read().filter(timer => timer.consumer === 'signing-display' && timer.kind === 'interval');
    const setPresented = async (active: boolean) => {
      if (hiddenOwner === 'layout') {
        presented = active;
        await tree.update(<SigningLifecycle />);
      } else {
        await act(async () => {
          documentVisible = active;
          browser.document.dispatchEvent(new browser.window.Event('visibilitychange'));
        });
      }
    };
    try {
      await act(async () => { await tree.findByType(McpSignInSection).props.signIn.start(); });
      expect(tree.findByTestId('mcp.server.signin:signing')).not.toBeNull();
      await tree.pressByTestIdAsync('mcp.server.signin:signing:use-phone');
      expect(displayTimers()).toHaveLength(1);
      expect(tree.getTextContent()).toContain('time=1:00');
      await setPresented(false);
      expect(displayTimers()).toHaveLength(0);
      expect(census.read().some(timer => timer.kind === 'timeout' && timer.consumer === 'authorization-deadline')).toBe(true);
      expect(vi.getTimerCount()).toBe(census.read().length);
      await act(async () => { vi.advanceTimersByTime(10_000); });
      expect(tree.getTextContent()).toContain('time=1:00');
      await setPresented(true);
      expect(tree.getTextContent()).toContain('time=0:50');
      expect(displayTimers()).toHaveLength(1);
      await act(async () => { vi.advanceTimersByTime(1_000); });
      expect(tree.getTextContent()).toContain('time=0:49');
      await act(async () => { await tree.findByType(McpSignInSection).props.signIn.cancel(); });
      expect(tree.findByTestId('mcp.server.signin:not-connected')).not.toBeNull();
      expect(displayTimers()).toHaveLength(0);
      await act(async () => { await tree.findByType(McpSignInSection).props.signIn.start(); });
      expect(tree.findByTestId('mcp.server.signin:signing')).not.toBeNull();
      // Browser and paste modes have no countdown consumer.
      expect(displayTimers()).toHaveLength(0);
      await tree.pressByTestIdAsync('mcp.server.signin:signing:got-code');
      expect(displayTimers()).toHaveLength(0);
      await tree.pressByTestIdAsync('connected-account-setup:cancel');
      await tree.pressByTestIdAsync('mcp.server.signin:signing:use-phone');
      expect(displayTimers()).toHaveLength(1);
      await setPresented(false);
      await act(async () => { vi.advanceTimersByTime(49_000); });
      expect(tree.findByTestId('mcp.server.signin:did-not-finish')).not.toBeNull();
      expect(displayTimers()).toHaveLength(0);
      await setPresented(true);
      expect(tree.findByTestId('mcp.server.signin:did-not-finish')).not.toBeNull();
      expect(displayTimers()).toHaveLength(0);
    } finally {
      await tree.unmount();
      const remaining = displayTimers();
      census.stop();
      vi.useRealTimers();
      expect(remaining).toHaveLength(0);
    }
  });

  it('retires the signing countdown interval once expiresAtMs has elapsed', async () => {
    vi.useFakeTimers();
    const now = 1_700_000_000_000;
    vi.setSystemTime(now);
    const census = installTimerCensus(stack => stack.includes('McpSignInSection.tsx:') ? 'signing-display' : null);
    const displayTimers = () => census.read().filter(timer => timer.consumer === 'signing-display' && timer.kind === 'interval');
    const tree = await renderScreen(
      <McpSignInSection
        name="linear"
        signIn={{
          start: vi.fn(async () => {}),
          cancel: vi.fn(async () => {}),
          complete: vi.fn(async () => true),
          signOut: vi.fn(async () => true),
          busy: false,
          view: {
            state: 'signing',
            authorizationUrl: 'https://issuer.test/authorize?state=abc',
            expiresAtMs: now + 3_000,
          },
        }}
      />,
      {
        wrapper: (props) => (
          <PluginSurfaceFocusEligibilityProvider active>{props.children}</PluginSurfaceFocusEligibilityProvider>
        ),
      },
    );
    try {
      await tree.pressByTestIdAsync('mcp.server.signin:signing:use-phone');
      expect(displayTimers()).toHaveLength(1);
      expect(tree.getTextContent()).toContain('time=0:03');

      await act(async () => { vi.advanceTimersByTime(3_000); });
      expect(tree.getTextContent()).toContain('time=0:00');
      expect(displayTimers()).toHaveLength(0);

      const firesAtExpiry = census.readFires();
      await act(async () => { vi.advanceTimersByTime(60_000); });
      expect(census.readFires()).toEqual(firesAtExpiry);
    } finally {
      await tree.unmount();
      census.stop();
      vi.useRealTimers();
    }
  });
});
