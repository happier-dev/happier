import { createDeferred, createModalModuleMock, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { ExternalSessionTakeoverDialogResult } from '@/components/sessions/external/takeover/showExternalSessionTakeoverDialog';
import type { IModal } from '@/modal';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const modal = createModalModuleMock();
const modalAlertSpy = modal.spies.alert;
const takeoverDialog = modal.spies.show;
const TARGET_DIRECTORY = '/local/selected/workspace';
const TARGET_HOME_DIRECTORY = '/Users/tester';
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

vi.mock('@/modal', () => modal.module);

function answerTakeoverDialog(
  config: Parameters<IModal['show']>[0],
  result: ExternalSessionTakeoverDialogResult,
): string {
  expect(config.chrome?.testID).toBe('direct-session-takeover-dialog');
  const choose = config.props?.onResolve;
  if (typeof choose !== 'function') throw new Error('Expected the mounted takeover chooser');
  choose(result);
  return 'takeover-dialog';
}

function chooseTakeoverOnce(result: ExternalSessionTakeoverDialogResult) {
  takeoverDialog.mockImplementationOnce(config => answerTakeoverDialog(config, result));
}

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string) => key,
    });
});
const requests = installSessionActionRpcBoundary(() => {
  throw new Error('Invalidated takeover intent reached the Machine');
});

await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { useExternalSessionTakeover } = await import('./useExternalSessionTakeover');

type HookValue = ReturnType<typeof import('./useExternalSessionTakeover')['useExternalSessionTakeover']>;
type TakeoverRuntime = Parameters<typeof import('./useExternalSessionTakeover')['useExternalSessionTakeover']>[0]['externalSessionRuntime'];
/** Conversations begun outside Happier unless a case says otherwise. */
type ExternalSessionRuntimeLike = Omit<TakeoverRuntime, 'takeoverRequired'> & Partial<Pick<TakeoverRuntime, 'takeoverRequired'>>;

async function renderHarness(
  externalSessionRuntime: ExternalSessionRuntimeLike,
  accountLifetime?: ServerAccountScopeLifetime | null,
): Promise<{
  getCurrent: () => HookValue;
  rerender: (runtime: ExternalSessionRuntimeLike) => Promise<void>;
  rerenderWithoutPassiveEffects: (runtime: ExternalSessionRuntimeLike) => void;
  unmount: () => Promise<void>;
}> {
  const hook = await renderHook(
    (runtime: ExternalSessionRuntimeLike) =>
      useExternalSessionTakeover({
        sessionId: 's1',
        accountLifetime,
        hasWriteAccess: true,
        externalSessionRuntime: { takeoverRequired: true, ...runtime },
        directorySuggestion: { directory: TARGET_HOME_DIRECTORY, machineHomeDir: TARGET_HOME_DIRECTORY, isConversationDirectory: false },
        targetMachinePlatform: 'darwin',
      }),
    {
      initialProps: externalSessionRuntime,
    },
  );
  return {
    getCurrent: hook.getCurrent,
    rerender: async (runtime) => {
      await hook.rerender(runtime);
    },
    rerenderWithoutPassiveEffects: (runtime) => {
      const hookHarness = hook.tree.root;
      if (typeof hookHarness.type !== 'function') {
        throw new Error('Expected the testkit hook harness root');
      }
      const tree = hook.tree as typeof hook.tree & {
        unstable_flushSync: (callback: () => void) => void;
      };
      tree.unstable_flushSync(() => {
        tree.update(React.createElement(
          hookHarness.type,
          { hookProps: runtime },
        ));
      });
    },
    unmount: hook.unmount,
  };
}

describe('useExternalSessionTakeover', () => {
  const externalSessionLink: NonNullable<ExternalSessionRuntimeLike['externalSessionLink']> = {
    v: 1,
    agentId: 'codex',
    machineId: 'machine-1',
    remoteSessionId: 'vendor-session-1',
    source: { kind: 'codexHome', home: 'user' },
    linkedAtMs: 1_000,
    qualifiedIdentity: {
      v: 1,
      agent: { pluginId: 'happier.codex', localId: 'codex' },
      source: { kind: 'codexHome', contractVersion: 1 },
    },
  };
  const status: NonNullable<ExternalSessionRuntimeLike['status']> = {
    ok: true,
    machineOnline: true,
    runnerActive: false,
    activity: 'running',
    canTakeOverDirect: true,
    canTakeOverPersist: true,
    canForceStop: false,
  };

  let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

  beforeEach(async () => {
    await homes.reset();
    requests.length = 0;
    takeoverDialog.mockReset().mockImplementation(config => answerTakeoverDialog(config, { action: null }));
    modalAlertSpy.mockClear();

    const serverUrl = 'https://takeover-preflight.test';
    const accountId = 'takeover-account';
    await homes.addHome({ name: 'Takeover Home', serverUrl, accountId });
    connection = await restoreServerAccountForTest({ serverUrl, accountId, request: homes.request });
    installHomeGovernanceBoundaries(homes);
    storage.getState().activateProfileScope({ serverId: connection.serverId, accountId });
  });

  afterEach(async () => {
    standardCleanup();
    await connection?.dispose();
    connection = undefined;
  });

  it('does not fall back to the focused Account when the owning session lifetime is unavailable', async () => {
    chooseTakeoverOnce({ action: 'direct', targetDirectory: TARGET_DIRECTORY });
    const harness = await renderHarness({ externalSessionLink, status, refreshNow: async () => status, sessionServerId: 'server-owned' }, null);
    let accepted = true;
    await act(async () => {
      accepted = await harness.getCurrent().requestTakeoverPreflight();
    });
    expect(accepted).toBe(false);
    expect(requests).toHaveLength(0);
    await harness.unmount();
  });

  it('fails persisted takeover before RPC when the public link identity is incomplete', async () => {
    chooseTakeoverOnce({ action: 'persisted', targetDirectory: TARGET_DIRECTORY });
    const refreshNow = vi.fn(async () => status);
    const harness = await renderHarness({
      externalSessionLink: {
        ...externalSessionLink,
        qualifiedIdentity: undefined,
      },
      status,
      refreshNow,
      sessionServerId: 'server-runtime',
    });

    let ready = true;
    await act(async () => {
      ready = await harness.getCurrent().requestTakeoverPreflight();
    });

    expect(ready).toBe(false);
    expect(modalAlertSpy).toHaveBeenCalledWith(
      'common.error',
      'chatFooter.externalSessionStatusUnavailable',
    );
    await harness.unmount();
  });

  it('re-checks direct-session status before manual takeover when the cached source was online', async () => {
    const refreshNow = vi.fn(async () => ({
      ...status,
      machineOnline: false,
    }));
    const harness = await renderHarness({ externalSessionLink, status, refreshNow, sessionServerId: 'server-owned' });

    let ready = true;
    await act(async () => {
      ready = await harness.getCurrent().requestTakeoverPreflight();
    });

    expect(ready).toBe(false);
    expect(refreshNow).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(0);
    expect(modalAlertSpy).toHaveBeenCalledWith('common.error', 'chatFooter.externalSessionMachineOffline');
    await harness.unmount();
  });

  it('offers persisted takeover when the daemon activation fence admits it', async () => {
    const refreshNow = vi.fn(async () => ({
      ...status,
      canTakeOverDirect: false,
      canTakeOverPersist: true,
    }));
    const harness = await renderHarness({ externalSessionLink, status: null, refreshNow, sessionServerId: 'server-owned' });

    await act(async () => {
      await harness.getCurrent().requestTakeoverPreflight();
    });

    expect(refreshNow).toHaveBeenCalledTimes(1);
    expect(refreshNow).toHaveBeenCalledWith();
    expect(takeoverDialog).toHaveBeenCalledWith(expect.objectContaining({
      props: expect.objectContaining({
          canTakeOverDirect: false,
          canTakeOverPersist: true,
          target: {
            machineId: 'machine-1',
            machineHomeDir: TARGET_HOME_DIRECTORY,
            initialDirectory: TARGET_HOME_DIRECTORY,
            machinePlatform: 'darwin',
            serverId: 'server-owned',
          },
      }),
    }));
    expect(modalAlertSpy).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
    await harness.unmount();
  });

  it('fails the explicit footer preflight closed with a blocking reason when quiescence is unverified', async () => {
    const refreshNow = vi.fn(async () => ({
      ...status,
      canTakeOverDirect: false,
      canTakeOverPersist: false,
    }));
    const harness = await renderHarness({ externalSessionLink, status: null, refreshNow, sessionServerId: 'server-owned' });

    await act(async () => {
      await harness.getCurrent().requestTakeoverPreflight();
    });

    expect(takeoverDialog).not.toHaveBeenCalled();
    expect(modalAlertSpy).toHaveBeenCalledWith(
      'common.error',
      'chatFooter.externalSessionTakeoverBlocked',
    );
    expect(requests).toHaveLength(0);
    await harness.unmount();
  });

  it.each([false, true])('opens the converted Session only if the import sheet accepts it (cancelled: %s)', async cancelled => {
    const harness = await renderHarness({
      externalSessionLink, status: null, refreshNow: async () => null, sessionServerId: 'server-owned',
    });
    const targetAgent = { pluginId: 'happier.agent.kilo', localId: 'kilo' };
    const dialog = createDeferred<Parameters<IModal['show']>[0]>();
    takeoverDialog.mockImplementationOnce(config => { dialog.resolve(config); return 'native-import'; });
    const conversion = createDeferred<{ sessionId: string }>();
    const execute = vi.fn(() => conversion.promise);
    const openSession = vi.fn();
    const nativeImport = { targets: [{ agent: targetAgent, title: 'Target Agent' }], execute, openSession };
    let preflight: Promise<boolean> | undefined;
    act(() => {
      preflight = harness.getCurrent().requestTakeoverPreflight({ nativeImport });
    });
    const config = await dialog.promise;
    const Sheet = config.component;
    const screen = await renderScreen(<Sheet {...config.props} onClose={() => config.onRequestClose?.()} />);
    try {
      await screen.pressByTestIdAsync('direct-session-takeover-dialog-primary');
      expect(execute).toHaveBeenCalledWith({ agent: targetAgent, title: 'Target Agent' });
      if (cancelled) {
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-cancel');
        await expect(preflight).resolves.toBe(false);
      }
      await act(async () => { conversion.resolve({ sessionId: 'converted-session' }); });
      expect(openSession.mock.calls).toEqual(cancelled ? [] : [['converted-session']]);
      await expect(preflight).resolves.toBe(false);
    } finally {
      await act(async () => { config.onRequestClose?.(); });
      await screen.unmount();
      await harness.unmount();
    }
  });

  it('keeps importing available with a reason when the latest Machine status cannot continue linked', async () => {
    const unavailable = { ...status, canTakeOverDirect: false, canTakeOverPersist: false };
    const harness = await renderHarness({
      externalSessionLink, status, refreshNow: async () => unavailable, sessionServerId: 'server-owned',
    });
    const targetAgent = { pluginId: 'happier.agent.codex', localId: 'codex' };
    const importOnly = vi.fn();
    const nativeImport = { targets: [{ agent: targetAgent, title: 'Codex' }], execute: vi.fn(async () => null), openSession: vi.fn() };
    chooseTakeoverOnce({ action: 'import' });

    await act(async () => {
      await harness.getCurrent().requestTakeoverPreflight({
        importOnly, nativeImport,
      });
    });

    expect(takeoverDialog).toHaveBeenCalledWith(expect.objectContaining({
      props: expect.objectContaining({
        canTakeOverDirect: false,
        directUnavailableReason: expect.any(String),
      }),
    }));
    expect(importOnly).toHaveBeenCalledWith();
    expect(nativeImport.execute).not.toHaveBeenCalled();
    expect(modalAlertSpy).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
    await harness.unmount();
  });

  it('shows verified-running process guidance and re-checks through the existing explicit refresh path', async () => {
    const refreshNow = vi.fn()
      .mockResolvedValueOnce({
        ...status,
        runnerActive: true,
        trustedPid: 12_345,
        canTakeOverDirect: false,
        canTakeOverPersist: false,
      })
      .mockResolvedValueOnce({
        ...status,
        runnerActive: false,
        trustedPid: null,
        canTakeOverDirect: false,
        canTakeOverPersist: true,
      });
    chooseTakeoverOnce({ action: 'recheck' });
    const harness = await renderHarness({
      externalSessionLink,
      status: null,
      refreshNow,
      sessionServerId: 'server-owned',
    });

    await act(async () => {
      await harness.getCurrent().requestTakeoverPreflight();
    });

    expect(refreshNow).toHaveBeenCalledTimes(2);
    expect(refreshNow).toHaveBeenNthCalledWith(1);
    expect(refreshNow).toHaveBeenNthCalledWith(2);
    expect(takeoverDialog).toHaveBeenNthCalledWith(1, expect.objectContaining({
      props: expect.objectContaining({
          canTakeOverDirect: false,
          canTakeOverPersist: false,
          runningProcessPid: 12_345,
      }),
    }));
    expect(takeoverDialog).toHaveBeenNthCalledWith(2, expect.objectContaining({
      props: expect.objectContaining({
          canTakeOverDirect: false,
          canTakeOverPersist: true,
          target: {
            machineId: 'machine-1',
            machineHomeDir: TARGET_HOME_DIRECTORY,
            initialDirectory: TARGET_HOME_DIRECTORY,
            machinePlatform: 'darwin',
            serverId: 'server-owned',
          },
      }),
    }));
    expect(modalAlertSpy).not.toHaveBeenCalledWith(
      'common.error',
      'chatFooter.externalSessionAlreadyControlled',
    );
    await harness.unmount();
  });

  it('does not reuse prior takeover capabilities when the explicit refresh attempt fails', async () => {
    const refreshNow = vi.fn(async () => null);
    const harness = await renderHarness({ externalSessionLink, status, refreshNow, sessionServerId: 'server-owned' });

    await act(async () => {
      await harness.getCurrent().requestTakeoverPreflight();
    });

    expect(refreshNow).toHaveBeenCalledTimes(1);
    expect(takeoverDialog).not.toHaveBeenCalled();
    expect(modalAlertSpy).toHaveBeenCalledWith(
      'common.error',
      'chatFooter.externalSessionStatusUnavailable',
    );
    expect(requests).toHaveLength(0);
    await harness.unmount();
  });

  it('drops a confirmation if its Account retires while the dialog is open', async () => {
    const refreshNow = vi.fn(async () => status);
    takeoverDialog.mockImplementationOnce(config => {
      retireActiveServerAccountScopeLifetime();
      return answerTakeoverDialog(config, { action: 'direct', targetDirectory: TARGET_DIRECTORY });
    });
    const harness = await renderHarness({ externalSessionLink, status: null, refreshNow, sessionServerId: 'server-owned' });

    await act(async () => {
      await harness.getCurrent().requestTakeoverPreflight();
    });

    expect(refreshNow).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(0);
    expect(modalAlertSpy).not.toHaveBeenCalled();
    await harness.unmount();
  });

  it('drops a stale explicit preflight when the linked external session changes', async () => {
    const firstRefresh = createDeferred<NonNullable<ExternalSessionRuntimeLike['status']>>();
    const firstRuntime = {
      externalSessionLink,
      status: null,
      refreshNow: vi.fn(async () => await firstRefresh.promise),
      sessionServerId: 'server-owned',
    };
    const harness = await renderHarness(firstRuntime);
    let stalePreflight: Promise<boolean> | null = null;
    await act(async () => {
      stalePreflight = harness.getCurrent().requestTakeoverPreflight();
      await Promise.resolve();
    });

    await harness.rerender({
      ...firstRuntime,
      externalSessionLink: {
        ...externalSessionLink,
        remoteSessionId: 'vendor-session-2',
      },
      refreshNow: vi.fn(async () => status),
    });

    await act(async () => {
      firstRefresh.resolve(status);
      await stalePreflight;
    });

    expect(takeoverDialog).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
    await harness.unmount();
  });

  it('drops a stale explicit preflight when only canonical linkData changes', async () => {
    const firstRefresh = createDeferred<NonNullable<ExternalSessionRuntimeLike['status']>>();
    const firstRuntime = {
      externalSessionLink: {
        ...externalSessionLink,
        linkedAtMs: 1_000,
        qualifiedIdentity: {
          v: 1 as const,
          agent: { pluginId: 'happier.codex', localId: 'codex' },
          source: { kind: 'codexHome' as const, contractVersion: 1 as const },
        },
        linkData: { projectId: 'project-a' },
      },
      status: null,
      refreshNow: vi.fn(async () => await firstRefresh.promise),
      sessionServerId: 'server-owned',
    };
    const harness = await renderHarness(firstRuntime);
    let stalePreflight: Promise<boolean> | null = null;
    await act(async () => {
      stalePreflight = harness.getCurrent().requestTakeoverPreflight();
      await Promise.resolve();
    });

    await harness.rerender({
      ...firstRuntime,
      externalSessionLink: {
        ...firstRuntime.externalSessionLink,
        linkData: { projectId: 'project-b' },
      },
      refreshNow: vi.fn(async () => status),
    });

    await act(async () => {
      firstRefresh.resolve(status);
      await stalePreflight;
    });

    expect(takeoverDialog).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
    await harness.unmount();
  });

  it('does not admit send readiness when the exact external link changes before passive effects flush', async () => {
    const firstRefresh = createDeferred<NonNullable<ExternalSessionRuntimeLike['status']>>();
    const firstRuntime = {
      externalSessionLink: {
        ...externalSessionLink,
        linkedAtMs: 1_000,
        qualifiedIdentity: {
          v: 1 as const,
          agent: { pluginId: 'happier.codex', localId: 'codex' },
          source: { kind: 'codexHome' as const, contractVersion: 1 as const },
        },
        linkData: { projectId: 'project-a' },
      },
      status: null,
      refreshNow: vi.fn(async () => await firstRefresh.promise),
      sessionServerId: 'server-owned',
    };
    const harness = await renderHarness(firstRuntime);
    const readyForSend = harness.getCurrent().ensureReadyForSend();
    await act(async () => {
      await Promise.resolve();
    });

    // `act` flushes passive effects, which would miss the render-phase scope gap.
    const actEnvironment = (globalThis as typeof globalThis & {
      IS_REACT_ACT_ENVIRONMENT?: boolean;
    }).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as typeof globalThis & {
      IS_REACT_ACT_ENVIRONMENT?: boolean;
    }).IS_REACT_ACT_ENVIRONMENT = false;
    try {
      harness.rerenderWithoutPassiveEffects({
        ...firstRuntime,
        externalSessionLink: {
          ...firstRuntime.externalSessionLink,
          linkData: { projectId: 'project-b' },
        },
        refreshNow: vi.fn(async () => status),
      });
    } finally {
      (globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT?: boolean;
      }).IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    }

    firstRefresh.resolve({ ...status, runnerActive: true });
    await expect(readyForSend).resolves.toBe(false);

    expect(modalAlertSpy).not.toHaveBeenCalled();
    expect(takeoverDialog).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
    await harness.unmount();
  });

  it('suppresses a late terminal-auth rejection from a stale explicit preflight', async () => {
    const refresh = createDeferred<NonNullable<ExternalSessionRuntimeLike['status']>>();
    const firstRuntime = {
      externalSessionLink,
      status: null,
      refreshNow: vi.fn(async () => await refresh.promise),
      sessionServerId: 'server-owned',
    };
    const harness = await renderHarness(firstRuntime);

    let stalePreflight: Promise<boolean> | null = null;
    await act(async () => {
      stalePreflight = harness.getCurrent().requestTakeoverPreflight();
      await Promise.resolve();
    });
    await harness.rerender({
      ...firstRuntime,
      externalSessionLink: {
        ...externalSessionLink,
        remoteSessionId: 'vendor-session-2',
      },
      refreshNow: vi.fn(async () => status),
    });

    await act(async () => {
      refresh.reject({ kind: 'auth', canTryAgain: false });
      await expect(stalePreflight).resolves.toBe(false);
    });

    expect(modalAlertSpy).not.toHaveBeenCalled();
    expect(takeoverDialog).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
    await harness.unmount();
  });

  it('propagates a terminal-auth rejection from a current explicit preflight', async () => {
    const terminalAuthError = { kind: 'auth', canTryAgain: false };
    const harness = await renderHarness({
      externalSessionLink,
      status: null,
      refreshNow: vi.fn(async () => {
        throw terminalAuthError;
      }),
      sessionServerId: 'server-owned',
    });

    await act(async () => {
      await expect(harness.getCurrent().requestTakeoverPreflight()).rejects.toBe(terminalAuthError);
    });

    expect(modalAlertSpy).not.toHaveBeenCalled();
    expect(takeoverDialog).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
    await harness.unmount();
  });

  it('does not present takeover UI after an explicit preflight unmounts', async () => {
    const refresh = createDeferred<NonNullable<ExternalSessionRuntimeLike['status']>>();
    const harness = await renderHarness({
      externalSessionLink,
      status: null,
      refreshNow: vi.fn(async () => await refresh.promise),
      sessionServerId: 'server-owned',
    });
    let preflight: Promise<boolean> | null = null;
    await act(async () => {
      preflight = harness.getCurrent().requestTakeoverPreflight();
      await Promise.resolve();
    });

    await harness.unmount();
    await act(async () => {
      refresh.resolve(status);
      await preflight;
    });

    expect(takeoverDialog).not.toHaveBeenCalled();
    expect(modalAlertSpy).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it('blocks a stale send-status failure without presenting an alert after unmount', async () => {
    const refresh = createDeferred<NonNullable<ExternalSessionRuntimeLike['status']>>();
    const harness = await renderHarness({
      externalSessionLink,
      status: null,
      refreshNow: vi.fn(async () => await refresh.promise),
      sessionServerId: 'server-owned',
    });

    const readyForSend = harness.getCurrent().ensureReadyForSend();
    await act(async () => {
      await Promise.resolve();
    });
    await harness.unmount();

    let ready = true;
    await act(async () => {
      refresh.reject(new Error('Failed to fetch'));
      ready = await readyForSend;
    });

    expect(ready).toBe(false);
    expect(modalAlertSpy).not.toHaveBeenCalled();
    expect(takeoverDialog).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it('suppresses a late terminal-auth rejection after the external link is replaced', async () => {
    const refresh = createDeferred<NonNullable<ExternalSessionRuntimeLike['status']>>();
    const firstRuntime = {
      externalSessionLink,
      status: null,
      refreshNow: vi.fn(async () => await refresh.promise),
      sessionServerId: 'server-owned',
    };
    const harness = await renderHarness(firstRuntime);

    const readyForSend = harness.getCurrent().ensureReadyForSend();
    await act(async () => {
      await Promise.resolve();
    });
    await harness.rerender({
      ...firstRuntime,
      externalSessionLink: {
        ...externalSessionLink,
        remoteSessionId: 'vendor-session-2',
      },
      refreshNow: vi.fn(async () => status),
    });

    await act(async () => {
      refresh.reject({ kind: 'auth', canTryAgain: false });
      await expect(readyForSend).resolves.toBe(false);
    });

    expect(modalAlertSpy).not.toHaveBeenCalled();
    expect(takeoverDialog).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
    await harness.unmount();
  });

  it('propagates a terminal-auth rejection while send scope is current', async () => {
    const terminalAuthError = { kind: 'auth', canTryAgain: false };
    const harness = await renderHarness({
      externalSessionLink,
      status: null,
      refreshNow: vi.fn(async () => {
        throw terminalAuthError;
      }),
      sessionServerId: 'server-owned',
    });

    await act(async () => {
      await expect(harness.getCurrent().ensureReadyForSend()).rejects.toBe(terminalAuthError);
    });

    expect(modalAlertSpy).not.toHaveBeenCalled();
    expect(takeoverDialog).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
    await harness.unmount();
  });

  it('does not admit a late successful send status refresh after unmount', async () => {
    const refresh = createDeferred<NonNullable<ExternalSessionRuntimeLike['status']>>();
    const harness = await renderHarness({
      externalSessionLink,
      status: null,
      refreshNow: vi.fn(async () => await refresh.promise),
      sessionServerId: 'server-owned',
    });

    const readyForSend = harness.getCurrent().ensureReadyForSend();
    await act(async () => {
      await Promise.resolve();
    });
    await harness.unmount();

    let ready = true;
    await act(async () => {
      refresh.resolve({ ...status, runnerActive: true });
      ready = await readyForSend;
    });

    expect(ready).toBe(false);
    expect(modalAlertSpy).not.toHaveBeenCalled();
    expect(takeoverDialog).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it('does not present takeover UI when a successful send status refresh belongs to a replaced link', async () => {
    const refresh = createDeferred<NonNullable<ExternalSessionRuntimeLike['status']>>();
    const firstRuntime = {
      externalSessionLink,
      status: null,
      refreshNow: vi.fn(async () => await refresh.promise),
      sessionServerId: 'server-owned',
    };
    const harness = await renderHarness(firstRuntime);

    const readyForSend = harness.getCurrent().ensureReadyForSend();
    await act(async () => {
      await Promise.resolve();
    });
    await harness.rerender({
      ...firstRuntime,
      externalSessionLink: {
        ...externalSessionLink,
        remoteSessionId: 'vendor-session-2',
      },
      refreshNow: vi.fn(async () => status),
    });

    let ready = true;
    await act(async () => {
      refresh.resolve(status);
      ready = await readyForSend;
    });

    expect(ready).toBe(false);
    expect(modalAlertSpy).not.toHaveBeenCalled();
    expect(takeoverDialog).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
    await harness.unmount();
  });

  it('does not start takeover when its dialog confirms a replaced link', async () => {
    const dialogOpened = createDeferred<Parameters<IModal['show']>[0]>();
    const refreshNow = vi.fn(async () => status);
    const firstRuntime = {
      externalSessionLink,
      status: null,
      refreshNow,
      sessionServerId: 'server-owned',
    };
    takeoverDialog.mockImplementationOnce(config => {
      dialogOpened.resolve(config);
      return 'takeover-dialog';
    });
    const harness = await renderHarness(firstRuntime);

    let readyForSend: Promise<boolean> | null = null;
    await act(async () => {
      readyForSend = harness.getCurrent().ensureReadyForSend();
      await dialogOpened.promise;
    });
    await harness.rerender({
      ...firstRuntime,
      externalSessionLink: {
        ...externalSessionLink,
        remoteSessionId: 'vendor-session-2',
      },
      refreshNow: vi.fn(async () => status),
    });

    if (!readyForSend) {
      throw new Error('The takeover dialog did not open');
    }
    const pendingReadyForSend = readyForSend;

    let ready = true;
    await act(async () => {
      answerTakeoverDialog(await dialogOpened.promise, { action: 'direct', targetDirectory: TARGET_DIRECTORY });
      ready = await pendingReadyForSend;
    });

    expect(ready).toBe(false);
    expect(refreshNow).toHaveBeenCalledTimes(1);
    expect(takeoverDialog).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(0);
    await harness.unmount();
  });

  it('re-checks direct-session status before prompting for send takeover when the cached source was online', async () => {
    const refreshNow = vi.fn(async () => ({
      ...status,
      runnerActive: true,
    }));
    const harness = await renderHarness({ externalSessionLink, status, refreshNow, sessionServerId: 'server-owned' });

    let ready = false;
    await act(async () => {
      ready = await harness.getCurrent().ensureReadyForSend();
    });

    expect(ready).toBe(false);
    expect(refreshNow).toHaveBeenCalledTimes(1);
    expect(takeoverDialog).toHaveBeenCalledWith(expect.objectContaining({
      props: expect.objectContaining({ runningProcessPid: null }),
    }));
    expect(requests).toHaveLength(0);
    await harness.unmount();
  });

  it.each([
    ['stopped', status],
    ['running, not recognized by its computer', { ...status, canTakeOverDirect: false, canTakeOverPersist: false }],
    ['not known', null],
  ] as const)('sends into a linked Session Happier itself ran without asking for takeover: %s', async (_label, current) => {
    const refreshNow = vi.fn(async () => current);
    const harness = await renderHarness({
      externalSessionLink, takeoverRequired: false, status: current, refreshNow, sessionServerId: 'server-owned',
    });

    let ready = false;
    await act(async () => {
      ready = await harness.getCurrent().ensureReadyForSend();
    });

    expect(ready).toBe(true);
    expect(refreshNow).not.toHaveBeenCalled();
    expect(takeoverDialog).not.toHaveBeenCalled();
    expect(modalAlertSpy).not.toHaveBeenCalled();
    await harness.unmount();
  });

  it('blocks send without requesting takeover when the direct-session status refresh has a transient connectivity failure', async () => {
    const refreshNow = vi.fn(async () => {
      throw new Error('Failed to fetch');
    });
    const harness = await renderHarness({ externalSessionLink, status, refreshNow, sessionServerId: 'server-owned' });

    let ready = false;
    await act(async () => {
      ready = await harness.getCurrent().ensureReadyForSend();
    });

    expect(ready).toBe(false);
    expect(refreshNow).toHaveBeenCalledTimes(1);
    expect(takeoverDialog).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
    expect(modalAlertSpy).toHaveBeenCalledWith(
      'common.error',
      'chatFooter.externalSessionStatusUnavailable',
    );
    await harness.unmount();
  });

  it('blocks send without reusing a stale status when the direct-session status refresh returns no status', async () => {
    const refreshNow = vi.fn(async () => null);
    const harness = await renderHarness({ externalSessionLink, status, refreshNow, sessionServerId: 'server-owned' });

    let ready = true;
    await act(async () => {
      ready = await harness.getCurrent().ensureReadyForSend();
    });

    expect(ready).toBe(false);
    expect(refreshNow).toHaveBeenCalledTimes(1);
    expect(takeoverDialog).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
    expect(modalAlertSpy).toHaveBeenCalledWith(
      'common.error',
      'chatFooter.externalSessionStatusUnavailable',
    );
    await harness.unmount();
  });

  it('never starts a takeover after the Account retires during the status read', async () => {
    const statusRead = createDeferred<NonNullable<ExternalSessionRuntimeLike['status']>>();
    const refreshNow = vi.fn(async () => await statusRead.promise);
    const harness = await renderHarness({
      externalSessionLink,
      status: null,
      refreshNow,
      sessionServerId: 'server-owned',
    });

    let ready = true;
    await act(async () => {
      const pending = harness.getCurrent().requestTakeoverPreflight();
      await Promise.resolve();
      retireActiveServerAccountScopeLifetime();
      statusRead.resolve(status);
      ready = await pending;
    });

    expect(ready).toBe(false);
    expect(requests).toHaveLength(0);
    expect(modalAlertSpy).not.toHaveBeenCalled();
    await harness.unmount();
  });

  it('never prompts for send takeover after the Account retires during the status read', async () => {
    const statusRead = createDeferred<NonNullable<ExternalSessionRuntimeLike['status']>>();
    const refreshNow = vi.fn(async () => await statusRead.promise);
    const harness = await renderHarness({
      externalSessionLink,
      status: null,
      refreshNow,
      sessionServerId: 'server-owned',
    });

    let ready = true;
    await act(async () => {
      const pending = harness.getCurrent().ensureReadyForSend();
      await Promise.resolve();
      retireActiveServerAccountScopeLifetime();
      statusRead.resolve(status);
      ready = await pending;
    });

    expect(ready).toBe(false);
    expect(takeoverDialog).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
    expect(modalAlertSpy).not.toHaveBeenCalled();
    await harness.unmount();
  });

});
