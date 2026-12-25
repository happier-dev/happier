import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  createMachineFixture,
  flushHookEffects,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import type { DeploymentDraftFrame } from '@/components/projects/deployments/DeploymentEnvironmentDraft';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { NewAppDeploySteps } = await import('./NewAppDeploySteps');
const { captureLazyActionAccountContext } =
  await import('@/sync/ops/actions/actionAccountContext');
const { publishMachineInventoryForTest } =
  await import('@/dev/testkit/harness/machinePresence');
const { storage } = await import('@/sync/domains/state/storageStore');
const { readDeployTargetLastUsed, rememberDeployTargetLastUsed } =
  await import('@/sync/domains/state/deployTargetUiState');
const { createDeploymentTargetsTestPlugin, DEPLOYMENT_TARGETS_TEST_EXECUTION } =
  await import('@/components/projects/deployments/deploymentPlatformTargetPlugin.testFixture');
const { installPortableAccountPluginReleaseForTest } =
  await import('@/dev/testkit/harness/portableAccountPlugin');
await import('@/sync/ops/actions/defaultActionExecutor');

describe('Deploy an app reads the platforms for every source (journey-deploy whereM, catWhere)', () => {
  beforeEach(async () => {
    await homes.reset();
  });
  afterEach(() => {
    standardCleanup();
  });

  it('starts project choices at Setup and Team choices when Owner opens for a new Compose app', async () => {
    const serverId = await homes.addHome({
      name: 'Deploy',
      serverUrl: 'https://deploy-steps-project-choices.test',
      accountId: 'alice',
      serverIdentityId: `srv_${'e'.repeat(32)}`,
      currentAccount: true,
      teamsEnabled: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', {
        body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } },
      });
      homes.answer(serverId, 'POST /v1/teams/list', { body: { ok: true, teams: [], nextCursor: null } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() }),
      ]);
      let frame: DeploymentDraftFrame | null = null;
      function Wizard() {
        const [current, setFrame] = React.useState<DeploymentDraftFrame | null>(null);
        frame = current;
        return <NewAppDeploySteps setupActive={current?.step === 'configure'} serverId={serverId} source={{ kind: 'definition', definitionKind: 'compose' }}
          machineId="runtime" phone={false} steps={{ onFrame: setFrame, onExit: () => {} }} onLeave={() => {}} />;
      }
      const screen = await renderScreen(<Wizard />);
      try {
        await waitForHomeGovernance(() => expect(frame?.step).toBe('where'));
        const readsFor = (path: string) => homes.requests.filter(request => request.path.split('?')[0] === path).length;
        const selectorReads = () => [readsFor('/v1/projects/sources'), readsFor('/v1/teams/list')];
        await flushHookEffects({ cycles: 8 });
        expect(selectorReads(), 'Where selector requests').toEqual([0, 0]);
        await screen.pressByTestIdAsync('project-deployments.draft.target:own-server');
        await waitForHomeGovernance(() => expect(frame?.primary.disabled).toBe(false));
        await act(async () => frame?.press());
        await waitForHomeGovernance(() => expect(frame?.step).toBe('configure'));
        await waitForHomeGovernance(() => expect(readsFor('/v1/projects/sources')).toBe(1));
        await flushHookEffects({ cycles: 8 });
        expect(selectorReads(), 'Setup selector requests before Owner opens').toEqual([1, 0]);
        await screen.pressByTestIdAsync('project-deployments.draft.project.owner.trigger');
        await waitForHomeGovernance(() => expect(selectorReads()).toEqual([1, 1]));
      } finally { await screen.unmount(); }
    } finally { account.dispose(); storage.setState(previous); }
  });

  it('ignores a remembered repository platform for stored Compose and explains the declared requirement', async () => {
    const serverId = await homes.addHome({
      name: 'Deploy',
      serverUrl: 'https://deploy-steps-platforms.test',
      accountId: 'alice',
      serverIdentityId: `srv_${'d'.repeat(32)}`,
      currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const pluginId = 'com.example.steps-platforms';
    const authoredPlugin = createDeploymentTargetsTestPlugin(pluginId);
    const installed = await installPortableAccountPluginReleaseForTest({
      manifest: authoredPlugin.manifest,
      activate: (api) =>
        authoredPlugin.activateAccount(
          api,
          DEPLOYMENT_TARGETS_TEST_EXECUTION.account,
        ),
      accountLifetime: account.accountLifetime,
      publishProjection: true,
    });
    const { manifest, activateAccount } = await import('../../../../../../packages/plugins/deploy-cloudflare/src/index');
    const installedCloudflare = await installPortableAccountPluginReleaseForTest({
      manifest,
      activate: activateAccount,
      accountLifetime: account.accountLifetime,
      publishProjection: true,
    });
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', {
        body: {
          ok: true,
          sources: [],
          coverage: { complete: true, nextCursor: null },
        },
      });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({
          id: 'runtime',
          installationId: 'runtime-installation',
          activeAt: Date.now(),
        }),
      ]);
      const lastUsed = `${manifest.id}/pages`;
      const targetMemory = await import('@/sync/domains/state/deployTargetUiState');
      targetMemory.rememberDeployTargetLastUsed(account.accountLifetime.scope, lastUsed);
      expect(targetMemory.readDeployTargetLastUsed(account.accountLifetime.scope)).toBe(lastUsed);
      const steps = { onFrame: () => {}, onExit: () => {} };
      const screen = await renderScreen(
        <NewAppDeploySteps
          setupActive={false}
          serverId={serverId}
          source={{ kind: 'definition', definitionKind: 'compose' }}
          machineId={null}
          phone={false}
          steps={steps}
          onLeave={() => {}}
        />,
      );
      await waitForHomeGovernance(() =>
        expect(
          screen.findHostByTestId('project-deployments.draft.target:own-server'),
          'the hosted draft shows Where',
        ).not.toBeNull(),
      );
      // Places that can't run this app stay in the grid, disabled, each saying why (lab deploy-target-step-1129 dt12).
      await waitForHomeGovernance(() =>
        expect(screen.findHostByTestId(`project-deployments.draft.target:${lastUsed}`)).not.toBeNull(),
      );
      expect(screen.findHostByTestId('project-deployments.draft.target:own-server')?.props.accessibilityState?.checked,
        'Where selects the only place that can run stored Compose').toBe(true);
      const text = screen.getTextContent();
      const { t } = await import('@/text');
      expect(text).toContain(t('projects.deployments.recommendation.requiresRepositoryMany'));
      expect(text).toContain('Cloudflare Pages');
      expect(text).toContain('Cloudflare Workers');
      expect(text).not.toContain('Alpha runtime');
      for (const id of ['pages', 'workers'])
        expect(screen.findHostByTestId(`project-deployments.draft.target:${manifest.id}/${id}`)?.props.accessibilityState?.disabled).toBe(true);
      await screen.unmount();
    } finally {
      await installedCloudflare.dispose();
      await installed.dispose();
      account.dispose();
      storage.setState(previous);
    }
  });

  it('keeps the explicit Machine over the last-used platform and shows plan facts when that platform is chosen', async () => {
    const serverId = await homes.addHome({ name: 'Deploy plans', serverUrl: 'https://deploy-steps-plans.test', accountId: 'alice',
      serverIdentityId: `srv_${'p'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const pluginId = 'com.example.steps-plans';
    const authoredPlugin = createDeploymentTargetsTestPlugin(pluginId, undefined, { plans: true });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: authoredPlugin.manifest,
      activate: (api) => authoredPlugin.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
      accountLifetime: account.accountLifetime, publishProjection: true });
    const { ProjectSourceRepositorySelectorV1Schema } = await import('@happier-dev/protocol/projects/sources/projectSourceV1');
    const repository = ProjectSourceRepositorySelectorV1Schema.parse({
      provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'alice/app', cloneUrl: 'https://github.com/alice/app.git' }, protocol: 'https' });
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const lastUsed = `${pluginId}/alpha`;
      rememberDeployTargetLastUsed(account.accountLifetime.scope, lastUsed);
      expect(readDeployTargetLastUsed(account.accountLifetime.scope)).toBe(lastUsed);
      let latestFrame = null as import('@/components/projects/deployments/DeploymentEnvironmentDraft').DeploymentDraftFrame | null;
      const screen = await renderScreen(<NewAppDeploySteps setupActive={false} serverId={serverId}
        source={{ kind: 'repository', projectSourceId: 'source-app' }}
        machineId="runtime" phone={false} steps={{ onFrame: (frame) => { latestFrame = frame; }, onExit: () => {} }} onLeave={() => {}} />);
      const alpha = `project-deployments.draft.target:${lastUsed}`;
      const hasMachineField = (testID: string) => (screen.findHostByTestId(testID)
        ?.findAll(child => child.props?.testID === 'project-deployments.draft.machine').length ?? 0) > 0;
      // The row says what the place is; its plans are one Compare plans away, for every place at once (dt12 / deploy-flow-final-1203).
      await waitForHomeGovernance(() => expect(screen.findHostByTestId(alpha), 'the platform row shows').not.toBeNull());
      expect(screen.findHostByTestId(alpha)?.props.accessibilityState?.checked, 'the remembered platform yields to the explicit Machine').toBe(false);
      expect(screen.findHostByTestId('project-deployments.draft.target:own-server')?.props.accessibilityState?.checked).toBe(true);
      expect(screen.findHostByTestId(alpha)?.props.accessibilityHint, 'the row carries the declared description').toContain('Hosting for web apps');
      expect(screen.findHostByTestId('project-deployments.draft.comparePlans')).not.toBeNull();
      const { HappierRadioChoiceList } = await import('@happier-dev/plugin-ui/presentation');
      const rows = () => (screen.findAllByType(HappierRadioChoiceList)
        .find(node => node.props.testIDPrefix === 'project-deployments.draft.target')?.props.options ?? [])
        .map((option: { id: string; tag?: string }) => `${option.id}|${option.tag ?? ''}`);
      const before = rows();
      expect(before.length).toBeGreaterThan(0);
      await screen.pressByTestIdAsync(alpha);
      // Choosing a platform moves only the selection: the choice rows keep their order and tag, and the person's own pick
      // never turns into "Recommended" (DESIGN-ACCEPT-2 W4; deploy-flow-final-1203 f-c1).
      await waitForHomeGovernance(() => expect(screen.findHostByTestId(alpha)?.props.accessibilityState?.checked).toBe(true));
      expect(rows()).toEqual(before);
      // Under deploy-flow-final-1203 (f-c1), only the selected row opens its detail footer; the unchosen Machine row
      // names its Machine in its description and holds no live Machine picker.
      await waitForHomeGovernance(() => expect(
        screen.findHostByTestId('project-deployments.draft.target:own-server')?.props.accessibilityHint,
        'the Machine row names its Machine',
      ).toContain('tester.local'));
      expect(screen.findHostByTestId('project-deployments.draft.target:own-server:footer'), 'unchosen Machine row omits its detail footer').toBeNull();
      expect(hasMachineField('project-deployments.draft.target:own-server:row'), 'unchosen Machine row holds no live picker').toBe(false);
      expect(latestFrame?.runsOn).toMatchObject({ kind: 'platform', title: 'Alpha runtime', pluginId });
      expect(latestFrame?.source).toMatchObject({ title: 'App', note: 'GitHub', repository: true });
      await screen.unmount();
    } finally {
      await installed.dispose();
      account.dispose();
      storage.setState(previous);
    }
  });
  it.each(['empty', 'online'] as const)('keeps the Machine notice back until the first inventory settles, then says it only for no answering Machine (%s)', async settled => {
    const serverId = await homes.addHome({ name: 'Deploy pending', serverUrl: `https://deploy-steps-pending-${settled}.test`, accountId: 'alice',
      serverIdentityId: `srv_${(settled === 'empty' ? 'r' : 's').repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const pluginId = `com.example.steps-pending-${settled}`;
    const authoredPlugin = createDeploymentTargetsTestPlugin(pluginId, undefined, { plans: true });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: authoredPlugin.manifest,
      activate: (api) => authoredPlugin.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
      accountLifetime: account.accountLifetime, publishProjection: true });
    const { ProjectSourceRepositorySelectorV1Schema } = await import('@happier-dev/protocol/projects/sources/projectSourceV1');
    const repository = ProjectSourceRepositorySelectorV1Schema.parse({
      provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'alice/app', cloneUrl: 'https://github.com/alice/app.git' }, protocol: 'https' });
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        // A Home deploys only the person's own repository Project itself; a Team's needs an answering Machine.
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'team', teamId: 'team-app' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      const screen = await renderScreen(<NewAppDeploySteps setupActive={false} serverId={serverId}
        source={{ kind: 'repository', projectSourceId: 'source-app' }}
        machineId={null} phone={false} steps={{ onFrame: () => {}, onExit: () => {} }} onLeave={() => {}} />);
      const alpha = `project-deployments.draft.target:${pluginId}/alpha`;
      await waitForHomeGovernance(() => expect(screen.findHostByTestId(alpha)).not.toBeNull());
      await screen.pressByTestIdAsync(alpha);
      // The Home has not answered with its Machines yet: unknown is not "none online".
      expect(screen.findByTestId('project-deployments.draft.platformNeedsMachine')).toBeNull();
      await publishMachineInventoryForTest(account.accountLifetime.scope, settled === 'empty' ? []
        : [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      if (settled === 'empty') {
        await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft.platformNeedsMachine')).not.toBeNull());
      } else {
        await waitForHomeGovernance(() => expect(
          screen.findHostByTestId('project-deployments.draft.target:own-server')?.props.accessibilityHint,
        ).toContain('tester.local'));
        expect(screen.findByTestId('project-deployments.draft.platformNeedsMachine')).toBeNull();
      }
      await screen.unmount();
    } finally {
      await installed.dispose();
      account.dispose();
      storage.setState(previous);
    }
  });

  it('says why a platform needs an online Machine and leads to adding one when none is online (PAGE-ACCEPT-176 R8-D6)', async () => {
    const serverId = await homes.addHome({ name: 'Deploy offline', serverUrl: 'https://deploy-steps-offline.test', accountId: 'alice',
      serverIdentityId: `srv_${'q'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const pluginId = 'com.example.steps-offline';
    const authoredPlugin = createDeploymentTargetsTestPlugin(pluginId, undefined, { plans: true });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: authoredPlugin.manifest,
      activate: (api) => authoredPlugin.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
      accountLifetime: account.accountLifetime, publishProjection: true });
    const { ProjectSourceRepositorySelectorV1Schema } = await import('@happier-dev/protocol/projects/sources/projectSourceV1');
    const repository = ProjectSourceRepositorySelectorV1Schema.parse({
      provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'alice/app', cloneUrl: 'https://github.com/alice/app.git' }, protocol: 'https' });
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        // A Home deploys only the person's own repository Project itself; a Team's needs an answering Machine.
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'team', teamId: 'team-app' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'away', installationId: 'away-installation', active: false })]);
      const screen = await renderScreen(<NewAppDeploySteps setupActive={false} serverId={serverId}
        source={{ kind: 'repository', projectSourceId: 'source-app' }}
        machineId={null} phone={false} steps={{ onFrame: () => {}, onExit: () => {} }} onLeave={() => {}} />);
      const alpha = `project-deployments.draft.target:${pluginId}/alpha`;
      await waitForHomeGovernance(() => expect(screen.findHostByTestId(alpha)).not.toBeNull());
      await screen.pressByTestIdAsync(alpha);
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft.platformNeedsMachine')).not.toBeNull());
      await screen.pressByTestIdAsync('project-deployments.draft.platformNeedsMachine.add');
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft.createMachine')).not.toBeNull());
      await screen.unmount();
    } finally {
      await installed.dispose();
      account.dispose();
      storage.setState(previous);
    }
  });
});
