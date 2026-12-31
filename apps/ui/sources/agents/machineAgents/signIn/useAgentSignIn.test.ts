import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import * as React from 'react';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { installTimerCensus } from '@/dev/testkit/performance/timerCensus';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES, RpcError } from '@happier-dev/protocol/rpcErrors';
import type { DaemonTerminalEnsureResponse } from '@happier-dev/protocol/daemon/terminal';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { createServerScopedMachineRpcBoundaryMock } from '@/dev/testkit/mocks/serverScopedRpc';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

const boundary = vi.hoisted(() => ({ rpc: vi.fn(), confirm: vi.fn(), signedIn: false, cursor: 0 }));
// Instrument React's subscription entry point; every call still uses the real hook.
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, useSyncExternalStore: vi.fn(actual.useSyncExternalStore) };
});
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({ spies: { confirm: boundary.confirm } }).module;
});
// Unused HTTP boundary: fail loudly if sign-in ever invokes recipient-envelope work.
vi.mock('@/sync/api/session/sessionDataKeyEnvelopesApi', () => {
  const unused = () => { throw new Error('Sign-in unexpectedly reached the recipient-envelope API'); };
  return { createSessionDataKeyEnvelopeClient: unused, readSessionDataKeyEnvelopeCollectionPage: unused,
    prepareSessionDataKeyEnvelopesForScope: unused, prepareSessionDataKeyEnvelopesDetached: unused };
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () =>
  createServerScopedMachineRpcBoundaryMock(boundary.rpc));
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const actualReact = await vi.importActual<typeof import('react')>('react');
const { useAgentSignIn, useMachineAgentSignInSessions, executeAgentSignInLifecycle } = await import('./useAgentSignIn');
const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
let serverId: string;

describe('shared Agent sign-in', () => {
  beforeEach(async () => {
    await home.reset();
    boundary.confirm.mockReset(); boundary.confirm.mockResolvedValue(true);
    serverId = await home.addHome({ name: 'Sign-in', serverUrl: 'https://fixture.invalid', accountId: 'fixture-account' });
  });
  afterEach(() => {
    standardCleanup(); vi.useRealTimers(); boundary.rpc.mockReset(); vi.restoreAllMocks();
    vi.mocked(React.useSyncExternalStore).mockImplementation(actualReact.useSyncExternalStore);
  });
  it('lists qualified Machine CLIs with daemon sign-in state only while presented and keeps connected choice in its owner', async () => {
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    clearDaemonMergedProjectionCacheForTests();
    const { PLUGIN_MANIFEST: github } = await import('../../../../../../packages/plugins/scm-github/src/manifest');
    const { PLUGIN_MANIFEST: onepassword } = await import('../../../../../../packages/plugins/onepassword/src/manifest');
    const { PLUGIN_MANIFEST: grok } = await import('../../../../../../packages/plugins/grok/src/manifest');
    const tools = [github, onepassword].flatMap(manifest => manifest.contributes?.systemTools?.map(definition => ({
      id: `${manifest.id}/${definition.id}`, pluginId: manifest.id, pluginVersion: manifest.version, definition,
    })) ?? []);
    const toolId = 'happier.scm.forge.github/gh';
    const command = { operation: 'beginConnect', service: { pluginId: github.id, localId: 'github-account' }, modeId: 'token' };
    let allAbsent = false;
    boundary.rpc.mockImplementation(async ({ method, payload }: { method: string; payload: { agentId?: string; method?: string } }) => {
      if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
        protocolVersion: 1, projection: { v: 2, generation: 1,
          installedPackagesById: Object.fromEntries([github, onepassword].map(manifest => [manifest.id, {
            id: manifest.id, displayName: resolvePluginLocalizedStringV2Text(manifest.displayName), version: manifest.version, enabled: true,
            source: { kind: 'path', locator: `/plugins/${manifest.id}` }, occurrenceId: manifest.id,
          }])),
          agentsById: { 'acme/helper': { id: 'helper', title: 'Helper', cli: grok.contributes?.agents?.[0]?.cli },
            'acme/absent': { id: 'absent', title: 'Absent' }, 'acme/unknown': { id: 'unknown', title: 'Unknown authentication' },
            'acme/legacy': { id: 'legacy', title: 'Older peer without presence' } },
          familiesById: { systemTools: { family: 'systemTools', entriesById: Object.fromEntries(tools.map(tool => [tool.id, tool])) } },
        },
      };
      if (method === 'daemon.agents.signIn.status') return { ...(payload.agentId === 'acme/legacy' ? {} : { installed: !allAbsent && payload.agentId !== 'acme/absent' }),
        status: allAbsent ? 'unknown' : payload.agentId === toolId ? 'signedIn' : payload.agentId === 'acme/absent' || payload.agentId === 'acme/unknown' ? 'unknown' : 'signedOut',
        accountLabel: payload.agentId === toolId ? 'GitHub work' : null,
        credentialSource: payload.agentId === toolId ? 'connectedAccount' : 'none', checkedAt: Date.now(), nativeLogin: 'login_terminal',
        connectedServices: payload.agentId === toolId ? [{ serviceId: `${github.id}/github-account`, title: 'GitHub' }] : [] };
      if (method === 'daemon.agents.signIn.prepare') return payload.method === 'connected' ? { method: 'connected', command }
        : { method: 'native', launch: { kind: 'agent_login', agentId: payload.agentId } };
      if (method === 'daemon.connectedAccounts.authentication.command') return { status: 'unavailable', code: 'connected_account_daemon_runtime_unavailable' };
      if (method === 'daemon.terminal.ensure') return { ok: true, terminalId: 'machine-cli-login', reused: false };
      throw new Error(method);
    });
    // Known-good status control uses the same Home, RPC and daemon status body.
    const { checkAgentSignInRpc } = await import('./api');
    expect(await checkAgentSignInRpc({ serverId, machineId: 'cli-list' }, toolId)).toMatchObject({ status: 'signedIn' });
    boundary.rpc.mockClear();
    allAbsent = true;
    const { useMachineCliSignIns } = await import('./useAgentSignIn');
    const { flushHookEffects } = await import('@/dev/testkit');
    // The first Action loads its executor on demand; loading it here keeps that import out of the bounded wait below.
    await import('@/sync/ops/actions/defaultActionExecutor');
    const mounted = await renderHook((props: { presented: boolean }) => useMachineCliSignIns({
      serverId, machineId: 'cli-list', presented: props.presented,
    }), { initialProps: { presented: false } });
    try {
      expect(boundary.rpc).not.toHaveBeenCalled();
      await mounted.rerender({ presented: true });
      for (let attempt = 0; attempt < 50 && mounted.getCurrent().phase !== 'ready'; attempt++) await flushHookEffects();
      expect(mounted.getCurrent()).toMatchObject({ phase: 'ready', items: [] });
      allAbsent = false;
      await act(async () => { await mounted.getCurrent().refresh(); });
      expect(mounted.getCurrent()).toMatchObject({ phase: 'ready', items: expect.arrayContaining([
        expect.objectContaining({ id: 'acme/helper', kind: 'agent', authentication: expect.objectContaining({ status: 'signedOut' }) }),
        expect.objectContaining({ id: toolId, kind: 'systemTool', authentication: expect.objectContaining({ status: 'signedIn', accountLabel: 'GitHub work', credentialSource: 'connectedAccount' }) }),
        expect.objectContaining({ id: 'happier.secret-source.onepassword/op', kind: 'systemTool', authentication: expect.objectContaining({ status: 'signedOut' }) }),
      ]) });
      // Offered where the CLI declares its own device-code login. GitHub CLI's two declared launches run the same
      // command, so its Sign in already is the device-code login and a second button would do the same thing.
      expect(mounted.getCurrent().items.filter(row => row.supportsDeviceCodeSignIn).map(row => row.id)).toEqual(['acme/helper']);
      expect(mounted.getCurrent().items.map(row => row.id)).not.toContain('acme/absent');
      expect(mounted.getCurrent().items.map(row => row.id)).not.toContain('acme/legacy');
      expect(mounted.getCurrent().items).toContainEqual(expect.objectContaining({ id: 'acme/unknown',
        authentication: expect.objectContaining({ installed: true, status: 'unknown' }) }));
      expect(boundary.rpc.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)).toHaveLength(1);
      expect(boundary.rpc.mock.calls.filter(([request]) => request.method === 'daemon.agents.signIn.status')).toHaveLength(12);
      await act(async () => { await mounted.getCurrent().start(toolId, { method: 'connected', serviceId: `${github.id}/github-account` }); });
      expect(boundary.rpc.mock.calls.map(([request]) => request)).toContainEqual(expect.objectContaining({
        method: 'daemon.agents.signIn.prepare', payload: { agentId: toolId, method: 'connected', serviceId: `${github.id}/github-account` },
      }));
      await act(async () => { await mounted.getCurrent().start('acme/helper', { method: 'native', launchId: 'device_code' }); });
      expect(boundary.rpc.mock.calls.map(([request]) => request)).toContainEqual(expect.objectContaining({
        method: 'daemon.agents.signIn.prepare', payload: { agentId: 'acme/helper', method: 'native', launchId: 'device_code' },
      }));
      const beforeHide = boundary.rpc.mock.calls.length;
      await mounted.rerender({ presented: false });
      await flushHookEffects();
      expect(boundary.rpc.mock.calls).toHaveLength(beforeHide);
    } finally { await mounted.unmount(); clearDaemonMergedProjectionCacheForTests(); }
  });
  it('publishes daemon sign-in scope independently of login progress and retires it with the Account', async () => {
    let scope: 'machineOwner' | 'member' | undefined = 'machineOwner';
    boundary.rpc.mockImplementation(async ({ method }: { method: string }) => {
      if (method === 'daemon.agents.signIn.status') return { status: 'signedOut', accountLabel: null,
        checkedAt: Date.now(), nativeLogin: 'login_terminal', connectedServices: [],
        ...(scope ? { signInScope: scope } : {}) };
      throw new Error(method);
    });
    const { checkAgentSignInRpc } = await import('./api');
    expect(await checkAgentSignInRpc({ serverId, machineId: 'scope-only' }, 'codex')).toMatchObject({ signInScope: 'machineOwner' });
    const presenter = await renderHook(() => useAgentSignIn({ serverId, machineId: 'scope-only', agentId: 'codex' }));
    try {
      const idle = presenter.getCurrent().state;
      expect(presenter.getCurrent()).toMatchObject({ signInScope: null });
      await act(async () => { await presenter.getCurrent().checkAgain(); });
      expect(presenter.getCurrent()).toMatchObject({ signInScope: 'machineOwner' });
      scope = 'member';
      await act(async () => { await presenter.getCurrent().checkAgain(); });
      expect(presenter.getCurrent()).toMatchObject({ signInScope: 'member' });
      expect(presenter.getCurrent().state).toBe(idle);
      scope = undefined;
      await act(async () => { await presenter.getCurrent().checkAgain(); });
      expect(presenter.getCurrent()).toMatchObject({ signInScope: null });
      scope = 'machineOwner';
      await act(async () => { await presenter.getCurrent().checkAgain(); });
      await act(async () => { await home.switchAccount(serverId, 'scope-other-requester'); });
      expect(presenter.getCurrent()).toMatchObject({ signInScope: null });
    } finally { await presenter.unmount(); }
  });
  it('passes the original status refusal to the Action and its code to the sign-in presenter', async () => {
    const target = { serverId, machineId: 'refused-status', agentId: 'codex' };
    const refusal = new RpcError(RPC_ERROR_MESSAGES.FORBIDDEN, RPC_ERROR_CODES.FORBIDDEN);
    boundary.rpc.mockRejectedValue(refusal);
    const account = await renderHook(() => useServerCredentialAccountScopeBinding(serverId));
    const presenter = await renderHook(() => useAgentSignIn(target));
    try {
      await act(async () => {
        await expect(executeAgentSignInLifecycle({ ...target, lifetime: account.getCurrent().binding! }, 'status')).rejects.toBe(refusal);
        expect(await presenter.getCurrent().checkAgain()).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
      });
      expect(presenter.getCurrent()).toMatchObject({ phase: 'failed', failure: RPC_ERROR_CODES.FORBIDDEN });
    } finally {
      await presenter.unmount();
      await account.unmount();
    }
  });

  it('rechecks a failed status read without launching and starts only on an explicit retry', async () => {
    let reads = 0;
    boundary.rpc.mockImplementation(async ({ method }: { method: string }) => {
      if (method === 'daemon.agents.signIn.status') {
        if (++reads === 1) throw new Error('status unavailable');
        return { status: 'signedOut', installed: true, checkedAt: Date.now(), nativeLogin: 'login_terminal', connectedServices: [] };
      }
      if (method === 'daemon.agents.signIn.prepare') return { method: 'native', launch: { kind: 'agent_login', agentId: 'codex' } };
      if (method === 'daemon.terminal.ensure') return { ok: true, terminalId: 'status-retry-login', reused: false };
      throw new Error(method);
    });
    const presenter = await renderHook(() => useAgentSignIn({ serverId, machineId: 'status-retry', agentId: 'codex' }));
    try {
      await act(async () => { await presenter.getCurrent().checkAgain(); });
      expect(presenter.getCurrent()).toMatchObject({ phase: 'failed', terminalId: null });
      await act(async () => { await presenter.getCurrent().checkAgain(); });
      expect(reads).toBe(2);
      expect(boundary.rpc.mock.calls.map(([request]) => request.method)).toEqual([
        'daemon.agents.signIn.status', 'daemon.agents.signIn.status',
      ]);
      await act(async () => { await presenter.getCurrent().restart(); });
      expect(presenter.getCurrent()).toMatchObject({ phase: 'waiting', terminalId: 'status-retry-login' });
    } finally { await presenter.unmount(); }
  });

  it('reads scope when the terminal opens and does no background work while waiting', async () => {
    vi.useFakeTimers();
    let signedIn = false;
    let accountLabel: string | null = null;
    let statusReads = 0;
    boundary.rpc.mockImplementation(async ({ method }: { method: string }) => {
      if (method === 'daemon.agents.signIn.prepare') return { method: 'native', launch: { kind: 'agent_login', agentId: 'codex' } };
      if (method === 'daemon.terminal.ensure') return { ok: true, terminalId: 'equal-polls-login', reused: false };
      if (method === 'daemon.agents.signIn.status') {
        statusReads++;
        return { status: signedIn ? 'signedIn' : 'signedOut', accountLabel, signInScope: 'machineOwner',
          checkedAt: Date.now(), nativeLogin: 'login_terminal', connectedServices: [] };
      }
      throw new Error(`Unexpected fixture RPC ${method}`);
    });
    let notifications = 0;
    type Subscribe = (listener: () => void) => () => void;
    const observedSubscriptions = new WeakMap<Subscribe, Subscribe>();
    // Observe the real sign-in subscription without replacing its store or snapshot logic.
    vi.mocked(React.useSyncExternalStore).mockImplementation(function observeSignInSubscriptions<T>(
      subscribe: (listener: () => void) => () => void,
      getSnapshot: () => T,
      getServerSnapshot?: () => T,
    ): T {
      const snapshot = getSnapshot();
      const signInSnapshot = typeof snapshot === 'object' && snapshot !== null && 'terminalKey' in snapshot && 'phase' in snapshot;
      let observedSubscribe = observedSubscriptions.get(subscribe);
      if (signInSnapshot && !observedSubscribe) {
        observedSubscribe = (listener) => subscribe(() => { notifications++; listener(); });
        observedSubscriptions.set(subscribe, observedSubscribe);
      }
      return actualReact.useSyncExternalStore(observedSubscribe ?? subscribe, getSnapshot, getServerSnapshot);
    });
    const timers = installTimerCensus();
    const presenter = await renderHook(() => useAgentSignIn({ serverId, machineId: 'equal-polls', agentId: 'codex' }));
    try {
      await act(async () => { await presenter.getCurrent().start(); });
      const waiting = presenter.getCurrent().state;
      expect(presenter.getCurrent().signInScope).toBe('machineOwner');
      expect(statusReads).toBe(1);
      expect(notifications).toBeGreaterThan(0);
      notifications = 0;
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(statusReads).toBe(1);
      expect(notifications).toBe(0);
      expect(presenter.getCurrent().state).toBe(waiting);
      expect(timers.readFires()).toMatchObject({ interval: 0, timeout: 0 });
    } finally {
      timers.stop();
    }
    accountLabel = 'Work account';
    await act(async () => { await presenter.getCurrent().checkAgain(); });
    expect(statusReads).toBe(2);
    expect(notifications).toBe(1);
    expect(presenter.getCurrent().accountLabel).toBe('Work account');
    await act(async () => { presenter.getCurrent().reportTerminalUrl({ kind: 'auth', url: 'https://provider.example/first' }); });
    expect(notifications).toBe(2);
    expect(presenter.getCurrent().authUrl).toBe('https://provider.example/first');
    await act(async () => { presenter.getCurrent().reportTerminalUrl({ kind: 'auth', url: 'https://provider.example/first' }); });
    expect(notifications).toBe(2);
    await act(async () => { presenter.getCurrent().reportTerminalUrl({ kind: 'auth', url: 'https://provider.example/second' }); });
    expect(notifications).toBe(3);
    expect(presenter.getCurrent().authUrl).toBe('https://provider.example/second');
    signedIn = true;
    await act(async () => {
      await Promise.all([
        presenter.getCurrent().reportTerminalExit('equal-polls-login'),
        presenter.getCurrent().reportTerminalExit('equal-polls-login'),
      ]);
    });
    expect(statusReads).toBe(3);
    expect(notifications).toBe(4);
    expect(presenter.getCurrent().state.phase).toBe('signedIn');
    await act(async () => { presenter.getCurrent().reportTerminalFailure('terminal_stream_unavailable'); });
    expect(notifications).toBe(5);
    expect(presenter.getCurrent().failure).toBe('terminal_stream_unavailable');
    await act(async () => { presenter.getCurrent().reportTerminalFailure('terminal_stream_closed'); });
    expect(notifications).toBe(6);
    expect(presenter.getCurrent().failure).toBe('terminal_stream_closed');
    await presenter.unmount();
  });
  it('requires verified sign-in after a terminal exits and keeps the terminal available to restart', async () => {
    vi.useFakeTimers();
    let signedIn = false;
    boundary.rpc.mockImplementation(async ({ method }: { method: string }) => {
      if (method === 'daemon.agents.signIn.prepare') return { method: 'native', launch: { kind: 'agent_login', agentId: 'codex' } };
      if (method === 'daemon.terminal.ensure') return { ok: true, terminalId: 'unverified-login', reused: false };
      if (method === 'daemon.agents.signIn.status') return { status: signedIn ? 'signedIn' : 'signedOut', accountLabel: null,
        checkedAt: Date.now(), nativeLogin: 'login_terminal', connectedServices: [] };
      throw new Error(`Unexpected fixture RPC ${method}`);
    });
    const presenter = await renderHook(() => useAgentSignIn({ serverId, machineId: 'unverified-login', agentId: 'codex' }));
    await act(async () => { await presenter.getCurrent().start(); });
    await act(async () => { await presenter.getCurrent().reportTerminalExit('unverified-login'); });
    expect(presenter.getCurrent()).toMatchObject({ phase: 'failed', failure: 'agent_login_not_confirmed', terminalId: 'unverified-login' });
    await act(async () => { await presenter.getCurrent().checkAgain(); });
    expect(presenter.getCurrent()).toMatchObject({ phase: 'failed', failure: 'agent_login_not_confirmed', terminalId: 'unverified-login' });
    await act(async () => { presenter.getCurrent().reportTerminalFailure('terminal_stream_unavailable'); });
    expect(presenter.getCurrent()).toMatchObject({ phase: 'failed', failure: 'terminal_stream_unavailable', terminalId: 'unverified-login' });
    const statusReads = boundary.rpc.mock.calls.filter(([request]) => request.method === 'daemon.agents.signIn.status').length;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(boundary.rpc.mock.calls.filter(([request]) => request.method === 'daemon.agents.signIn.status')).toHaveLength(statusReads);
    signedIn = true;
    await act(async () => { await presenter.getCurrent().checkAgain(); });
    expect(presenter.getCurrent()).toMatchObject({ phase: 'signedIn', failure: null });
    await presenter.unmount();
  });
  it('uses the daemon terminal on web, shares auth URLs across presenters and keeps state across remounts', async () => {
    vi.useFakeTimers(); boundary.signedIn = false; boundary.cursor = 0;
    boundary.rpc.mockImplementation(async ({ method, payload }: { method: string; payload: { cursor?: number } }) => {
      if (method === 'daemon.agents.signIn.prepare') return { method: 'native', launch: { kind: 'agent_login', agentId: 'codex' } };
      if (method === 'daemon.agents.signIn.status') return { status: boundary.signedIn ? 'signedIn' : 'signedOut',
        accountLabel: null, checkedAt: Date.now(), nativeLogin: 'login_terminal', connectedServices: [] };
      if (method === 'daemon.terminal.close') return { ok: true };
      if (method === 'daemon.terminal.ensure') return { ok: true, terminalId: 'fixture-terminal', reused: false };
      if (method === 'daemon.terminal.list') return { ok: true, terminals: [{ terminalId: 'fixture-terminal', terminalKey: 'provider-login:fixture-machine:codex', cwd: '/fixture', ended: false, exit: null }] };
      throw new Error(`Unexpected fixture RPC ${method}`);
    });
    const target = { serverId, machineId: 'fixture-machine', agentId: 'codex' };
    const first = await renderHook(() => useAgentSignIn(target));
    const second = await renderHook(() => useAgentSignIn(target));
    await act(async () => { await first.getCurrent().start(); });
    expect(first.getCurrent().state.phase).toBe('waiting');
    await act(async () => {
      first.getCurrent().reportTerminalUrl({ kind: 'generic', url: 'https://example.invalid/not-auth' });
      first.getCurrent().reportTerminalUrl({ kind: 'auth', url: 'https://example.invalid/auth' });
    });
    expect(second.getCurrent().authUrl).toBe('https://example.invalid/auth');
    const startedAt = first.getCurrent().startedAtMs;
    await first.unmount(); await second.unmount();
    const remounted = await renderHook(() => useAgentSignIn(target));
    expect(remounted.getCurrent().startedAtMs).toBe(startedAt);
    expect(remounted.getCurrent().state.phase).toBe('waiting');
    boundary.signedIn = true;
    await act(async () => { await remounted.getCurrent().reportTerminalExit('fixture-terminal'); });
    expect(remounted.getCurrent().phase).toBe('signedIn');
    expect(remounted.getCurrent().terminalId).toBe('fixture-terminal');
    expect(boundary.rpc.mock.calls.map(([request]) => request.method)).not.toContain('daemon.terminal.streamRead');
    await act(async () => { await remounted.getCurrent().cancel(); });
    expect(remounted.getCurrent().phase).toBe('idle');
    await remounted.unmount();
  });

  it('shares Action restart and cancel with mounted custody and refuses a stale acquired identity', async () => {
    vi.useFakeTimers();
    let process: string | null = null;
    let nextProcess = 'first-login';
    const closed: string[] = [];
    const prepared: Array<{ launchId?: string; method?: string }> = [];
    boundary.rpc.mockImplementation(async ({ method, payload }: { method: string; payload: { terminalId?: string; launchId?: string; method?: string } }) => {
      if (method === 'daemon.agents.signIn.prepare') {
        prepared.push(payload);
        return { method: 'native', launch: { kind: 'agent_login', agentId: 'codex', launchId: payload.launchId } };
      }
      if (method === 'daemon.terminal.ensure') {
        const reused = process !== null;
        process ??= nextProcess;
        return { ok: true, terminalId: process, reused };
      }
      if (method === 'daemon.terminal.list') return { ok: true, terminals: [{ terminalId: process, terminalKey: 'provider-login:action-lifecycle:codex', cwd: '/fixture', ended: false, exit: null }] };
      if (method === 'daemon.terminal.close') { closed.push(payload.terminalId!); process = null; nextProcess = 'second-login'; return { ok: true }; }
      throw new Error(method);
    });
    const target = { serverId, machineId: 'action-lifecycle', agentId: 'codex' };
    const presenter = await renderHook(() => useAgentSignIn(target));
    await act(async () => { await presenter.getCurrent().start('device_code'); });
    const account = await renderHook(() => useServerCredentialAccountScopeBinding(serverId));
    const lifetime = account.getCurrent().binding!;
    await act(async () => { expect(await executeAgentSignInLifecycle({ ...target, lifetime }, 'restart', 'first-login')).toMatchObject({ terminalId: 'second-login' }); });
    expect(presenter.getCurrent()).toMatchObject({ phase: 'waiting', terminalId: 'second-login' });
    expect(prepared).toEqual([0, 1].map(() => ({ agentId: 'codex', method: 'native', launchId: 'device_code' })));
    await act(async () => { expect(await executeAgentSignInLifecycle({ ...target, lifetime }, 'cancel', 'first-login')).toMatchObject({ ok: false, errorCode: 'sign_in_terminal_changed' }); });
    expect(presenter.getCurrent().phase).toBe('waiting');
    expect(closed).toEqual(['first-login']);
    await act(async () => { expect(await executeAgentSignInLifecycle({ ...target, lifetime }, 'cancel', 'second-login')).toEqual({ ok: true }); });
    expect(presenter.getCurrent()).toMatchObject({ phase: 'idle', terminalId: null });
    await account.unmount();
    expect(await executeAgentSignInLifecycle({ ...target, lifetime }, 'restart', 'second-login')).toMatchObject({ ok: false });
    expect(closed).toEqual(['first-login', 'second-login']);
    await presenter.unmount();
  });

  it.each(['declined', 'unsupported'] as const)(
    'keeps the original terminal visible and cancellable when Restart is %s', async (outcome) => {
      const target = { serverId, machineId: 'restart-' + outcome, agentId: 'codex' };
      const terminalKey = 'provider-login:' + target.machineId + ':codex';
      const originalId = 'running-login';
      const review = createDeferred<boolean>();
      const reviewReached = createDeferred<void>();
      let starting = true;
      let running = false;
      const closed: string[] = [];
      boundary.rpc.mockImplementation(async ({ method, payload }: { method: string; payload: { terminalId: string } }) => {
        if (method === 'daemon.agents.signIn.prepare') return outcome === 'unsupported' && !starting
          ? { ok: false, errorCode: 'agent_login_unsupported', error: 'Login is unsupported' }
          : { method: 'native', launch: { kind: 'agent_login', agentId: target.agentId } };
        if (method === 'daemon.terminal.ensure') {
          const reused = running;
          running = true;
          return { ok: true, terminalId: originalId, reused };
        }
        if (method === 'daemon.terminal.list') return { ok: true, terminals: running
          ? [{ terminalId: originalId, terminalKey, cwd: '/fixture', ended: false, exit: null }] : [] };
        if (method === 'daemon.terminal.close') {
          closed.push(payload.terminalId);
          running = false;
          return { ok: true };
        }
        return { status: 'signedOut', checkedAt: 1, nativeLogin: 'login_terminal', connectedServices: [] };
      });
      const presenter = await renderHook(() => useAgentSignIn(target, { reviewNativeSignInLaunch: async () => {
        if (starting) return true;
        reviewReached.resolve();
        return review.promise;
      } }));
      try {
        await act(async () => { await presenter.getCurrent().start(); });
        starting = false;
        if (outcome === 'declined') {
          let restart!: ReturnType<ReturnType<typeof useAgentSignIn>['restart']>;
          await act(async () => {
            restart = presenter.getCurrent().restart();
            await reviewReached.promise;
          });
          const duringReview = presenter.getCurrent();
          const stillRunning = running;
          await act(async () => {
            review.resolve(false);
            await restart;
          });
          expect(duringReview).toMatchObject({ phase: 'waiting', terminalId: originalId });
          expect(stillRunning).toBe(true);
        } else {
          await act(async () => {
            await expect(presenter.getCurrent().restart()).resolves.toMatchObject({ ok: false, errorCode: 'agent_login_unsupported' });
          });
        }
        expect(presenter.getCurrent()).toMatchObject({
          terminalId: originalId,
          failure: outcome === 'unsupported' ? 'agent_login_unsupported' : null,
        });
        expect(running).toBe(true);
        if (outcome === 'unsupported') {
          await act(async () => { await presenter.getCurrent().checkAgain(); });
          expect(presenter.getCurrent()).toMatchObject({ phase: 'waiting', terminalId: originalId, failure: null });
          await act(async () => { await presenter.getCurrent().restart(); });
          expect(presenter.getCurrent().failure).toBe('agent_login_unsupported');
        }
        expect(closed).toEqual([]);
        await act(async () => { await presenter.getCurrent().cancel(); });
        expect(presenter.getCurrent()).toMatchObject({ phase: 'idle', terminalId: null });
        expect(closed).toEqual([originalId]);
        expect(running).toBe(false);
      } finally { await presenter.unmount(); }
    },
  );

  it('starts the device-code login in place of an ordinary one that is still waiting, and only then', async () => {
    let opened = 0;
    let open: string | null = null;
    const closed: string[] = [];
    const launches: unknown[] = [];
    boundary.rpc.mockImplementation(async ({ method, payload }: { method: string; payload: { terminalId?: string; launchId?: string } }) => {
      if (method === 'daemon.agents.signIn.prepare') {
        launches.push(payload.launchId);
        return { method: 'native', launch: { kind: 'agent_login', agentId: 'codex', ...(payload.launchId ? { launchId: payload.launchId } : {}) } };
      }
      // The daemon keeps one terminal per agent and hands back the open one, whichever login runs in it.
      if (method === 'daemon.terminal.ensure') {
        const reused = open !== null;
        open ??= `login-${++opened}`;
        return { ok: true, terminalId: open, reused };
      }
      if (method === 'daemon.terminal.close') { closed.push(payload.terminalId!); open = null; return { ok: true }; }
      return { status: 'signedOut', accountLabel: null, checkedAt: Date.now(), nativeLogin: 'login_terminal', connectedServices: [] };
    });
    const presenter = await renderHook(() => useAgentSignIn({ serverId, machineId: 'launch-switch', agentId: 'codex' }));
    try {
      await act(async () => { await presenter.getCurrent().start(); });
      expect(presenter.getCurrent()).toMatchObject({ phase: 'waiting', terminalId: 'login-1' });
      expect(presenter.getCurrent().state.launchId).toBeUndefined();
      // Saying no to the new login leaves the one that waits as it was.
      const account = await renderHook(() => useServerCredentialAccountScopeBinding(serverId));
      const target = { serverId, machineId: 'launch-switch', agentId: 'codex', lifetime: account.getCurrent().binding! };
      await act(async () => {
        expect(await executeAgentSignInLifecycle({ ...target, launchId: 'device_code', reviewNativeSignInLaunch: async () => false }, 'start'))
          .toMatchObject({ ok: false, errorCode: 'approval_canceled' });
      });
      await account.unmount();
      expect(presenter.getCurrent()).toMatchObject({ phase: 'waiting', terminalId: 'login-1' });
      expect(presenter.getCurrent().state.launchId).toBeUndefined();
      expect(closed).toEqual([]);
      launches.length = 0;
      await act(async () => { await presenter.getCurrent().start('device_code'); });
      expect(presenter.getCurrent()).toMatchObject({ phase: 'waiting', terminalId: 'login-2', state: { launchId: 'device_code' } });
      await act(async () => { await presenter.getCurrent().start('device_code'); });
      expect(presenter.getCurrent()).toMatchObject({ phase: 'waiting', terminalId: 'login-2' });
      expect([closed, launches]).toEqual([['login-1'], ['device_code']]);
    } finally { await presenter.unmount(); }
  });
  it('closes a sign-in another device already replaced', async () => {
    const closed: string[] = [];
    boundary.rpc.mockImplementation(async ({ method, payload }: { method: string; payload: { terminalId?: string } }) => {
      if (method === 'daemon.agents.signIn.prepare') return { method: 'native', launch: { kind: 'agent_login', agentId: 'codex' } };
      if (method === 'daemon.terminal.ensure') return { ok: true, terminalId: 'replaced-login', reused: false };
      // The other device's login runs under the same key now.
      if (method === 'daemon.terminal.list') return { ok: true, terminals: [{ terminalId: 'other-device-login',
        terminalKey: 'provider-login:replaced-elsewhere:codex', cwd: '/fixture', ended: false, exit: null }] };
      if (method === 'daemon.terminal.close') { closed.push(payload.terminalId!); return { ok: true }; }
      return { status: 'signedOut', accountLabel: null, checkedAt: Date.now(), nativeLogin: 'login_terminal', connectedServices: [] };
    });
    const presenter = await renderHook(() => useAgentSignIn({ serverId, machineId: 'replaced-elsewhere', agentId: 'codex' }));
    try {
      await act(async () => { await presenter.getCurrent().start(); });
      expect(presenter.getCurrent()).toMatchObject({ phase: 'waiting', terminalId: 'replaced-login' });
      await act(async () => { expect(await presenter.getCurrent().cancel()).toMatchObject({ ok: true }); });
      expect(presenter.getCurrent()).toMatchObject({ phase: 'idle', terminalId: null });
      expect(closed).toEqual([]);
    } finally { await presenter.unmount(); }
  });
  it('keeps acquired custody visible after cleanup transport fails and lets Cancel retry', async () => {
    vi.useFakeTimers();
    let disconnected = true;
    boundary.rpc.mockImplementation(async ({ method }: { method: string }) => {
      if (method === 'daemon.agents.signIn.prepare') return { method: 'native', launch: { kind: 'agent_login', agentId: 'codex' } };
      if (method === 'daemon.terminal.ensure') return { ok: true, terminalId: 'retained-login', reused: false };
      if (method === 'daemon.terminal.list') return { ok: true, terminals: [{ terminalId: 'retained-login', terminalKey: 'provider-login:cleanup-retry:codex', cwd: '/fixture', ended: false, exit: null }] };
      if (method === 'daemon.terminal.close') { if (disconnected) throw new Error('transport_disconnected'); return { ok: true }; }
      throw new Error(method);
    });
    const presenter = await renderHook(() => useAgentSignIn({ serverId, machineId: 'cleanup-retry', agentId: 'codex' }));
    await act(async () => { await presenter.getCurrent().start(); });
    await act(async () => { await expect(presenter.getCurrent().cancel()).resolves.toMatchObject({ ok: false }); });
    expect(presenter.getCurrent()).toMatchObject({ phase: 'failed', terminalId: 'retained-login', failure: 'transport_disconnected' });
    disconnected = false;
    await act(async () => { await presenter.getCurrent().cancel(); });
    expect(presenter.getCurrent()).toMatchObject({ phase: 'idle', terminalId: null });
    await presenter.unmount();
  });

  it('retains a late acquisition when Cancel cleanup fails and retries its exact process', async () => {
    vi.useFakeTimers();
    const ensure = createDeferred<DaemonTerminalEnsureResponse>();
    let disconnected = true;
    boundary.rpc.mockImplementation(async ({ method }: { method: string }) => {
      if (method === 'daemon.agents.signIn.prepare') return { method: 'native', launch: { kind: 'agent_login', agentId: 'codex' } };
      if (method === 'daemon.terminal.ensure') return ensure.promise;
      if (method === 'daemon.terminal.list') return { ok: true, terminals: [{ terminalId: 'late-retained-login', terminalKey: 'provider-login:late-cleanup-retry:codex', cwd: '/fixture', ended: false, exit: null }] };
      if (method === 'daemon.terminal.close') { if (disconnected) throw new Error('late_cleanup_disconnected'); return { ok: true }; }
      throw new Error(method);
    });
    const presenter = await renderHook(() => useAgentSignIn({ serverId, machineId: 'late-cleanup-retry', agentId: 'codex' }));
    let started!: Promise<unknown>;
    await act(async () => { started = presenter.getCurrent().start().catch((error: unknown) => error); });
    await act(async () => {
      const cancelled = presenter.getCurrent().cancel();
      ensure.resolve({ ok: true, terminalId: 'late-retained-login', reused: false });
      await expect(cancelled).resolves.toMatchObject({ ok: false });
      await started;
    });
    expect(presenter.getCurrent()).toMatchObject({ phase: 'failed', terminalId: 'late-retained-login', failure: 'late_cleanup_disconnected' });
    disconnected = false;
    await act(async () => { await presenter.getCurrent().cancel(); });
    expect(presenter.getCurrent()).toMatchObject({ phase: 'idle', terminalId: null });
    await presenter.unmount();
  });

  it('returns a cached snapshot without looping when the requested targets contain duplicates (D5-1)', async () => {
    const presenter = await renderHook(() => useMachineAgentSignInSessions({
      serverId,
      machineId: 'dup-agent-ids',
      agents: [{ agentId: 'claude' }, { agentId: 'customAcp' }, { agentId: 'customAcp' }],
    }));
    const snapshot = presenter.getCurrent();
    expect(snapshot.size).toBe(2);
    expect(snapshot.has('claude')).toBe(true);
    expect(snapshot.has('customAcp')).toBe(true);
    await presenter.unmount();
  });
});
