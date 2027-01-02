import { afterAll, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { act } from 'react-test-renderer';

import { createMachineFixture, flattenTestStyle, renderScreen } from '@/dev/testkit';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native-reanimated', async () =>
  (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock(),
);

vi.mock('@/components/ui/popover/Popover', async (importOriginal) => {
  const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
  return createInlinePopoverModuleMock(importOriginal);
});
vi.mock('@legendapp/list/react-native', async () => {
  const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
  return createLegendListModuleMock({ renderItems: true, memoizeItems: true });
});

vi.mock('socket.io-client', async (importOriginal) =>
  (await import('@/dev/testkit/harness/sessionOpsNetworkBoundary')).createSessionOpsSocketIoClientBoundary(importOriginal),
);

const { SessionMachineField, SessionPlacementChips } = await import('./SessionPlacementChips');
const network = await installSessionOpsNetworkBoundary();
afterAll(() => network.dispose());

function machine(id: string, name: string): Machine {
  return createMachineFixture({
    id,
    metadata: {
      host: id,
      displayName: name,
      happyCliVersion: '0.0.0-test',
      happyHomeDir: '/Users/test/.happy-dev',
      homeDir: '/Users/test',
      platform: 'darwin',
    },
  }) as Machine;
}

describe('SessionPlacementChips', () => {
  it('says a Machine cannot be read only once its details failed to open, not while they open', async () => {
    const chips = (availability: Machine['availability']) => <SessionPlacementChips serverId="server-a" isolationWorkKind="sessions"
      machine={{ ...machine('machine-1', 'Studio'), metadata: null, availability }} machines={[]} path="/repo" onSelectMachine={vi.fn()} onSelectPath={vi.fn()} />;
    const cannotRead = (await import('@/text')).t('machineDetailPage.isolation.unreadable', { machine: 'Locked machine' });
    const screen = await renderScreen(chips(undefined));
    expect(screen.getTextContent()).not.toContain(cannotRead);
    await screen.update(chips({ kind: 'locked', reason: 'decryption_failed' }));
    expect(screen.getTextContent()).toContain(cannotRead);
    await screen.unmount();
  });

  it('settles the selected Machine without writing and closes the flow picker', async () => {
    await network.addHome('https://server-a', 'account-a');
    const { storage } = await import('@/sync/domains/state/storage');
    const { linkMachineActivity } = await import('@/sync/domains/machines/machineActivity');
    const saved = storage.getState();
    const current = { ...machine('machine-current', 'Studio'), active: true, activeAt: Date.now() };
    storage.getState().applyMachines([current], false, { sourceServerId: 'server-a', sourceAccountId: 'account-a' });
    linkMachineActivity(storage.getState().machineRecordsByServerId['server-a']![current.id]!, current);
    const write = vi.fn();
    const screen = await renderScreen(<SessionMachineField presentation="flow" testID="reselect"
      serverId="server-a" title="Machine" machineId={current.id} machines={[current]} onSelectMachine={write} />);
    try {
      await screen.pressByTestIdAsync('reselect.trigger');
      expect(screen.findHostByTestId('reselect.trigger')?.props.accessibilityState).toMatchObject({ expanded: true });
      expect(screen.findHostByTestId('reselect-machine-option:machine-current')?.props.disabled).not.toBe(true);
      await screen.pressByTestIdAsync('reselect-machine-option:machine-current');
      expect(write).not.toHaveBeenCalled();
      expect(screen.findHostByTestId('reselect.trigger')?.props.accessibilityState).toMatchObject({ expanded: false });
    } finally { await screen.unmount(); storage.setState(saved, true); }
  });

  it('keeps a fixed flow Machine disabled with a themed chevron, its name at a typed field\'s size', async () => {
    const { HappierFieldBoxChevron, HAPPIER_FIELD_BOX_METRICS } = await import('@happier-dev/plugin-ui/presentation');
    const screen = await renderScreen(<SessionMachineField presentation="flow" testID="flow-machine"
      serverId="server-a" title="Machine" machineId="machine-1" machines={[machine('machine-1', 'Machine 1')]} />);
    expect(screen.getTextContent()).toContain('Machine 1');
    expect(screen.findHostByTestId('flow-machine.trigger')?.props.accessibilityState).toMatchObject({ disabled: true });
    expect(screen.findAllByType(HappierFieldBoxChevron)[0]!.props.color).toEqual(expect.any(String));
    const name = screen.findAll((node) => typeof node.type === 'string' && node.props.children === 'Machine 1').at(-1)!;
    expect(flattenTestStyle(name.props.style).fontSize).toBe(HAPPIER_FIELD_BOX_METRICS.fontSizePx);
    await screen.unmount();
  });

  it('commits the remote Where chip only when the controller presence changes', async () => {
    const { storage } = await import('@/sync/domains/state/storage');
    const controller = { ...machine('workspace-controller', 'Controller'), active: true, activeAt: Date.now(), presenceProtocolVersion: 1 as const };
    const saved = storage.getState();
    const source = { sourceServerId: 'server-a' };
    storage.getState().applyMachines([controller], true, source);
    storage.getState().markMachineListSettled(source.sourceServerId);
    storage.getState().applyMachineActivityUpdates([{ id: controller.id, active: true, activeAt: controller.activeAt + 1 }], source);
    const commits = vi.fn();
    const screen = await renderScreen(<React.Profiler id="remote-where" onRender={commits}>
      <SessionMachineField presentation="chip" testID="where" serverId="server-a" title="Where"
        machineId={controller.id} machines={[controller]} managedName="Guest" />
    </React.Profiler>);
    try {
      expect(screen.getTextContent()).toContain('Guest');
      expect(commits).toHaveBeenCalled();
      commits.mockClear();
      const publish = (active: boolean, activeAt: number) => act(async () => {
        storage.getState().applyMachineActivityUpdates([{ id: controller.id, active, activeAt }], source);
      });
      await publish(true, controller.activeAt + 2);
      expect(commits).not.toHaveBeenCalled();
      await publish(false, controller.activeAt + 3);
      expect(commits).toHaveBeenCalledTimes(1);
    } finally {
      await screen.unmount();
      storage.setState(saved, true);
    }
  });

  it('keeps a fixed Machine visible but not choosable when the host offers no Machine move', async () => {
    const { NewSessionMachineSelectionContent } =
      await import('@/components/sessions/new/components/NewSessionMachineSelectionContent');
    const screen = await renderScreen(
      <SessionPlacementChips
        serverId="server-a"
        machine={machine('machine-1', 'Machine 1')}
        path=""
        onSelectPath={vi.fn()}
      />,
    );
    // The disabled chip names the host's Machine and opens no picker.
    expect(screen.findHostByTestId('agent-input-machine-chip')?.props.accessibilityState)
      .toMatchObject({ disabled: true });
    expect(
      screen.findAllByType(NewSessionMachineSelectionContent),
    ).toHaveLength(0);
    await screen.unmount();
  });

  it('offers the unprepared requester’s home and workspace when opening the folder chip', async () => {
    network.resetRequests();
    const home = await network.addHome('https://folder-chip-home', 'folder-member', { serverIdentityId: 'folder-chip-home' });
    const { resolveServerProfileScopeId } = await import('@/sync/domains/server/serverProfiles');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const serverId = resolveServerProfileScopeId(home);
    const target = createMachineFixture({
      id: 'folder-chip-machine',
      isShared: true,
      active: true,
      activeAt: Date.now(),
      metadata: {
        ...machine('folder-chip-machine', 'Shared machine').metadata!,
        platform: 'linux',
        homeDir: '/home/owner',
        agentIsolation: { enabled: true, memberProvisioning: 'linuxUsersV1' },
      },
    });
    await publishMachineInventoryForTest({ serverId, accountId: 'folder-member' }, [target]);
    const directories = { home: '/home/hpm-folder-member', workspace: '/srv/happier/folder-member' };
    network.respond('machines.agentIsolation.status', {
      protection: 'setup_pending', status: { kind: 'member_not_prepared' }, directories,
    });
    const selectPath = vi.fn();
    const screen = await renderScreen(<SessionPlacementChips serverId={serverId} machine={target} path="~" onSelectPath={selectPath} />);
    try {
      await screen.pressByTestIdAsync('agent-input-path-chip');
      const homeOption = 'path-selection-list:path-root:option:member-folder:home';
      const workspaceOption = 'path-selection-list:path-root:option:member-folder:workspace';
      await vi.waitFor(() => expect(screen.findByTestId(homeOption)).not.toBeNull());
      expect(screen.findByTestId(workspaceOption)).not.toBeNull();
      expect(network.requests.some(request => request.method === 'machines.agentIsolation.status')).toBe(true);
      await screen.pressByTestIdAsync(workspaceOption);
      expect(selectPath).toHaveBeenLastCalledWith(directories.workspace);
    } finally {
      await screen.unmount();
    }
  });

  it('keeps the folder chip in place, disabled, until a Machine is chosen (ruling 3)', async () => {
    const screen = await renderScreen(
      <SessionPlacementChips serverId="server-a" machine={null} path="" onSelectMachine={vi.fn()} onSelectPath={vi.fn()} />,
    );
    const folder = screen.findAllByTestId('agent-input-path-chip').find((node) => typeof node.props.accessibilityLabel === 'string');
    expect(folder?.props.accessibilityLabel).toBe((await import('@/text')).t('newSession.folder.chooseMachineFirst'));
    expect(folder?.props.disabled).toBe(true);
    await screen.unmount();
  });

  it('tells a chosen Machine apart from a same-named peer, as the Machine list does', async () => {
    const { getMachineDisplayName } = await import('@/utils/sessions/machineDisplayNames');
    const first = machine('machine-a1', 'Build box');
    const second = machine('machine-b2', 'Build box');
    const screen = await renderScreen(
      <SessionMachineField testID="builder" serverId="server-a" title="Builds on" machines={[first, second]}
        machineId="machine-b2" onSelectMachine={vi.fn()} />,
    );
    const qualified = getMachineDisplayName(second, [first, second]);
    expect(qualified).not.toBe('Build box');
    expect(screen.getTextContent()).toContain(qualified);
    await screen.unmount();
  });

  it('names a chosen Machine the host no longer lists with its fallback, and stays closed while disabled', async () => {
    const { NewSessionMachineSelectionContent } = await import('@/components/sessions/new/components/NewSessionMachineSelectionContent');
    const screen = await renderScreen(
      <SessionMachineField testID="builder" serverId="server-a" title="Builds on" machines={[machine('machine-1', 'Studio')]}
        machineId="gone" machineName="Machine not known" disabled onSelectMachine={vi.fn()} />,
    );
    expect(screen.getTextContent()).toContain('Machine not known');
    // Nothing to press: the row names the Machine and opens no picker.
    expect(screen.findAllByTestId('builder').some((node) => typeof node.props.onPress === 'function')).toBe(false);
    expect(screen.findAllByType(NewSessionMachineSelectionContent)).toHaveLength(0);
    await screen.unmount();
  });

  it("names the default's current Machine or the host's fixed Machine in a header chip", async () => {
    const onDefault = vi.fn();
    const screen = await renderScreen(
      <SessionMachineField presentation="chip" testID="runs-on" serverId="server-a" title="Runs on" machineId={null}
        defaultChoice={{ title: 'Automatic', value: 'Automatic · Studio', onChoose: onDefault }} onSelectMachine={vi.fn()} />,
    );
    expect(screen.getTextContent()).toContain('Automatic · Studio');
    await screen.update(
      <SessionMachineField presentation="chip" testID="runs-on" serverId="server-a" title="Machine" machineId="machine-1"
        machines={[machine('machine-1', 'Studio')]} />,
    );
    expect(screen.getTextContent()).toContain('Studio');
    expect(screen.findHostByTestId('runs-on')?.props.accessibilityState).toMatchObject({ disabled: true });
    await screen.unmount();
  });

  it('delegates managed flow Machine provider marks to PluginMark without stripping opticalScale and avoids letter flash', async () => {
    const brandModule = await import('@/components/plugins/shared/installedPluginBrandPresentation');
    const managedModule = await import('@/components/settings/machines/managed/useManagedEnrolledMachine');
    const { HappierBrandMark } = await import('@/components/ui/media/HappierBrandMark');
    const managedSpy = vi.spyOn(managedModule, 'useManagedEnrolledMachine').mockReturnValue({
      machine: {
        launch: { provider: { pluginId: 'happier.machine.hetzner', localId: 'hetzner-cloud' } },
      },
    } as ReturnType<typeof managedModule.useManagedEnrolledMachine>);
    const brandSpy = vi.spyOn(brandModule, 'useBundledPluginBrandPresentation').mockReturnValue(null);
    try {
      const screen = await renderScreen(
        <SessionMachineField presentation="flow" testID="flow-managed" serverId="server-a" title="Machine"
          machineId="machine-vps-1" machines={[machine('machine-vps-1', 'vps-1')]} />,
      );
      // While unresolved: fixed 16x16 box, no letter flash.
      const loadingBox = screen.findByTestId('flow-managed.providerMark');
      expect(loadingBox?.props.style).toEqual(expect.objectContaining({ width: 16, height: 16 }));
      expect(loadingBox?.findAllByType(HappierBrandMark)).toHaveLength(0);

      // Once resolved: delegates to PluginMark size="glyph" and preserves opticalScale unchanged.
      const resolvedBrand = { displayName: 'Hetzner', opticalScale: 0.75, monochrome: false };
      brandSpy.mockReturnValue(resolvedBrand);
      await screen.update(
        <SessionMachineField presentation="flow" testID="flow-managed" serverId="server-a" title="Machine"
          machineId="machine-vps-1" machines={[machine('machine-vps-1', 'vps-1')]} />,
      );
      const resolvedBox = screen.findByTestId('flow-managed.providerMark');
      const brandMarks = resolvedBox?.findAllByType(HappierBrandMark) ?? [];
      expect(brandMarks).toHaveLength(1);
      expect(brandMarks[0]?.props.pixelSize).toBe(16);
      expect(brandMarks[0]?.props.brand).toEqual(expect.objectContaining({ displayName: 'Hetzner', opticalScale: 0.75 }));
      await screen.unmount();
    } finally {
      managedSpy.mockRestore();
      brandSpy.mockRestore();
    }
  });
});
