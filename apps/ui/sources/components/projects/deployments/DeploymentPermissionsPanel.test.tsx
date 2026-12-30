import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';

import { act, renderScreen, standardCleanup, teamGroupFixture } from '@/dev/testkit';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import {
  createSecretSettingsTestHarness,
  type SecretSettingsTestHarness,
} from '@/components/settings/secrets/secretSettingsTestHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { settingsParse } from '@/sync/domains/settings/settings';
import { setScopedActionApprovalPreference } from '@happier-dev/protocol/actions/actionSettings';

vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);
installDisconnectedServerSocketBoundary();

const { DeploymentPermissionsPanel } =
  await import('./DeploymentPermissionsPanel');
const { createDefaultActionExecutor } =
  await import('@/sync/ops/actions/defaultActionExecutor');

const prefix = 'project-deployments.environment.permissions';
const environmentScope = (environmentId: string) => ({
  kind: 'environment',
  environmentId,
});
let account: SecretSettingsTestHarness;
beforeEach(async () => {
  account = await createSecretSettingsTestHarness({
    settings: settingsParse({
      // The policy Action itself is waived for both callers, so each write lands without a review.
      actionsSettingsV1: {
        v: 1,
        approvalWaivedSurfaces: { 'actions.policy.set': ['ui', 'agent'] },
      },
    }),
  });
});
afterEach(async () => {
  standardCleanup();
  await account.dispose();
});

function manager(overrides: Record<string, unknown> = {}) {
  const base = createDeploymentEnvironmentDetailV1();
  return {
    ...base,
    runtimeTargetLink: null,
    memberVersions: {},
    environment: {
      ...base.environment,
      capabilities: {
        ...base.environment.capabilities,
        role: 'manager' as const,
      },
      ...overrides,
    },
  };
}

function editing(
  updateEnvironment = vi.fn(async (..._args: unknown[]) => ({
    ok: true as const,
  })),
) {
  return {
    updateEnvironment,
    value: {
      actions: { setController: vi.fn(), updateEnvironment },
      serverId: account.scope.serverId,
      review: { pendingId: null, request: () => {}, open: () => {} },
      onChanged: () => {},
    },
  };
}

describe('Environment → Permissions: layout (dPerm KEEP, R2-D6)', () => {
  it('closes the deployer sheet with your role, offers no previews entry, and leaves the Controller to Settings', async () => {
    const { t } = await import('@/text');
    const screen = await renderScreen(<DeploymentPermissionsPanel detail={manager() as never}
      machineName={() => 'vps-1'} editing={editing().value as never} />);
    try {
      const text = screen.getTextContent();
      const role = text.indexOf(t('projects.deployments.roleManager'));
      expect(role).toBeGreaterThan(text.indexOf(t('projects.deployments.whoMayDeploy')));
      expect(role).toBeLessThan(text.indexOf(t('projects.deployments.editors.approvalsTitle')));
      // dPerm draws no Controller section; Settings → Controller is its one place (PAGE-ACCEPT-176 R2-D6).
      expect(screen.findByTestId('project-deployments.environment.permissions.controller')).toBeNull();
      expect(text).not.toContain(t('projects.deployments.settingsSections.previewEditor.configure'));
    } finally { await screen.unmount(); }
  });
});

describe('Environment → Permissions: approvals', () => {
  it.each(['retained', 'cold plain', 'cold e2ee'] as const)('reads and writes the %s Environment Home’s approval policy while another Home is focused', async (cache) => {
    const { Modal } = await import('@/modal');
    const { storage } = await import('@/sync/domains/state/storage');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    if (cache === 'cold e2ee') {
      const settings = account.persistedSettings;
      await account.dispose();
      account = await createSecretSettingsTestHarness({ mode: 'e2ee', settings });
    }
    const detail = manager({ id: 'scoped-approvals', serverId: account.scope.serverId });
    const mounted = await captureLazyActionAccountContext(account.scope.serverId);
    const initialSettings = account.persistedSettings;
    const policy = (mode: 'required' | 'waived') => settingsParse({
      actionsSettingsV1: setScopedActionApprovalPreference({
        settings: initialSettings.actionsSettingsV1,
        actionId: 'deployments.deploy',
        scope: { kind: 'environment', environmentId: detail.environment.id },
        surface: 'agent', mode,
      }),
    });
    if (cache !== 'retained') {
      const { getPersistenceStorage } = await import('@/sync/domains/state/persistenceStorage');
      const { accountSettingsScopeKeySuffix } = await import('@/sync/domains/settings/scope/accountSettingsScope');
      const { readPersistedAccountSettingsForScope } = await import('@/sync/domains/state/accountSettingsPersistence');
      getPersistenceStorage().delete(`account-settings:v2:${accountSettingsScopeKeySuffix(account.scope)}`);
      account.replaceSettings(policy('required'), { version: 7, publish: false });
      expect(readPersistedAccountSettingsForScope(account.scope, true)).toBeNull();
    } else {
      account.replaceSettings(policy('required'), { version: 7 });
    }
    const { settingsScope, settings, settingsVersion } = storage.getState();
    const otherScope = { serverId: 'other-focused-home', accountId: 'other-focused-account' };
    const otherSettings = policy('waived');
    storage.setState({ settingsScope: otherScope, settings: otherSettings, settingsVersion: 1 });
    const confirmation = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
    const settingsGetCount = () => account.request.mock.calls.filter(([url, init]) =>
      new URL(String(url)).pathname === '/v2/account/settings' && (init?.method ?? 'GET') === 'GET').length;
    const beforeMount = settingsGetCount();
    try {
      const screen = await renderScreen(<DeploymentPermissionsPanel detail={detail as never}
        lifetime={mounted.accountLifetime} machineName={() => 'vps-1'} />);
      try {
        const deploy = `${prefix}.approvals.deployments.deploy`;
        const askFirstId = `${deploy}:mode:ask_first`;
        if (cache !== 'retained') {
          // Until that Home answers, no row claims a choice.
          expect(screen.findByTestId(`${deploy}:mode:default`)?.props.accessibilityState.checked).not.toBe(true);
          await vi.waitFor(() => expect(screen.findByTestId(askFirstId)).not.toBeNull());
        }
        expect(screen.findByTestId(askFirstId)?.props.accessibilityState.checked).toBe(true);
        const mountSettingsReads = settingsGetCount() - beforeMount;
        if (cache === 'retained') expect(mountSettingsReads).toBe(0);
        else expect(mountSettingsReads).toBeGreaterThan(0);
        expect(account.settingsWrites).toHaveLength(0);
        expect(screen.findByTestId(`${deploy}:mode:allowed`)?.props.accessibilityState.checked).toBe(false);
        await screen.pressByTestIdAsync(`${deploy}:mode:allowed`);
        await vi.waitFor(() => {
          expect(account.persistedSettings.actionsSettingsV1.scopedApprovalPreferences).toEqual(
            otherSettings.actionsSettingsV1.scopedApprovalPreferences,
          );
          expect(screen.findByTestId(`${deploy}:mode:allowed`)?.props.accessibilityState.checked).toBe(true);
        });
        expect(account.settingsWrites).toHaveLength(1);
        expect(storage.getState().settingsScope).toEqual(otherScope);
        expect(storage.getState().settings.actionsSettingsV1).toEqual(otherSettings.actionsSettingsV1);
      } finally { await screen.unmount(); }
    } finally {
      confirmation.mockRestore();
      storage.setState({ settingsScope, settings, settingsVersion });
      mounted.dispose();
    }
  });

  it.each([
    { parent: 'required' as const, child: 'waived' as const },
    { parent: 'waived' as const, child: 'required' as const },
  ])('shows the canonical stricter preview approval ($parent parent, $child child)', async ({ parent, child }) => {
    const detail = manager({ id: 'preview-child', purpose: 'preview', previewTemplateEnvironmentId: 'template-parent',
      previewRepositoryId: 'repository', previewPullRequestId: '42', previewTargetLinkId: 'preview-runtime' });
    let actionsSettingsV1 = setScopedActionApprovalPreference({ settings: account.persistedSettings.actionsSettingsV1,
      actionId: 'deployments.deploy', scope: { kind: 'environment', environmentId: 'template-parent' },
      surface: 'agent', mode: parent });
    actionsSettingsV1 = setScopedActionApprovalPreference({ settings: actionsSettingsV1,
      actionId: 'deployments.deploy', scope: { kind: 'environment', environmentId: 'preview-child' },
      surface: 'agent', mode: child });
    await account.dispose();
    account = await createSecretSettingsTestHarness({ settings: settingsParse({ actionsSettingsV1 }) });
    const screen = await renderScreen(<DeploymentPermissionsPanel detail={detail as never}
      machineName={() => 'vps-1'} editing={editing().value as never} />);
    try {
      const deploy = `${prefix}.approvals.deployments.deploy`;
      expect(screen.findByTestId(`${deploy}:mode:ask_first`)?.props.accessibilityState.checked).toBe(true);
      const allowed = screen.findByTestId(`${deploy}:mode:allowed`);
      if (parent === 'required') expect(allowed).toBeNull();
      else expect(allowed?.props.accessibilityState.checked).toBe(false);
      expect(screen.findByTestId(`${deploy}.loosening`)).toBeNull();
    } finally { await screen.unmount(); }
  });

  it('writes one Environment-scoped approval from the row, and reads one an agent wrote through the same Action once the person approved it', async () => {
    const detail = manager();
    const screen = await renderScreen(
      <DeploymentPermissionsPanel
        detail={detail as never}
        machineName={() => 'vps-1'}
        editing={editing().value as never}
      />,
    );
    const deploy = `${prefix}.approvals.deployments.deploy`;
    expect(
      screen.findByTestId(`${deploy}:mode:default`)?.props.accessibilityState
        .checked,
    ).toBe(true);

    // Person path: Allowed on Deploy writes exactly this Environment's agent waiver.
    await screen.pressByTestIdAsync(`${deploy}:mode:allowed`);
    await vi.waitFor(() =>
      expect(
        account.persistedSettings.actionsSettingsV1.scopedApprovalPreferences,
      ).toEqual([
        {
          actionId: 'deployments.deploy',
          scope: environmentScope(detail.environment.id),
          approvalRequiredSurfaces: [],
          approvalWaivedSurfaces: ['agent'],
        },
      ]),
    );
    expect(
      account.persistedSettings.actionsSettingsV1.actions['deployments.deploy'],
    ).toBeUndefined();

    // Agent path: the same Action, scoped to this Environment, shows on the Promote row.
    const result = await createDefaultActionExecutor().execute(
      'actions.policy.set',
      {
        actionId: 'deployments.promote',
        audience: 'agent',
        scope: environmentScope(detail.environment.id),
        mode: 'ask_first',
      },
      { surface: 'agent', serverId: account.scope.serverId },
    );
    // An agent asks the person before it changes what agents may do; nothing changes until they say yes.
    expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created', actionId: 'actions.policy.set' } });
    const { artifactId } = (result as { result: { artifactId: string } }).result;
    expect(account.persistedSettings.actionsSettingsV1.scopedApprovalPreferences).toHaveLength(1);
    expect(await createDefaultActionExecutor().execute('approval.request.decide', { artifactId, decision: 'approve' },
      { surface: 'ui', authority: 'present_user', serverId: account.scope.serverId })).toMatchObject({ ok: true });
    await vi.waitFor(() =>
      expect(
        screen.findByTestId(
          `${prefix}.approvals.deployments.promote:mode:ask_first`,
        )?.props.accessibilityState.checked,
      ).toBe(true),
    );
    await screen.unmount();
  });

});

describe('Environment → Permissions: approvals read as what the person does (PAGE-ACCEPT-85 D10)', () => {
  it('titles each row by the operation, with a consequence line, not by the Action spec title', async () => {
    const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
    const { ActionScopedApprovalRow } = await import('@/components/settings/actions/ActionScopedApprovalRow');
    const screen = await renderScreen(<DeploymentPermissionsPanel detail={manager() as never}
      machineName={() => 'vps-1'} editing={null} />);
    const rows = screen.findAllByType(ActionScopedApprovalRow);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const actionId = String(row.props.testIDPrefix).replace(`${prefix}.approvals.`, '');
      expect(row.props.title).not.toBe(getActionSpec(actionId as never).title);
      expect(row.props.subtitle).toEqual(expect.any(String));
    }
    await screen.unmount();
  });
});

describe('Environment → Permissions: the owner\'s own record of who may deploy', () => {
  it.each([
    { mode: 'members' as const, recorded: 'has no entry for the Environment', before: null, sent: 1 },
    { mode: 'members' as const, recorded: 'still names other people', before: ['zoe'], sent: 1 },
    { mode: 'managers' as const, recorded: 'still names other people', before: ['zoe'], sent: 1 },
    { mode: 'managers' as const, recorded: 'has no entry for the Environment', before: null, sent: 0 },
  ])('sends the same choice ($mode) $sent times while the record $recorded, and then no more', async ({ mode, before: older, sent }) => {
    const { recordItemShare } = await import('@/sync/ops/teams/shareRecordTransport');
    const { createAccountKvHttpFixture } = await import('@/dev/testkit/fixtures/accountKvHttpFixture');
    await account.dispose();
    account = await createSecretSettingsTestHarness({ mode: 'e2ee' });
    const { scope } = account;
    // The Home keeps the Account's encrypted records; everything above it is real.
    const kv = createAccountKvHttpFixture();
    const home = account.request.getMockImplementation()!;
    account.request.mockImplementation(async (input, init) => await kv.handleFetch(input, init) ?? await home(input, init));
    if (older) await recordItemShare(scope, 'artifact', { id: 'environment-deployers:environment-1',
      audience: { accountIds: older, teamIds: [], groupIds: [] } });
    const writes = () => kv.readRequests().filter(request => request.path === '/v1/kv').length;
    const reads = () => kv.readRequests().length - writes();
    const detail = manager({ id: 'environment-1', serverId: scope.serverId, deployerMode: mode, owner: { kind: 'account', accountId: scope.accountId } });
    // The update Action keeps the record in the same press.
    const saved = vi.fn(async (..._args: unknown[]) => {
      await recordItemShare(scope, 'artifact', { id: 'environment-deployers:environment-1',
        audience: { accountIds: mode === 'members' ? ['project-members:deploy'] : [], teamIds: [], groupIds: [] } });
      return { ok: true as const };
    });
    const { updateEnvironment, value } = editing(saved);
    const screen = await renderScreen(<DeploymentPermissionsPanel detail={detail as never} machineName={() => 'vps-1'} editing={value as never} />);
    try {
      const opened = reads();
      await screen.pressByTestIdAsync(`${prefix}.deployers:${mode}`);
      await vi.waitFor(() => expect(updateEnvironment.mock.calls.map(call => call[1])).toEqual(Array(sent).fill({ deployerMode: mode })));
      await vi.waitFor(() => expect(writes()).toBe((older ? 1 : 0) + sent));
      await vi.waitFor(() => expect(reads()).toBeGreaterThan(opened));
      const before = reads();
      await screen.pressByTestIdAsync(`${prefix}.deployers:${mode}`);
      await vi.waitFor(() => expect(reads()).toBeGreaterThan(before));
      await act(async () => {});
      expect(updateEnvironment).toHaveBeenCalledTimes(sent);
    } finally { await screen.unmount(); }
  });
});

describe('Environment → Permissions: chosen people', () => {
  it.each([
    { what: 'an app built from code', definition: { kind: 'repository', ref: 'main' }, mode: 'chosen', placedBy: 'viewer', shown: true },
    { what: 'a repository on a separate-user builder', definition: { kind: 'repository', ref: 'main' }, mode: 'chosen', placedBy: 'viewer', separateUsers: true, shown: false },
    { what: 'a ready image', definition: { kind: 'stored' }, mode: 'chosen', placedBy: 'viewer', shown: false },
    { what: 'an app a colleague put on this computer', definition: { kind: 'repository', ref: 'main' }, mode: 'chosen', placedBy: 'colleague', shown: false },
    { what: 'an app only its owner deploys', definition: { kind: 'repository', ref: 'main' }, mode: 'managers', placedBy: 'viewer', shown: false },
  ])('says whose computer the deploys build on: $what', async ({ definition, mode, placedBy, separateUsers, shown }) => {
    const { t } = await import('@/text');
    const { storage } = await import('@/sync/domains/state/storage');
    const base = manager({ serverId: account.scope.serverId, buildMachineId: 'builder', deployerMode: mode, deployerPrincipals: [],
      owner: { kind: 'account', accountId: account.scope.accountId } });
    storage.getState().applyMachines([
      createMachineFixture({ id: base.environment.controllerMachineId! }),
      createMachineFixture({ id: 'builder', installationId: 'installation-a', metadata: createMachineMetadataFixture({
        platform: 'linux', ...(separateUsers ? { agentIsolation: { enabled: true, memberProvisioning: 'linuxUsersV1' } } : {}),
      }) }),
    ], true, { sourceServerId: account.scope.serverId });
    const detail = { ...base, content: { ...base.content, definition },
      runtimeTargetLink: createDeploymentTargetLinkHeaderV1({ targetKind: 'ownServer',
        createdByAccountId: placedBy === 'viewer' ? account.scope.accountId : 'colleague-account' }) };
    const screen = await renderScreen(<DeploymentPermissionsPanel detail={detail as never}
      machineName={() => 'vps-1'} editing={editing().value as never} />);
    try {
      const sentence = t('projects.deployments.deployersBuildHere', { machine: 'vps-1' });
      expect(screen.getTextContent().includes(sentence)).toBe(shown);
    } finally { await screen.unmount(); }
  });

  it.each([
    { what: 'chosen people on an own server', mode: 'chosen', targetKind: 'ownServer', shown: true },
    { what: 'only managers', mode: 'managers', targetKind: 'ownServer', shown: false },
    { what: 'a platform', mode: 'chosen', targetKind: 'cloudflare-workers', shown: false },
  ])('says that deployers need the computer too, and leads to sharing it: $what', async ({ mode, targetKind, shown }) => {
    const { t } = await import('@/text');
    const { storage } = await import('@/sync/domains/state/storage');
    const base = manager({ serverId: account.scope.serverId, deployerMode: mode, deployerPrincipals: [],
      owner: { kind: 'account', accountId: account.scope.accountId } });
    storage.getState().applyMachines([createMachineFixture({ id: base.environment.controllerMachineId!,
      access: { role: 'manage', custodian: { accountId: account.scope.accountId } } } as never)], true, { sourceServerId: account.scope.serverId });
    const screen = await renderScreen(<DeploymentPermissionsPanel detail={{ ...base,
      runtimeTargetLink: createDeploymentTargetLinkHeaderV1(targetKind === 'ownServer' ? { targetKind }
        : { targetKind, machines: [], members: [], source: { kind: 'plugin', contribution: { pluginId: 'com.example.deploy', localId: 'hosting' } } }) } as never} machineName={() => 'vps-1'} editing={editing().value as never} />);
    try {
      expect(screen.getTextContent().includes(t('projects.deployments.overviewStatus.deployersNeedComputer'))).toBe(shown);
      const row = screen.findByTestId(`${prefix}.computer`);
      expect(Boolean(row)).toBe(shown);
      expect(typeof row?.props.onPress).toBe(shown ? 'function' : 'undefined');
    } finally { await screen.unmount(); }
  });

  it('offers Chosen people only where there is a Team to choose from', async () => {
    const { SegmentedChoiceItem } =
      await import('@/components/ui/lists/SegmentedChoiceItem');
    const personal = await renderScreen(
      <DeploymentPermissionsPanel
        detail={manager() as never}
        machineName={() => 'vps-1'}
        editing={editing().value as never}
      />,
    );
    const options = (screen: typeof personal) =>
      screen
        .findAllByType(SegmentedChoiceItem)
        .find((node) => node.props.testID === `${prefix}.deployers`)
        ?.props.options.map((option: { id: string }) => option.id);
    expect(options(personal)).toEqual(['managers', 'members']);
    await personal.unmount();
    const team = await renderScreen(
      <DeploymentPermissionsPanel
        detail={manager({ owner: { kind: 'team', teamId: 'team-a' } }) as never}
        machineName={() => 'vps-1'}
        editing={editing().value as never}
      />,
    );
    expect(options(team)).toEqual(['managers', 'members', 'chosen']);
    await team.unmount();
  });

  it('shows distinct names for two saved groups selected from the same Team', async () => {
    await account.dispose();
    const teamId = 'team-a';
    const groups = [
      teamGroupFixture({ id: 'group-ops', teamId, name: 'Operations' }),
      teamGroupFixture({ id: 'group-release', teamId, name: 'Release' }),
    ];
    const request = bindHomeDomainActionHttpRequestV1('teams.groups.list', { v: 1, teamId, archived: 'active' });
    account = await createSecretSettingsTestHarness({ handleRequest: async (path, init) =>
      path === request.path && init?.method === request.method ? Response.json({ items: groups, nextCursor: null }) : null });
    const detail = manager({ owner: { kind: 'team', teamId }, deployerMode: 'chosen',
      deployerPrincipals: groups.map(group => ({ kind: 'group', teamId, groupId: group.id })) });
    const screen = await renderScreen(<DeploymentPermissionsPanel detail={detail as never} machineName={() => 'vps-1'}
      editing={editing().value as never} />);
    try {
      await vi.waitFor(() => {
        expect(screen.getTextContent()).toContain('Operations');
        expect(screen.getTextContent()).toContain('Release');
      });
    } finally { await screen.unmount(); }
  });

  it('removes one chosen person through deployments.environments.update with the remaining principals', async () => {
    const principals = [
      { kind: 'account', accountId: 'account-ana' },
      { kind: 'group', teamId: 'team-a', groupId: 'group-ops' },
    ];
    const detail = manager({
      owner: { kind: 'team', teamId: 'team-a' },
      deployerMode: 'chosen',
      deployerPrincipals: principals,
    });
    const { updateEnvironment, value } = editing();
    const screen = await renderScreen(
      <DeploymentPermissionsPanel
        detail={detail as never}
        machineName={() => 'vps-1'}
        editing={value as never}
      />,
    );
    expect(
      screen.findByTestId(`${prefix}.chosen.group.group-ops`),
    ).not.toBeNull();
    await screen.pressByTestIdAsync(
      `${prefix}.chosen.account.account-ana.remove`,
    );
    expect(updateEnvironment).toHaveBeenCalledExactlyOnceWith(
      detail.environment,
      { deployerMode: 'chosen', deployerPrincipals: [principals[1]] },
    );
    await screen.unmount();
  });

  it('opens an empty chosen list before saving, so the first pick saves the mode and the person at once', async () => {
    const { SegmentedChoiceItem } =
      await import('@/components/ui/lists/SegmentedChoiceItem');
    const detail = manager({ owner: { kind: 'team', teamId: 'team-a' } });
    const { updateEnvironment, value } = editing();
    const screen = await renderScreen(
      <DeploymentPermissionsPanel
        detail={detail as never}
        machineName={() => 'vps-1'}
        editing={value as never}
      />,
    );
    const deployers = screen
      .findAllByType(SegmentedChoiceItem)
      .find((node) => node.props.testID === `${prefix}.deployers`);
    await act(async () => deployers!.props.onChange('chosen'));
    expect(updateEnvironment).not.toHaveBeenCalled();
    expect(screen.findByTestId(`${prefix}.chosen.empty`)).not.toBeNull();
    expect(screen.findByTestId(`${prefix}.chosen.add`)).not.toBeNull();
    await screen.unmount();
  });
});


describe('Environment → Permissions: recorded platform access', () => {
  it.each(['account', 'team'] as const)('discloses the selected runtime %s principal separately from provider scope', async (kind) => {
    const { Item } = await import('@/components/ui/lists/Item');
    const { t } = await import('@/text');
    const principal = kind === 'account'
      ? { kind, accountId: 'linker-alice', purpose: { consumer: { pluginId: 'com.example.deploy', localId: 'inspect' }, purpose: 'deploy' },
          target: { kind: 'account' as const, account: { service: { pluginId: 'com.example.deploy', localId: 'hosting' }, accountId: 'saved-connection' } } }
      : { kind, teamId: 'team-release', purpose: { consumer: { pluginId: 'com.example.deploy', localId: 'inspect' }, purpose: 'deploy' },
          selection: { source: 'team_resource' as const, resourceId: 'team-credential', deliveryMode: 'brokered' as const } };
    const link = createDeploymentTargetLinkHeaderV1({ id: 'selected-runtime', targetKind: 'web', machines: [], members: [], source: { kind: 'plugin', contribution: { pluginId: 'com.example.deploy', localId: 'hosting' } } });
    const data = createDeploymentTargetLinkHeaderV1({ id: 'data-link', role: 'data', targetKind: 'database', machines: [], members: [], source: { kind: 'plugin', contribution: { pluginId: 'com.example.database', localId: 'database' } } });
    const detail = { ...manager(), runtimeTargetLink: link, targetLinks: [
      { targetLink: data, content: { providerIdentity: { providerAccountId: 'wrong-provider', providerResourceId: 'wrong-project', providerEnvironment: 'wrong-scope' } } },
      { targetLink: link, content: { credentialPrincipal: principal, providerIdentity: {
          providerAccountId: 'release-org', providerResourceId: 'website', providerEnvironment: 'branch:release' },
          providerEnvironment: { kind: 'native' as const, selection: { kind: 'preview', gitBranch: 'release' } } } },
    ] };
    const screen = await renderScreen(<DeploymentPermissionsPanel detail={detail as never}
      machineName={() => 'vps-1'} />);
    try {
      const rows = screen.findAllByType(Item);
      const row = (id: string) => rows.find(node => node.props.testID === `${prefix}.platform.${id}`)?.props;
      expect(row('principal')).toBeDefined();
      expect(row('principal')?.detail).toContain(kind === 'account' ? 'alice' : t('shareSheet.team'));
      expect(row('principal')?.detail).not.toContain(t('shareSheet.you'));
      expect(row('principal')?.subtitle).toBe(t(kind === 'account'
        ? 'projects.deployments.platformLink.personalAccessDependency' : 'projects.deployments.platformLink.teamAccessDependency'));
      expect(row('providerAccount')?.detail).toBe('release-org');
      expect(row('providerProject')?.detail).toBe('website');
      expect(row('providerScope')?.detail).toBe('branch:release');
    } finally { await screen.unmount(); }
  });

  it('does not borrow a data link principal when runtime content is unavailable', async () => {
    const detail = { ...manager(), targetLinks: [{ targetLink: createDeploymentTargetLinkHeaderV1({ role: 'data', targetKind: 'database', machines: [], members: [], source: { kind: 'plugin', contribution: { pluginId: 'com.example.database', localId: 'database' } } }),
      content: {
        credentialPrincipal: { kind: 'account' as const, accountId: 'data-owner',
          purpose: { consumer: { pluginId: 'com.example.database', localId: 'inspect' }, purpose: 'database' },
          target: { kind: 'account' as const, account: { service: { pluginId: 'com.example.database', localId: 'database' }, accountId: 'data-connection' } } },
        providerEnvironment: { kind: 'native' as const, selection: { branchId: 'main' } },
        providerIdentity: { providerAccountId: 'data-org', providerResourceId: 'database', providerEnvironment: 'main' },
      } }] };
    const screen = await renderScreen(<DeploymentPermissionsPanel detail={detail as never}
      machineName={() => 'vps-1'} />);
    try { expect(screen.findByTestId(`${prefix}.platform`)).toBeNull(); }
    finally { await screen.unmount(); }
  });
});

const { presentMachineAuthorityV1 } = await import('@happier-dev/protocol/machines/machineAuthorityV1');
const { EnvironmentAgentPowerNoticeView } = await import('./DeploymentPermissionsPanel');

describe('Environment → Permissions: agents with administrator power (lab d2 access, P40-R33)', () => {
  const root = { version: 1, observedAt: 1, daemonUid: 0, daemonUsername: 'root', daemonPrimaryGroup: 'root',
    daemonIdentity: 'root', rootEquivalentGroups: [], groupMembership: { state: 'current' },
    passwordlessSudoToRoot: 'allowed', managedDropIn: 'absent' } as const;
  const notice = 'project-deployments.environment.permissions.agentPower';

  it('says agents on the controller have administrator power, and leads to turning isolation on', async () => {
    const onTurnOn = vi.fn();
    const authority = presentMachineAuthorityV1({ freshness: 'current', observation: root as never,
      isolation: { kind: 'disabled' }, platform: 'linux' });
    const screen = await renderScreen(<EnvironmentAgentPowerNoticeView authority={authority} machine="vps-2" onTurnOn={onTurnOn} />);
    expect(screen.findByTestId(notice)).not.toBeNull();
    await screen.pressByTestIdAsync(`${notice}.turnOn`);
    expect(onTurnOn).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });

  it('names the power without a way to change it for somebody who does not manage the Machine', async () => {
    const authority = presentMachineAuthorityV1({ freshness: 'current', observation: root as never,
      isolation: { kind: 'disabled' }, platform: 'linux' });
    const screen = await renderScreen(<EnvironmentAgentPowerNoticeView authority={authority} machine="vps-2" onTurnOn={null} />);
    expect(screen.findByTestId(notice)).not.toBeNull();
    expect(screen.findByTestId(`${notice}.turnOn`)).toBeNull();
    await screen.unmount();
  });

  it.each([
    ['isolated agents', { freshness: 'current', observation: root, isolation: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' }, platform: 'linux' }],
    ['an offline Machine', { freshness: 'stale', observation: root, isolation: { kind: 'disabled' }, platform: 'linux' }],
  ] as const)('stays quiet for %s', async (_case, input) => {
    const screen = await renderScreen(<EnvironmentAgentPowerNoticeView authority={presentMachineAuthorityV1(input as never)}
      machine="vps-2" onTurnOn={() => {}} />);
    expect(screen.findByTestId(notice)).toBeNull();
    await screen.unmount();
  });
});

describe('Environment → Permissions: target-link Artifact sharing (Q020)', () => {
  it('opens DocumentShareSheet with the Link contentArtifactId, name, kindLabel, and matching scope for a manager', async () => {
    const { Modal } = await import('@/modal');
    const { t } = await import('@/text');
    const { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } = await import('@happier-dev/deployment-protocol/v1');
    const showModal = vi.spyOn(Modal, 'show').mockReturnValue('share-modal-id');
    const dataLink = createDeploymentTargetLinkHeaderV1({
      id: 'data-link-1',
      role: 'data',
      targetKind: 'database',
      machines: [],
      members: [],
      source: { kind: 'plugin', contribution: { pluginId: 'com.example.database', localId: 'database' } },
      contentArtifactId: 'artifact-data-link-42',
    });
    const detail = {
      ...manager({
        serverId: account.scope.serverId,
        owner: { kind: 'team', teamId: 'team-a' },
        projectSourceId: 'source-team-app',
      }),
      targetLinks: [{
        targetLink: dataLink,
        content: {
          providerIdentity: {
            providerAccountId: 'team-org',
            providerResourceId: 'orders-db',
            providerEnvironment: 'production',
          },
        },
      }],
    };
    const screen = await renderScreen(
      <DeploymentPermissionsPanel
        detail={detail as never}
        machineName={() => 'vps-1'}
        editing={editing().value as never}
      />,
    );
    try {
      const shareDescription = t('projects.deployments.targetLinkShareDescription');
      expect(screen.findByTestId(`${prefix}.targetLinks`)).not.toBeNull();
      expect(screen.getTextContent()).toContain(shareDescription);
      const shareTestId = `${prefix}.targetLinks.${dataLink.id}.share`;
      expect(screen.findByTestId(shareTestId)).not.toBeNull();
      // A native press carries the pressed row as a measurable currentTarget; the renderer boundary has no event.
      const trigger = { measureInWindow: () => {} };
      await act(async () => {
        (screen.findByTestId(shareTestId)!.props as { onPress: (event: unknown) => void }).onPress({ currentTarget: trigger });
      });
      const modalConfig = showModal.mock.calls
        .map(([config]) => config as { chrome?: { testID?: string; title?: string; subtitle?: string; anchor?: unknown }; props?: Record<string, unknown> })
        .find((config) => config.chrome?.testID === 'document-share-modal');
      expect(modalConfig).toBeDefined();
      // The share card hangs from the row that opened it on wide layouts, like every other Share entry point.
      expect(modalConfig?.chrome?.anchor).toMatchObject({ kind: 'view' });
      expect(modalConfig?.chrome?.title).toBe(t('shareSheet.documents.shareTitle', { name: 'orders-db' }));
      expect(modalConfig?.chrome?.subtitle).toContain(t('projects.deployments.services.columnDatabase'));
      expect(modalConfig?.props).toMatchObject({
        artifactId: 'artifact-data-link-42',
        kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
        description: shareDescription,
        scope: { serverId: account.scope.serverId, accountId: account.scope.accountId },
      });
      expect(modalConfig?.props?.artifactId).not.toBe(detail.environment.projectSourceId);
      expect(modalConfig?.props?.artifactId).not.toBe(detail.environment.contentArtifactId);
    } finally {
      showModal.mockRestore();
      await screen.unmount();
    }
  });

  it('labels ownServer runtime links with Compose (not Platform) and plugin runtime links with Platform', async () => {
    const { Modal } = await import('@/modal');
    const { t } = await import('@/text');
    const { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } = await import('@happier-dev/deployment-protocol/v1');
    const showModal = vi.spyOn(Modal, 'show').mockReturnValue('share-modal-id');
    const hostLink = createDeploymentTargetLinkHeaderV1({
      id: 'runtime-host',
      role: 'runtime',
      targetKind: 'ownServer',
      contentArtifactId: 'artifact-host-runtime',
    });
    const pluginLink = createDeploymentTargetLinkHeaderV1({
      id: 'runtime-plugin',
      role: 'runtime',
      targetKind: 'web',
      machines: [],
      members: [],
      source: { kind: 'plugin', contribution: { pluginId: 'com.example.deploy', localId: 'hosting' } },
      contentArtifactId: 'artifact-plugin-runtime',
    });
    const detail = {
      ...manager({ serverId: account.scope.serverId }),
      targetLinks: [
        { targetLink: hostLink },
        {
          targetLink: pluginLink,
          content: {
            providerIdentity: {
              providerAccountId: 'org-1',
              providerResourceId: 'web-app',
              providerEnvironment: 'production',
            },
          },
        },
      ],
    };
    const screen = await renderScreen(
      <DeploymentPermissionsPanel
        detail={detail as never}
        machineName={() => 'vps-1'}
        editing={editing().value as never}
      />,
    );
    try {
      await screen.pressByTestIdAsync(`${prefix}.targetLinks.${hostLink.id}.share`);
      const hostModal = showModal.mock.calls.at(-1)?.[0] as { chrome?: { title?: string; subtitle?: string }; props?: Record<string, unknown> };
      expect(hostModal?.chrome?.title).toBe(t('shareSheet.documents.shareTitle', { name: 'vps-1' }));
      expect(hostModal?.chrome?.subtitle).toContain(t('projects.deployments.compose'));
      expect(hostModal?.chrome?.subtitle).not.toContain(t('projects.deployments.platformLink.platform'));
      expect(hostModal?.props).toMatchObject({
        artifactId: 'artifact-host-runtime',
        kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
        scope: { serverId: account.scope.serverId, accountId: account.scope.accountId },
      });

      await screen.pressByTestIdAsync(`${prefix}.targetLinks.${pluginLink.id}.share`);
      const pluginModal = showModal.mock.calls.at(-1)?.[0] as { chrome?: { title?: string; subtitle?: string }; props?: Record<string, unknown> };
      expect(pluginModal?.chrome?.title).toBe(t('shareSheet.documents.shareTitle', { name: 'web-app' }));
      expect(pluginModal?.chrome?.subtitle).toContain(t('projects.deployments.platformLink.platform'));
      expect(pluginModal?.props).toMatchObject({
        artifactId: 'artifact-plugin-runtime',
        kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1,
        scope: { serverId: account.scope.serverId, accountId: account.scope.accountId },
      });
    } finally {
      showModal.mockRestore();
      await screen.unmount();
    }
  });

  it('omits detached, detachedAtMs, and deleted TargetLinks while keeping active links', async () => {
    const activeLink = createDeploymentTargetLinkHeaderV1({
      id: 'link-active',
      contentArtifactId: 'artifact-active',
    });
    const detachedStateLink = createDeploymentTargetLinkHeaderV1({
      id: 'link-detached-state',
      state: 'detached',
      contentArtifactId: 'artifact-detached-state',
    });
    const detachedTimestampLink = createDeploymentTargetLinkHeaderV1({
      id: 'link-detached-ts',
      detachedAtMs: 1_700_000_000_000,
      contentArtifactId: 'artifact-detached-ts',
    });
    const deletedLink = createDeploymentTargetLinkHeaderV1({
      id: 'link-deleted',
      deletedAtMs: 1_700_000_000_001,
      contentArtifactId: 'artifact-deleted',
    });
    const detail = {
      ...manager({ serverId: account.scope.serverId }),
      targetLinks: [
        { targetLink: activeLink },
        { targetLink: detachedStateLink },
        { targetLink: detachedTimestampLink },
        { targetLink: deletedLink },
      ],
    };
    const screen = await renderScreen(
      <DeploymentPermissionsPanel
        detail={detail as never}
        machineName={() => 'vps-1'}
        editing={editing().value as never}
      />,
    );
    try {
      expect(screen.findByTestId(`${prefix}.targetLinks.${activeLink.id}.share`)).not.toBeNull();
      expect(screen.findByTestId(`${prefix}.targetLinks.${detachedStateLink.id}.share`)).toBeNull();
      expect(screen.findByTestId(`${prefix}.targetLinks.${detachedTimestampLink.id}.share`)).toBeNull();
      expect(screen.findByTestId(`${prefix}.targetLinks.${deletedLink.id}.share`)).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it('omits the Link share section when settingsScope.serverId does not match detail.environment.serverId', async () => {
    const detail = manager({ serverId: `${account.scope.serverId}-other` });
    const screen = await renderScreen(
      <DeploymentPermissionsPanel
        detail={detail as never}
        lifetime={null}
        machineName={() => 'vps-1'}
        editing={editing().value as never}
      />,
    );
    try {
      expect(screen.findByTestId(`${prefix}.targetLinks`)).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it('omits the Link share control when the viewer cannot manage', async () => {
    const base = createDeploymentEnvironmentDetailV1();
    const detail = {
      ...base,
      runtimeTargetLink: null,
      memberVersions: {},
      environment: {
        ...base.environment,
        serverId: account.scope.serverId,
        capabilities: {
          ...base.environment.capabilities,
          role: 'reader' as const,
          manage: false,
        },
      },
    };
    const screen = await renderScreen(
      <DeploymentPermissionsPanel detail={detail as never} machineName={() => 'vps-1'} editing={null} />,
    );
    try {
      expect(screen.findByTestId(`${prefix}.targetLinks`)).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it('omits the Link share control when the Link has no contentArtifactId', async () => {
    const base = manager({ serverId: account.scope.serverId });
    const detail = {
      ...base,
      targetLinks: [{
        ...base.targetLinks[0]!,
        targetLink: {
          ...base.targetLinks[0]!.targetLink,
          contentArtifactId: '',
        },
      }],
    };
    const screen = await renderScreen(
      <DeploymentPermissionsPanel
        detail={detail as never}
        machineName={() => 'vps-1'}
        editing={editing().value as never}
      />,
    );
    try {
      expect(screen.findByTestId(`${prefix}.targetLinks`)).toBeNull();
    } finally {
      await screen.unmount();
    }
  });
});

describe('Environment → Permissions: deleted Environment manage gate', () => {
  it('hides deployer edit controls when capabilities.manage is false on a deleted Environment while keeping the manager role label', async () => {
    const { t } = await import('@/text');
    const { SegmentedChoiceItem } =
      await import('@/components/ui/lists/SegmentedChoiceItem');
    const base = manager({
      owner: { kind: 'team', teamId: 'team-a' },
      deployerMode: 'chosen',
      deployerPrincipals: [{ kind: 'account', accountId: 'account-ana' }],
      deletedAtMs: 1_700_000_000_000,
    });
    const detail = {
      ...base,
      environment: {
        ...base.environment,
        capabilities: {
          ...base.environment.capabilities,
          role: 'manager' as const,
          manage: false,
          manageBindings: false,
          manageTargets: false,
          delete: false,
        },
      },
    };
    const screen = await renderScreen(
      <DeploymentPermissionsPanel
        detail={detail as never}
        machineName={() => 'vps-1'}
        editing={editing().value as never}
      />,
    );
    try {
      expect(screen.getTextContent()).toContain(
        t('projects.deployments.roleManager'),
      );
      expect(
        screen
          .findAllByType(SegmentedChoiceItem)
          .find((node) => node.props.testID === `${prefix}.deployers`),
      ).toBeUndefined();
      expect(
        screen.findByTestId(`${prefix}.chosen.account.account-ana.remove`),
      ).toBeNull();
    } finally {
      await screen.unmount();
    }
  });
});
