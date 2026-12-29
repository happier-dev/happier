import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { findTestInstanceByTypeWithProps, renderScreen } from '@/dev/testkit';
import { installMachinesSettingsCommonModuleMocks } from '@/components/settings/machines/machinesSettingsTestHelpers';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { t } from '@/text';
import { NO_STORE_UPDATE_ROWS } from '@/components/store/updates/StoreUpdateRow';
import { projectMachineAgent } from '@/agents/machineAgents/machineAgentModel';
import type { InstalledRow } from '@/components/store/catalog/storeKinds';
import { buildStoreUpdates } from '@/components/store/updates/storeUpdatesModel';
import { createPluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/reader';
import { createDeploymentEnvironmentCollectionV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { buildMachineUpdateGroups, readUpdatableInstallables } from '@/updates/buildMachineUpdateGroups';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';

import type {
  MachineSecurityControls,
  MachineUpdatesModel,
} from './MachineSecuritySection';

installMachinesSettingsCommonModuleMocks();

type Observation = NonNullable<MachineUpdatesModel['observation']>;

function model(
  observation: Observation | null,
  overrides: Partial<MachineUpdatesModel> = {},
): MachineUpdatesModel {
  return {
    observation,
    checkedAt: null,
    status: observation?.status ?? 'unknown',
    reason: observation?.reason ?? null,
    backend: observation?.backend ?? null,
    pendingSecurity: observation?.pendingSecurity ?? null,
    pendingAll: observation?.pendingAll ?? null,
    rebootNeeded: observation?.rebootNeeded ?? null,
    stale: false,
    refreshing: false,
    read: { kind: 'settled' },
    failure: null,
    approval: null,
    refresh: vi.fn(async () => {}),
    ...overrides,
  };
}

function controls(
  overrides: Partial<MachineSecurityControls> = {},
): MachineSecurityControls {
  return {
    review: { kind: 'idle' },
    onPrepare: vi.fn(),
    onApply: vi.fn(),
    onCancel: vi.fn(),
    reboot: { kind: 'idle' },
    canReboot: true,
    onReboot: vi.fn(),
    onDismissReboot: vi.fn(),
    onOpenApproval: vi.fn(),
    onOpenOperation: vi.fn(),
    onOpenAdminAccess: vi.fn(),
    ...overrides,
  };
}

async function render(
  updates: MachineUpdatesModel,
  online: boolean | null,
  control = controls(),
  canManage = true,
) {
  const { MachineSecurityView } = await import('./MachineSecuritySection');
  return await renderScreen(
    React.createElement(MachineSecurityView, {
      updates,
      machineName: 'shop-prod',
      online,
      controls: control,
      canManage,
    }),
  );
}

const row = (screen: Awaited<ReturnType<typeof render>>, testID: string) =>
  findTestInstanceByTypeWithProps(screen, Item, { testID });

describe('Machine → Security page', () => {
  it('shows every counted row plus the plugin and browser extension from its scoped Store reading', async () => {
    const { MachineSecurityView } = await import('./MachineSecuritySection');
    const { StoreUpdateRow } = await import('@/components/store/updates/StoreUpdateRow');
    const scope = { serverId: 'srv_security', accountId: 'account-a' };
    const machine = createMachineFixture({ id: 'machine-a' });
    const admission = createPluginAccountAvailabilityReader({ scope, snapshot: {
      availabilityCursor: 1, inventoryComplete: true, intentReads: [], snapshots: [],
      materializations: [{ serverIdentityId: scope.serverId, machineId: machine.id, materializationId: 'lint-plugin',
        pluginId: 'example.lint', version: '1.0.0', sourceClass: 'registryPackage', portableRelease: false,
        uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1 }],
    } }).readInstalledPlugins();
    if (admission.kind !== 'available' || !admission.plugins[0]) throw new Error('Expected installed plugin');
    const plugin = admission.plugins[0];
    const extensionId = 'a'.repeat(32);
    const upstream = { state: 'update_available', latest: { kind: 'version', version: '2.0' } } as const;
    const pluginRow: InstalledRow = { kind: 'plugin', key: 'plugin:lint', scope, native: plugin, installations: plugin.installations };
    const extensionRow: InstalledRow = { kind: 'browserExtension', subject: 'extension', key: 'extension:passwords',
      machineId: machine.id, scope, native: { profileId: 'work', restartRequired: false,
        extension: { id: extensionId, name: 'Passwords', version: '1.0', enabled: true, upstream,
          source: { kind: 'webStore', extensionId }, directory: '/extensions/passwords', permissions: [], hostPermissions: [] } } };
    const app = createDeploymentEnvironmentCollectionV1().items[0]!;
    const appRow: InstalledRow = { kind: 'app', key: 'app:environment', scope, home: '/environment', projectKeys: null,
      native: { ...app, chip: null, runtimeTargetLink: createDeploymentTargetLinkHeaderV1() } };
    const appObservation = { kind: 'app', key: app.environment.id, upstream } as const;
    const scopedStore = buildStoreUpdates([appRow, pluginRow, extensionRow], [appObservation], { checkedAt: 1, failed: false }, [{
      key: pluginRow.key, pluginId: plugin.pluginId, machineId: machine.id,
      state: 'available', observation: upstream, from: '1.0.0',
    }]);
    const agent = projectMachineAgent({ agentId: 'claude', title: 'Claude Code', checking: false, stale: false,
      connectedServices: [], job: null, facts: { agentId: 'claude', title: 'Claude Code',
        installed: true, version: '2.1.3', latestVersion: '2.1.4', update: { supported: true, command: null },
        signIn: { status: 'signedIn', loginSupport: 'login_terminal' }, platform: { supported: true },
        install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] },
    });
    const tool = readUpdatableInstallables()[0]!;
    const params = {
      machines: [machine], accountScope: scope, thisMachineId: null, thisComputerItem: null,
      enrolledOnly: true, runs: new Map(),
      snapshots: new Map([[machine.id, { response: { protocolVersion: 1 as const, results: {
        [tool.capabilityId]: { ok: true as const, checkedAt: 1,
          data: { installed: true, installedVersion: '1.0.0', latestVersionCheck: { ok: true, latestVersion: '2.0.0' } } },
      } } }]]),
      machineAgents: new Map([[machine.id, [agent]]]), installables: [tool],
      presetUpdates: new Map([[machine.id, { partial: false, updates: [{
        kind: 'changed' as const, presetId: 'approved-setup', presetRevision: 4, setupRevision: 2,
      }] }]]),
    };
    const fleet = buildMachineUpdateGroups({
      ...params, storeUpdates: buildStoreUpdates([appRow, pluginRow], [appObservation]),
    }).groups[0]!;
    const security = buildMachineUpdateGroups({ ...params, storeUpdates: scopedStore }).groups[0]!;
    const onOpenSetup = vi.fn();
    const host = { ...NO_STORE_UPDATE_ROWS, go: vi.fn() };
    const props = {
      updates: model(null), machineName: 'shop-prod', online: true, controls: controls(), canManage: true,
      appsAndTools: { group: security.appsAndTools!, onOpenSetup, onRun: vi.fn(),
        presetCatalog: [{ id: 'approved-setup', name: 'Build machine setup' }] },
      store: { items: security.storeItems!, host },
    };
    const screen = await renderScreen(React.createElement(MachineSecurityView, props));
    const fleetFacts = fleet.appsAndTools!;
    const countedRows = [
      ...fleet.storeItems!.map(entry => screen.findByTestId(`machine-security-store-${entry.key}`)),
      ...fleetFacts.items.map(item => screen.findByTestId(`updates.row.${item.id}`)),
      ...fleetFacts.presets.map(preset => screen.findByTestId(`machine-security-preset-${preset.presetId}`)),
    ];
    expect(fleetFacts.summary.count).toBe(4);
    expect(countedRows.filter(Boolean)).toHaveLength(fleetFacts.summary.count);
    expect.soft(screen.tree.findAllByType(StoreUpdateRow).map(row => row.props.entry.row.kind)).toEqual(['app', 'browserExtension', 'plugin']);
    expect.soft(row(screen, 'machine-security-preset-approved-setup')?.props.title).toBe('Build machine setup');
    await screen.pressByTestIdAsync('machine-security-preset-approved-setup');
    expect(onOpenSetup).toHaveBeenCalledOnce();
    await screen.unmount();
  });

  it('says each fact once: what the grade card above already says, Updates does not repeat', async () => {
    const { MachineSecurityView } = await import('./MachineSecuritySection');
    const view = async (props: Partial<React.ComponentProps<typeof MachineSecurityView>>) => renderScreen(React.createElement(
      MachineSecurityView, { updates: model({ status: 'drifted', backend: 'apt', pendingSecurity: 16, pendingAll: 57,
        rebootNeeded: true }), machineName: 'shop-prod', online: true, controls: controls(), canManage: true, ...props }));
    // The grade's To fix shows "16 security updates waiting · Review updates…" and the restart: no second copy below.
    const graded = await view({ saidAbove: { offline: false, updates: true, restart: true } });
    expect(row(graded, 'machine-security-updates')).toBeUndefined();
    expect(graded.getTextContent()).not.toContain(t('machineDetailPage.security.securityWaiting', { count: 16 }));
    expect(findTestInstanceByTypeWithProps(graded, ItemGroup, { testID: 'machine-security-updates-group' })).toBeUndefined();
    // Offline: the card says the Machine isn't answering; below, only how old the retained facts are.
    const offline = await view({ online: false, saidAbove: { offline: true, updates: false, restart: false },
      updates: model({ status: 'drifted', backend: 'apt', pendingSecurity: 2, pendingAll: 5 }, { stale: true }) });
    const text = offline.getTextContent();
    expect(text).not.toContain(t('machineDetailPage.security.staleOffline', { machine: 'shop-prod' }));
    expect(text).toContain(t('machineDetailPage.security.staleFromLastCheck'));
    const unread = await view({ online: false, saidAbove: { offline: true, updates: false, restart: false }, updates: model(null) });
    expect(unread.getTextContent()).not.toContain(t('machineDetailPage.security.offlineReason', { machine: 'shop-prod' }));
  });

  it('explains why held packages are skipped and offers Release only with Manage', async () => {
    const observation = model({ status: 'satisfied', backend: 'apt', pendingAll: 0, pendingSecurity: 0,
      heldPackages: ['openssl'] });
    const onPrepare = vi.fn();
    const owner = await render(observation, true, controls({ onPrepare }));
    expect(row(owner, 'machine-security-held-openssl')?.props.subtitle).toBe(
      t('machineDetailPage.security.heldPackageReason'),
    );
    expect(row(owner, 'machine-security-install')).toBeUndefined();
    await owner.pressByTestIdAsync('machine-security-release-openssl');
    expect(onPrepare).toHaveBeenCalledWith('all', { name: 'openssl', operation: 'release' });

    const reader = await render(observation, true, controls(), false);
    expect(row(reader, 'machine-security-held-openssl')).toBeDefined();
    expect(findTestInstanceByTypeWithProps(reader, RoundButton, { testID: 'machine-security-release-openssl' })).toBeUndefined();
  });

  it('says when to install only while something waits to install', async () => {
    const waiting = await render(model({ status: 'drifted', backend: 'apt', pendingSecurity: 0, pendingAll: 3 }), true);
    expect(findTestInstanceByTypeWithProps(waiting, ItemGroup, { testID: 'machine-security-updates-group' })?.props.description)
      .toBe(t('machineDetailPage.security.updatesDescription'));
    const clean = await render(model({ status: 'satisfied', backend: 'apt', pendingSecurity: 0, pendingAll: 0,
      heldPackages: ['openssl'] }), true);
    expect(findTestInstanceByTypeWithProps(clean, ItemGroup, { testID: 'machine-security-updates-group' })?.props.description)
      .toBeUndefined();
  });

  it('leads an install that needs administrator access to Administrator power instead of a dead Install', async () => {
    const plan = { v: 1 as const, basis: { kind: 'updates' as const, machineId: 'shop', scope: 'all' as const }, steps: [], nativeFacts: [],
      planDigest: 'd'.repeat(64) };
    const onOpenAdminAccess = vi.fn();
    const screen = await render(model({ status: 'drifted', pendingSecurity: 1, pendingAll: 1, rebootNeeded: false }), true, controls({
      onOpenAdminAccess,
      review: { kind: 'review', scope: 'all', plan, packages: [{ name: 'openssl', version: '3.0.2' }],
        setupReview: { administratorRequired: true, administratorUnavailable: { reasonCode: 'mode_none' } } as never },
    }));
    const group = findTestInstanceByTypeWithProps(screen, ItemGroup, { testID: 'machine-security-review-card' });
    expect(group?.props.description).toBe(t('machineDetailPage.security.installNeedsAdmin'));
    expect(findTestInstanceByTypeWithProps(screen, RoundButton, { testID: 'machine-security-apply' })).toBeUndefined();
    await screen.pressByTestIdAsync('machine-security-review-admin-access');
    expect(onOpenAdminAccess).toHaveBeenCalledTimes(1);
  });

  it('keeps Hold in each package row’s … menu and brings the opened review into view', async () => {
    const { MachineSecurityView } = await import('./MachineSecuritySection');
    const plan = { v: 1 as const, basis: { kind: 'updates' as const, machineId: 'shop', scope: 'all' as const }, steps: [], nativeFacts: [],
      planDigest: 'c'.repeat(64) };
    const onPrepare = vi.fn();
    const revealed: string[] = [];
    const screen = await renderScreen(React.createElement(MachineSecurityView, {
      updates: model({ status: 'drifted', backend: 'apt', pendingSecurity: 0, pendingAll: 2 }),
      machineName: 'shop-prod', online: true, canManage: true,
      controls: controls({ onPrepare, review: { kind: 'review', scope: 'all', plan, canHold: true,
        packages: [{ name: 'openssl', version: '3.0.2' }, { name: 'cloudflared', version: '2089.2.0', recipeTool: true }] } }),
    }), {
      // The scroll boundary: the review's host reports itself when the page scrolls it into view.
      createNodeMock: (element) => (element.props as { nativeID?: unknown }).nativeID === 'machine-security-review'
        ? { scrollIntoView: () => { revealed.push('machine-security-review'); } } : null,
    });
    expect(findTestInstanceByTypeWithProps(screen, RoundButton, { testID: 'machine-security-hold-openssl' })).toBeUndefined();
    expect(findTestInstanceByTypeWithProps(screen, Item, { testID: 'machine-security-package-cloudflared' })?.props.detail)
      .toBe('2089.2.0');
    expect(findTestInstanceByTypeWithProps(screen, ItemRowActions, { title: 'cloudflared' })).toBeUndefined();
    const menu = findTestInstanceByTypeWithProps(screen, ItemRowActions, { title: 'openssl' });
    const hold = (menu?.props.actions as { id: string; title: string; onPress?: () => void }[] | undefined)
      ?.find(action => action.title === t('machineDetailPage.security.holdPackage'));
    expect(menu?.props.overflowOnly).toBe(true);
    hold?.onPress?.();
    expect(onPrepare).toHaveBeenCalledWith('all', { name: 'openssl', operation: 'hold' });
    await vi.waitFor(() => expect(revealed).toEqual(['machine-security-review']));
  });

  it('offers the existing reviewed Apply for pending configuration with zero upgrades, but not a clean machine', async () => {
    const onPrepare = vi.fn();
    const recovery = await render(model({ status: 'drifted', reason: 'native_effect_failed',
      pendingSecurity: 0, pendingAll: 0, rebootNeeded: false }), true, controls({ onPrepare }));
    expect(row(recovery, 'machine-security-updates')?.props.title).not.toBe(t('machineDetailPage.security.upToDate'));
    expect(findTestInstanceByTypeWithProps(recovery, RoundButton, { testID: 'machine-security-install' })?.props.disabled).toBe(false);
    await recovery.pressByTestIdAsync('machine-security-install');
    expect(onPrepare).toHaveBeenCalledWith('all');

    const clean = await render(model({ status: 'satisfied', pendingSecurity: 0, pendingAll: 0, rebootNeeded: false }), true);
    expect(row(clean, 'machine-security-updates')?.props.title).toBe(t('machineDetailPage.security.upToDate'));
    expect(findTestInstanceByTypeWithProps(clean, RoundButton, { testID: 'machine-security-install' })).toBeUndefined();
  });

  it('never reads a missing count as zero', async () => {
    const neither = await render(
      model({ status: 'drifted', backend: 'apt' }),
      true,
    );
    expect(row(neither, 'machine-security-updates')?.props.title).toBe(
      t('machineDetailPage.security.countsUnknownTitle'),
    );
    expect(
      findTestInstanceByTypeWithProps(neither, RoundButton, {
        testID: 'machine-security-install',
      }),
    ).toBeUndefined();

    const onlyAll = await render(
      model({ status: 'drifted', pendingAll: 4 }),
      true,
    );
    expect(row(onlyAll, 'machine-security-updates')?.props).toMatchObject({
      title: t('machineDetailPage.security.updatesWaiting', { count: 4 }),
      subtitle: t('machineDetailPage.security.securityUnknown'),
    });

    const securityOnly = await render(
      model({ status: 'drifted', pendingSecurity: 0 }),
      true,
    );
    expect(row(securityOnly, 'machine-security-updates')?.props).toMatchObject({
      title: t('machineDetailPage.security.noSecurityWaiting'),
      subtitle: t('machineDetailPage.security.othersUnknown'),
    });
  });

  it('labels retained counts as stale while offline and after a failed check, with Check again only when it can run', async () => {
    const counts = {
      status: 'drifted' as const,
      pendingSecurity: 3,
      pendingAll: 12,
    };
    const offline = await render(model(counts, { stale: true }), false);
    const offlineLine = findTestInstanceByTypeWithProps(
      offline,
      SurfaceFreshnessLine,
      { testID: 'machine-security-stale' },
    );
    expect(offlineLine?.props.reason).toBe(
      t('machineDetailPage.security.staleOffline', { machine: 'shop-prod' }),
    );
    expect(offlineLine?.props.action).toBeUndefined();
    // The numbers stay readable under the label.
    expect(row(offline, 'machine-security-updates')?.props.title).toBe(
      t('machineDetailPage.security.securityWaiting', { count: 3 }),
    );

    const refresh = vi.fn(async () => {});
    const failed = await render(
      model(
        { ...counts, status: 'unavailable', reason: 'package_manager_busy' },
        { stale: true, refresh },
      ),
      true,
    );
    const failedLine = findTestInstanceByTypeWithProps(
      failed,
      SurfaceFreshnessLine,
      { testID: 'machine-security-stale' },
    );
    expect(failedLine?.props.reason).toBe(
      t('machineDetailPage.security.staleUnavailable', {
        reason: t('machineDetailPage.security.reasons.packageManagerBusy'),
      }),
    );
    failedLine?.props.action.onPress();
    expect(refresh).toHaveBeenCalledTimes(1);

    const fresh = await render(model(counts), true);
    expect(
      findTestInstanceByTypeWithProps(fresh, SurfaceFreshnessLine, {
        testID: 'machine-security-stale',
      }),
    ).toBeUndefined();
  });

  it('shows the restart as its own row and decision, separate from installing', async () => {
    const control = controls();
    const needed = await render(
      model({
        status: 'drifted',
        pendingSecurity: 2,
        pendingAll: 2,
        rebootNeeded: true,
      }),
      true,
      control,
    );
    expect(row(needed, 'machine-security-updates')).toBeTruthy();
    expect(row(needed, 'machine-security-restart')?.props.title).toBe(
      t('machineDetailPage.security.restartNeededTitle'),
    );
    findTestInstanceByTypeWithProps(needed, RoundButton, {
      testID: 'machine-security-restart-start',
    })?.props.onPress();
    expect(control.onReboot).toHaveBeenCalledTimes(1);
    expect(control.onPrepare).not.toHaveBeenCalled();
    findTestInstanceByTypeWithProps(needed, RoundButton, {
      testID: 'machine-security-install',
    })?.props.onPress();
    expect(control.onPrepare).toHaveBeenCalledWith('security');
    expect(control.onReboot).toHaveBeenCalledTimes(1);

    for (const rebootNeeded of [false, undefined]) {
      const quiet = await render(
        model({
          status: 'satisfied',
          pendingSecurity: 0,
          pendingAll: 0,
          ...(rebootNeeded === undefined ? {} : { rebootNeeded }),
        }),
        true,
      );
      expect(row(quiet, 'machine-security-restart')).toBeUndefined();
    }
  });
  it('says why Restart is unavailable when the Machine has not reported its installation', async () => {
    const control = controls({ canReboot: false });
    const screen = await render(model({ status: 'drifted', pendingSecurity: 1, pendingAll: 1, rebootNeeded: true }), true, control);
    expect(row(screen, 'machine-security-restart')?.props.subtitle).toBe(t('machineDetailPage.security.restartNoInstallation'));
    expect(findTestInstanceByTypeWithProps(screen, RoundButton, { testID: 'machine-security-restart-start' })?.props.disabled).toBe(true);
  });
  it('preserves the typed restart failure reason in the Security row', async () => {
    const screen = await render(
      model({ status: 'drifted', pendingSecurity: 1, pendingAll: 1, rebootNeeded: true }),
      true,
      controls({ reboot: { kind: 'failed', code: 'project_workspace_unavailable' } }),
    );
    expect(row(screen, 'machine-security-restart')?.props.subtitle).toBe(
      t('terminalEmbedded.errors.projectWorkspaceUnavailable'),
    );
  });
  it('shows a Use grantee the updates read-only: no Install, no Restart, and why instead of a check failure', async () => {
    const failure = { ok: false as const, errorCode: 'action_forbidden', error: 'forbidden' };
    const none = await render(model(null, { read: { kind: 'failed', failure }, failure }), true, controls(), false);
    expect(row(none, 'machine-security-updates')?.props.title).toBe(t('machineDetailPage.security.needsManage', { machine: 'shop-prod' }));
    const pushed = await render(model({ status: 'drifted', pendingSecurity: 2, pendingAll: 5, rebootNeeded: true }, { stale: true, read: { kind: 'failed', failure }, failure }), true, controls(), false);
    expect(row(pushed, 'machine-security-updates')?.props.title).toBe(t('machineDetailPage.security.securityWaiting', { count: 2 }));
    expect(findTestInstanceByTypeWithProps(pushed, RoundButton, { testID: 'machine-security-install' })).toBeUndefined();
    expect(findTestInstanceByTypeWithProps(pushed, RoundButton, { testID: 'machine-security-restart-start' })).toBeUndefined();
    expect(findTestInstanceByTypeWithProps(pushed, SurfaceFreshnessLine, { testID: 'machine-security-stale' })?.props.reason)
      .toBe(t('machineDetailPage.security.staleNeedsManage', { machine: 'shop-prod' }));
  });

  it('shows the Machine\'s own review of an install in the Install step, and Install answers it with no dialog', async () => {
    const { Modal } = await import('@/modal');
    const plan = { v: 1 as const, basis: { kind: 'updates' as const, machineId: 'shop', scope: 'all' as const }, steps: [], nativeFacts: [],
      planDigest: 'b'.repeat(64) };
    const onApply = vi.fn();
    const screen = await render(model({ status: 'drifted', pendingSecurity: 0, pendingAll: 2, rebootNeeded: false }), true, controls({
      onApply,
      review: { kind: 'applying', scope: 'all', plan, packages: [{ name: 'openssl', version: '3.0.2' }], approval: null,
        confirmation: { actionId: 'machines.setup.updates.apply', actionArgs: { homeId: 'home', machineId: 'shop', scope: 'all', plan },
          preview: { summary: 'Install 2 updates as the administrator you name' },
          summary: 'Install 2 updates as the administrator you name' } },
    }));
    // The step's own description is the Machine's consequence; its Install is the confirmation.
    expect(screen.getTextContent().split('Install 2 updates as the administrator you name')).toHaveLength(2);
    const install = findTestInstanceByTypeWithProps(screen, RoundButton, { testID: 'machine-security-apply' });
    expect(install?.props).toMatchObject({ disabled: false, loading: false });
    await screen.pressByTestIdAsync('machine-security-apply');
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(Modal.confirm).not.toHaveBeenCalled();
    expect(Modal.show).not.toHaveBeenCalled();
  });
});
