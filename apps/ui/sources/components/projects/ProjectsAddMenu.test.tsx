import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import type { ProjectsTreeProject } from './projectsTreeRows';
import type { AddProjectFromRemoteWorkspaceInput } from './useAddProjectFromRemoteWorkspace';
import { readPageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import type { SystemTaskBridgeListenerSet } from '@/components/systemTasks/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({});
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(
    importOriginal,
  ),
);

const attachableStateMock = vi.hoisted(() => ({
  current: { kind: 'loading' } as any,
}));
const executeHostAction = vi.hoisted(() => vi.fn());
vi.mock('@/sync/ops/actions/defaultActionExecutor', () => ({
  createDefaultActionExecutor: () => ({ execute: executeHostAction }),
}));

const taskBridge = vi.hoisted(() => ({
  start: vi.fn(async () => 'setup-win'),
  cancel: vi.fn(async () => {}),
  respond: vi.fn(async () => {}),
  subscribe: vi.fn(async (_taskId: string, _listeners: SystemTaskBridgeListenerSet) => () => {}),
}));
vi.mock('@/components/systemTasks/createSystemTaskBridge', () => ({
  createSystemTaskBridge: () => taskBridge,
}));
vi.mock('@/modal', async () =>
  (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module,
);

vi.mock('@/components/settings/machines/managed/useAttachableRemoteWorkspaces', () => ({
  useAttachableRemoteWorkspaces: () => attachableStateMock.current,
}));

// The Home's answer: it allows managing remote hosts.
vi.mock('@/hooks/server/useFeatureEnabled', () => ({
  useFeatureEnabled: (featureId: string) => featureId === 'remoteHosts.management',
}));

afterEach(() => {
  attachableStateMock.current = { kind: 'loading' };
  vi.unstubAllGlobals();
  standardCleanup();
});

// Source graph loading belongs to suite setup, outside the interaction deadline.
const { ProjectsAddMenu } = await import('./ProjectsAddMenu');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');

describe('Projects column create action', () => {
  it('opens the same add menu from contextual New and releases it on unmount', async () => {
    const screen = await renderScreen(
      <ProjectsAddMenu testID="column-add" machines={[]} onAdd={async () => {}} onClone={() => {}} />,
    );
    expect(readPageCreateAction()?.testID).toBe('column-add');
    await act(async () => {
      readPageCreateAction()!.onPress();
      // DropdownMenu defers opening until the trigger interaction settles.
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    expect(screen.findAllByType(DropdownMenu)[0]!.props.open).toBe(true);
    // A page supplies its own trigger and claim through MainScreenHeader.
    await screen.update(
      <ProjectsAddMenu testID="column-add" machines={[]} onAdd={async () => {}} onClone={() => {}}
        renderTrigger={() => null} />,
    );
    expect(readPageCreateAction()).toBeNull();
    await screen.update(<ProjectsAddMenu testID="column-add" machines={[]} onAdd={async () => {}} />);
    expect(readPageCreateAction()).toBeNull();
    await screen.unmount();
    expect(readPageCreateAction()).toBeNull();
  });
});

const sessionFolder = (key: string, name: string): ProjectsTreeProject => ({
  key,
  name,
  checkouts: [
    {
      refId: key,
      machineId: 'm1',
      machineName: 'studio',
      label: name,
      path: `~/src/${name}`,
      attention: null,
    },
  ],
});

describe('ProjectsAddMenu "From your sessions" (owner 11-08)', () => {
  it('offers folders only a Session brought, built only once the menu opens, and adds one through the given owner', async () => {
    const read = vi.fn(() => [
      sessionFolder('newest', 'pricing'),
      sessionFolder('older', 'scratch'),
    ]);
    const onAdd = vi.fn();
    const screen = await renderScreen(
      <ProjectsAddMenu
        testID="add"
        machines={[]}
        onAdd={async () => {}}
        onClone={() => {}}
        fromSessions={{ read, onAdd }}
      />,
    );
    // Closed: nothing is built.
    expect(read).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('add');
    // The menu opens on its scheduled tick.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    const menu = () => screen.findAllByType(DropdownMenu)[0]!;
    const entry = menu().props.items.find(
      (item: { id: string }) => item.id === 'sessions',
    );
    expect(entry?.submenu?.search).toBe(true);
    // Newest first, each named like a tree row: the folder, then "Machine · path".
    expect(
      entry.submenu.items.map(
        (item: { id: string; title: string; subtitle?: string }) => [
          item.id,
          item.title,
          item.subtitle,
        ],
      ),
    ).toEqual([
      ['session:newest', 'pricing', 'studio · ~/src/pricing'],
      ['session:older', 'scratch', 'studio · ~/src/scratch'],
    ]);
    await act(async () => {
      menu().props.onSelect('session:older');
    });
    expect(onAdd).toHaveBeenCalledWith('older');
  });

  it('offers no "From your sessions" entry when its read finds nothing to add', async () => {
    const screen = await renderScreen(
      <ProjectsAddMenu
        testID="add"
        machines={[]}
        onAdd={async () => {}}
        onClone={() => {}}
        fromSessions={{ read: () => [], onAdd: () => {} }}
      />,
    );
    await screen.pressByTestIdAsync('add');
    expect(
      screen
        .findAllByType(DropdownMenu)[0]!
        .props.items.some((item: { id: string }) => item.id === 'sessions'),
    ).toBe(false);
  });
});

describe('ProjectsAddMenu "New app…" (plan 60 §5.1)', () => {
  it('leads with New app… above the ways to bring existing code, and opens the New app flow', async () => {
    const onNewApp = vi.fn();
    const screen = await renderScreen(
      <ProjectsAddMenu
        testID="add"
        machines={[{ id: 'm1', metadata: null } as never]}
        onAdd={async () => {}}
        onClone={() => {}}
        onNewApp={onNewApp}
      />,
    );
    await screen.pressByTestIdAsync('add');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    const menu = () => screen.findAllByType(DropdownMenu)[0]!;
    const ids = menu().props.items.map((item: { id: string }) => item.id);
    expect(ids[0]).toBe('newApp');
    expect(ids).toContain('clone');
    await act(async () => { menu().props.onSelect('newApp'); });
    expect(onNewApp).toHaveBeenCalledTimes(1);
  });

  it('keeps Add a folder with no connected Machine and leads it to adding one (owner 11-11)', async () => {
    const onAdd = vi.fn(async () => {});
    const screen = await renderScreen(
      <ProjectsAddMenu testID="add" machines={[]} onAdd={onAdd} onClone={() => {}} />,
    );
    const menu = () => screen.findAllByType(DropdownMenu)[0]!;
    const folder = menu().props.items.find((item: { testID?: string }) => item.testID === 'add:folder');
    // It never vanishes: it says what it needs first.
    expect(folder).toBeDefined();
    expect(folder.subtitle).toBeTruthy();
    expect(folder.submenu).toBeUndefined();
    await act(async () => { menu().props.onSelect(folder.id); });
    expect(onAdd).not.toHaveBeenCalled();
    const { router } = await import('expo-router');
    const pushed: unknown = vi.mocked(router.push).mock.calls.at(-1)?.[0];
    const href = String(pushed ?? '');
    expect(href.startsWith('/settings/machines/add')).toBe(true);
  });

  it('still offers New app to someone with no Machine yet', async () => {
    const screen = await renderScreen(
      <ProjectsAddMenu testID="add" machines={[]} onAdd={async () => {}} onNewApp={() => {}} />,
    );
    // A phone-only newcomer starts here; the flow itself offers a computer.
    expect(screen.findAllByType(DropdownMenu).length).toBe(1);
  });
});

describe('ProjectsAddMenu "A folder on a server…" (Scene 1)', () => {
  it('shows the approved subtitle, 360px submenu cap, wrapped error subtitle, and both footer actions when listing fails', async () => {
    const retry = vi.fn();
    attachableStateMock.current = {
      kind: 'failed',
      code: 'outcome_uncertain',
      message: null,
      retry,
    };
    const screen = await renderScreen(
      <ProjectsAddMenu
        testID="add"
        machines={[{ id: 'm1', metadata: null } as never]}
        onAdd={async () => {}}
        remote={{ serverId: 'srv-1', onAdd: async () => {} }}
      />,
    );
    await screen.pressByTestIdAsync('add');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    const menu = () => screen.findAllByType(DropdownMenu)[0]!;
    expect(menu().props.maxWidthCap).toBe(360);
    const remoteEntry = menu().props.items.find((item: { id: string }) => item.id === 'remoteFolder');
    expect(remoteEntry?.subtitle).toBe('Coder workspaces and SSH hosts, without installing Happier');
    expect(remoteEntry?.submenu?.maxWidthCap).toBe(360);

    await act(async () => {
      remoteEntry.submenu.onOpen();
    });
    const openedRemote = menu().props.items.find((item: { id: string }) => item.id === 'remoteFolder');
    const ids = openedRemote.submenu.items.map((item: { id: string }) => item.id);
    expect(ids).toEqual(['remote:retry', 'remote:connect', 'remote:addHost']);
    const retryRow = openedRemote.submenu.items[0];
    expect(retryRow.title).toBe('Couldn’t list workspaces');
    expect(retryRow.subtitle).toBeTruthy();

    await act(async () => {
      menu().props.onSelect('remote:retry');
    });
    expect(retry).toHaveBeenCalledTimes(1);

  });

  it.each(['browser', 'desktop'] as const)('offers "Add a remote host" where its page can add one (%s)', async (host) => {
    if (host === 'desktop') vi.stubGlobal('__TAURI_INTERNALS__', { invoke: vi.fn() });
    attachableStateMock.current = { kind: 'choose_account', accounts: [] };
    const screen = await renderScreen(
      <ProjectsAddMenu
        testID="add"
        machines={[{ id: 'm1', metadata: null } as never]}
        onAdd={async () => {}}
        remote={{ serverId: 'srv-1', onAdd: async () => {} }}
      />,
    );
    await screen.pressByTestIdAsync('add');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    const menu = () => screen.findAllByType(DropdownMenu)[0]!;
    const remoteEntry = () => menu().props.items.find((item: { id: string }) => item.id === 'remoteFolder');
    await act(async () => { remoteEntry().submenu.onOpen(); });
    const addHost = remoteEntry().submenu.items.at(-1);
    expect(addHost.id).toBe('remote:addHost');
    if (host === 'browser') {
      expect(addHost).toMatchObject({ disabled: true, subtitle: t('settings.remoteHostsDesktopOnlyTitle') });
      return;
    }
    expect(addHost.disabled).toBeFalsy();
    expect(addHost.subtitle).toBeUndefined();
    await act(async () => { menu().props.onSelect('remote:addHost'); });
    const { router } = await import('expo-router');
    expect(vi.mocked(router.push).mock.calls.at(-1)?.[0]).toBe('/settings/remote-hosts');
  });

  it('connects a Coder account right where the menu was, not in the Credentials list', async () => {
    attachableStateMock.current = { kind: 'choose_account', accounts: [] };
    const { Modal } = await import('@/modal');
    const show = vi.spyOn(Modal, 'show').mockReturnValue('connect-sheet');
    const screen = await renderScreen(
      <ProjectsAddMenu
        testID="add"
        machines={[{ id: 'm1', metadata: null } as never]}
        onAdd={async () => {}}
        remote={{ serverId: 'srv-1', onAdd: async () => {} }}
      />,
    );
    await screen.pressByTestIdAsync('add');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    await act(async () => { screen.findAllByType(DropdownMenu)[0]!.props.onSelect('remote:connect'); });
    expect(show.mock.calls.at(-1)?.[0].props).toMatchObject({
      request: { intent: 'add', service: { pluginId: 'happier.machine.coder', localId: 'coder-account' } },
    });
    show.mockRestore();
  });

  it('keeps healthy Remote hosts visible when one connected provider account fails to list', async () => {
    const retryAccount = vi.fn();
    attachableStateMock.current = {
      kind: 'groups',
      controllerName: 'nl3',
      accounts: [
        {
          kind: 'failed',
          bindingId: 'coder-1',
          title: 'Coder · coder.acme.dev',
          controller: { machineId: 'm1', installationId: 'i1', name: 'nl3' },
          code: 'outcome_uncertain',
          message: null,
          retry: retryAccount,
        },
      ],
      remoteHosts: [
        {
          bindingId: 'ssh-1',
          workspaceId: 'host-gpu',
          title: 'gpu-box',
          target: 'leeroy@gpu-box.lan',
          controller: { machineId: 'm1', installationId: 'i1', name: 'nl3' },
        },
      ],
      attach: vi.fn(),
    };
    const screen = await renderScreen(
      <ProjectsAddMenu
        testID="add"
        machines={[{ id: 'm1', metadata: null } as never]}
        onAdd={async () => {}}
        remote={{ serverId: 'srv-1', onAdd: async () => {} }}
      />,
    );
    await screen.pressByTestIdAsync('add');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    const menu = () => screen.findAllByType(DropdownMenu)[0]!;
    const remoteEntry = menu().props.items.find((item: { id: string }) => item.id === 'remoteFolder');
    await act(async () => {
      remoteEntry.submenu.onOpen();
    });
    const openedRemote = menu().props.items.find((item: { id: string }) => item.id === 'remoteFolder');
    const items = openedRemote.submenu.items;
    expect(items.map((item: { id: string }) => item.id)).toEqual([
      'remote:retry:coder-1',
      'remote:host:ssh-1',
      'remote:connect',
      'remote:addHost',
    ]);
    expect(items[1].title).toBe('gpu-box');
    expect(items[1].subtitle).toBe('leeroy@gpu-box.lan');
    expect(items[1].icon.props.name).toBe('hard-drives');
    await act(async () => {
      menu().props.onSelect('remote:retry:coder-1');
    });
    expect(retryAccount).toHaveBeenCalledTimes(1);
  });

  it('says a Remote host without a saved password or key needs one, instead of opening it and failing', async () => {
    attachableStateMock.current = {
      kind: 'groups', controllerName: 'pc', accounts: [], attach: vi.fn(),
      remoteHosts: [{ bindingId: 'ssh-1', workspaceId: 'host-gpu', title: 'gpu-box', target: 'leeroy@gpu-box.lan',
        needsSavedCredential: true, controller: { machineId: 'm1', installationId: 'i1', name: 'pc' } }],
    };
    const screen = await renderScreen(
      <ProjectsAddMenu testID="add" machines={[{ id: 'm1', metadata: null } as never]} onAdd={async () => {}}
        remote={{ serverId: 'srv-1', onAdd: async () => {} }} />,
    );
    await screen.pressByTestIdAsync('add');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    const remoteItem = () => screen.findAllByType(DropdownMenu)[0]!.props.items.find((entry: { id: string }) => entry.id === 'remoteFolder');
    await act(async () => { remoteItem().submenu.onOpen(); });
    expect(remoteItem().submenu.items.find((entry: { id: string }) => entry.id === 'remote:host:ssh-1')).toMatchObject({
      disabled: true, subtitle: t('settingsRemoteHostsPage.foldersNeedSavedCredential') });
  });

  it('sets up the selected Windows Remote Host from the unsupported folder chooser', async () => {
    const scope = { serverId: 'srv-1', accountId: 'acc-1' };
    const [scopeOwner, catalog, preparation, surface, tasks, modal] = await Promise.all([
      import('@/sync/domains/scope/activeServerAccountScope'),
      import('@/sync/store/settings/remoteHostCatalogSnapshot'),
      import('@/components/ui/pathBrowser/ManagedWorkspacePreparation'),
      import('@/components/ui/surfaces/SurfaceStateCard'),
      import('@/components/systemTasks'),
      import('@/modal'),
    ]);
    const capture = vi.spyOn(scopeOwner, 'captureActiveServerAccountScopeLifetime').mockReturnValue({
      scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }),
    });
    const readScope = vi.spyOn(scopeOwner, 'getActiveServerAccountScope').mockReturnValue(scope);
    catalog.applyAcknowledgedRemoteHostCatalog(scope, [], 17, true);
    executeHostAction.mockImplementation(async () => {
      const taskId = await tasks.getDefaultSystemTaskRunner().start({
        protocolVersion: 1, kind: 'remote.ssh.manageHost.v1', params: {
          action: 'daemonService.installOrUpdate', ssh: { target: 'user@win', auth: 'password' },
        },
      });
      taskBridge.subscribe.mock.calls[0]![1].onEvent({
        protocolVersion: 1, taskId, tsMs: 1, type: 'prompt',
        data: { kind: 'ssh.trustHost', promptId: 'host-key', host: 'win', fingerprint: 'SHA256:fixture', keyType: 'ssh-ed25519' },
      });
      return { ok: true, result: { status: 'task_started', taskId } };
    });
    const attach = vi.fn(async () => ({ kind: 'unsupported_platform' as const }));
    const onAdd = vi.fn(async (_input: AddProjectFromRemoteWorkspaceInput) => {});
    attachableStateMock.current = {
      kind: 'groups', controllerName: 'pc', accounts: [], attach,
      remoteHosts: [{
        bindingId: 'ssh-binding', workspaceId: 'saved-windows-host', title: 'Windows', target: 'user@win',
        controller: { machineId: 'm1', installationId: 'i1', name: 'pc' },
      }],
    };
    try {
      const overlay = await renderScreen(<modal.ModalProvider />);
      const screen = await renderScreen(
        <ProjectsAddMenu testID="add" machines={[]} onAdd={async () => {}}
          remote={{ serverId: scope.serverId, onAdd }} />,
      );
      await screen.pressByTestIdAsync('add');
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
      await act(async () => { screen.findAllByType(DropdownMenu)[0]!.props.onSelect('remote:host:ssh-binding'); });
      expect(screen.findAllByType(DropdownMenu)[0]!.props.open).toBe(false);
      const input = onAdd.mock.calls[0]![0];
      const onCancel = vi.fn();
      const chooser = await renderScreen(
        <preparation.ManagedWorkspacePreparation
          request={{
            name: input.name,
            serverId: scope.serverId,
            onSetUpAsMachine: input.onSetUpAsMachine,
            run: async (request) => {
              const outcome = await input.attach(request);
              if (outcome.kind !== 'unsupported_platform') throw new Error('Expected the Windows platform refusal');
              return outcome;
            },
          }}
          title={input.name}
          setChrome={() => {}}
          onPrepared={() => {}}
          onCancel={onCancel}
        />,
      );
      expect(attach).toHaveBeenCalledWith(expect.objectContaining({ bindingId: 'ssh-binding', workspaceId: 'saved-windows-host' }));
      const unsupported = chooser.findAllByType(surface.SurfaceStateCard).find(card => card.props.testID === 'path-browser-unsupported-platform');
      expect(unsupported).toBeDefined();
      await act(async () => { unsupported!.props.action.onPress(); });
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(executeHostAction).toHaveBeenCalledWith(
        'remote_hosts.setup_as_machine',
        { hostId: 'saved-windows-host', expectedRevision: 17 },
        { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId },
      );
      expect(overlay.findByTestId('system-task-progress-card')).not.toBeNull();
      expect(modal.Modal.show).toHaveBeenNthCalledWith(1, expect.objectContaining({
        chrome: expect.objectContaining({ title: 'Windows', phonePresentation: 'sheet' }),
      }));
      const progressSheetId = vi.mocked(modal.Modal.show).mock.results[0]!.value;
      await vi.waitFor(() => expect(overlay.findByTestId('ssh-host-key.trust')).not.toBeNull());
      expect(modal.Modal.show).toHaveBeenNthCalledWith(2, expect.objectContaining({
        chrome: expect.objectContaining({ testID: 'ssh-host-key-modal' }),
      }));
      await overlay.pressByTestIdAsync('ssh-host-key.trust');
      expect(taskBridge.respond).toHaveBeenCalledWith('setup-win', { trusted: true });
      const listeners = taskBridge.subscribe.mock.calls[0]![1];
      vi.mocked(modal.Modal.prompt).mockResolvedValueOnce('fixture-password');
      await act(async () => listeners.onEvent({
        protocolVersion: 1, taskId: 'setup-win', tsMs: 2, type: 'prompt',
        data: { kind: 'ssh.password', promptId: 'password', target: 'user@win' },
      }));
      expect(taskBridge.respond).toHaveBeenCalledWith('setup-win', { password: 'fixture-password' });
      await overlay.pressByTestIdAsync('system-task-progress-cancel');
      expect(taskBridge.cancel).toHaveBeenCalledWith('setup-win');
      expect(overlay.findByTestId('system-task-progress-card')).not.toBeNull();
      await act(async () => listeners.onResult({
        protocolVersion: 1, taskId: 'setup-win', ok: false,
        error: { code: 'cancelled', message: 'Stopped' },
      }));
      expect(overlay.findByTestId('system-task-progress-card')).toBeNull();
      expect(modal.Modal.hide).toHaveBeenCalledWith(progressSheetId);
      expect(modal.Modal.alert).not.toHaveBeenCalled();
    } finally {
      capture.mockRestore();
      readScope.mockRestore();
      catalog.resetRemoteHostCatalogSnapshotsForTests();
      executeHostAction.mockReset();
    }
  });

  it('includes repository-less Sources in the Add menu with Stored in Happier subtitle and routes selection through onOpen', async () => {
    const onOpen = vi.fn();
    const storedSource = {
      id: 'source-stored-1',
      name: 'Hosted Notes',
      audience: [],
      owner: { kind: 'account' as const, accountId: 'acc-1' },
      createdByAccountId: 'acc-1',
      revision: 1,
    };
    const screen = await renderScreen(
      <ProjectsAddMenu
        testID="add"
        machines={[]}
        onAdd={async () => {}}
        sources={{
          yours: [storedSource],
          teams: [],
          onOpen,
          onManage: vi.fn(),
        }}
      />,
    );
    await screen.pressByTestIdAsync('add');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    const menu = () => screen.findAllByType(DropdownMenu)[0]!;
    const item = menu().props.items.find((entry: { id: string }) => entry.id === 'source:source-stored-1');
    expect(item).toBeDefined();
    expect(item.title).toBe('Hosted Notes');
    expect(item.subtitle).toBe('Stored in Happier');
    await act(async () => {
      menu().props.onSelect('source:source-stored-1');
    });
    expect(onOpen).toHaveBeenCalledWith(storedSource);
  });
});
