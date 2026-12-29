import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { PROJECT_SOURCE_SETUP_REQUIREMENTS_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { OpenProjectInputV1Schema, type OpenProjectInputV1 } from '@happier-dev/protocol/projects/openProjectV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { MACHINE_SETUP_PLAN_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import {
  MachineSetupPlanInputV1Schema, MachineSetupPlanResultV1Schema,
  type MachineSetupPlanInputV1,
} from '@happier-dev/protocol/machines/managed/actionsV1';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import {
  applyProjectAccountRowsFixture,
  createMachineFixture,
  renderScreen,
  standardCleanup,
  teamPolicyFixture,
  teamSummaryFixture,
} from '@/dev/testkit';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { t } from '@/text';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { teamProjectSourceFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { createServerScopedMachineRpcBoundaryMock } from '@/dev/testkit/mocks/serverScopedRpc';
import { machineAdministrationTargetPreferencesFixture } from '@/dev/testkit/fixtures/machineAdministrationFixture';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
const route = vi.hoisted(() => ({
  push: vi.fn(),
  params: {} as Record<string, string>,
}));
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock({ params: () => route.params, router: { push: route.push } }).module;
});
// The Machine's daemon is the boundary: its contribution projection and the GitHub CLI's reported sign-in.
const daemon = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock(
  '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc',
  () => createServerScopedMachineRpcBoundaryMock(daemon.rpc),
);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } =
  await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot } =
  await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { resolveServerProfileScopeIdForIdentifier } =
  await import('@/sync/domains/server/serverProfiles');
const { invalidateTeamsSnapshotsForServer } =
  await import('@/sync/store/teams/teamsSnapshots');
const { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } = await import('@/sync/domains/machines/administration/selectionPreferences');
const { TeamSetupScreen } = await import('./TeamSetupScreen');
const { TeamSetupPlanProvider } = await import('./TeamSetupPlanProvider');
const { createFrontDoorActionExecute } =
  await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
beforeEach(async () => {
  await homes.reset();
  daemon.rpc.mockReset();
  route.push.mockClear();
  route.params = {};
});
afterEach(async () => {
  standardCleanup();
  await homes.reset();
});

/**
 * A cold Team Setup for one GitHub Source on the person's remembered Machine, whose daemon reports the GitHub CLI
 * signed in (one Machine id per test: the sign-in owner keeps reports per Machine for the app's lifetime) with a connected account available. `statusAnswered` holds that report back to order it after the plan.
 */
async function openColdSetup(machineId: string, statusAnswered: Promise<void> = Promise.resolve(), options: Readonly<{ offline?: boolean; countColdOpen?: boolean; requirementsDisabled?: boolean;
  repositories?: readonly string[];
  occupiedPath?: string;
  anotherMachineId?: string;
  refuse?: string;
  requestSetupApproval?: string;
  retryMachinePlan?: Promise<void>;
  repositoryFreeSource?: boolean;
}> = {}) {
  let statusRequested: () => void = () => {};
  const requested = new Promise<void>((resolve) => { statusRequested = resolve; });
  const serverId = await homes.addHome({
    name: 'Setup Home',
    serverUrl: 'https://setup-sign-ins.example.test',
    serverIdentityId: 'srv_setup_sign_ins',
    accountId: 'member',
    currentAccount: true,
    teamsEnabled: true,
    credentialResourcesEnabled: options.countColdOpen,
  });
  const scope = {
    serverId: resolveServerProfileScopeIdForIdentifier(serverId),
    accountId: 'member',
  };
  storage.getState().activateProfileScope(scope);
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  const team = teamSummaryFixture({
    id: 'acme',
    name: 'Acme',
    policy: teamPolicyFixture(options.retryMachinePlan ? {
      managedDefaultsStatus: 'available',
      managedDefaults: { team: { placement: { kind: 'preset', homeId: 'srv_setup_sign_ins', presetId: 'member-tools' } }, groups: {} },
    } : { managedDefaults: null }),
  });
  homes.answer(serverId, '/v1/teams/get', { body: team });
  const effects: MachineSetupPlanInputV1[] = [];
  if (options.retryMachinePlan) {
    homes.answer(serverId, '/v1/machines/presets/recipient-census', {
      body: { kind: 'ready', contentEncryptionMode: 'plain', recipients: [] },
    });
    homes.answer(serverId, '/v1/machines/presets/get', { body: { kind: 'found',
      preset: createPlainManagedMachinePresetFixture({
        id: 'member-tools', homeId: 'srv_setup_sign_ins', revision: 7, name: 'Team tools',
        owner: { kind: 'team', teamId: team.id }, setup: {},
      }),
    } });
    const baseline = MachineSetupPlanResultV1Schema.parse({
      desiredRevision: 3, sources: [{ kind: 'direct', setup: {} }], support: [], exclusions: [],
    });
    const actionId = MACHINE_SETUP_PLAN_ACTION_ID_V1;
    homes.answer(serverId, `POST /v1/actions/${actionId}`, { select: input => {
      const request = MachineSetupPlanInputV1Schema.parse(Reflect.get(Object(input), 'input'));
      const envelope = { v: 1, actionId, requestId: Reflect.get(Object(input), 'requestId') };
      if (request.mode !== 'effects') {
        return { body: { ...envelope, execution: { ok: true, result: baseline } } };
      }
      effects.push(request);
      if (effects.length === 1) return { body: { ...envelope,
        execution: { ok: false, errorCode: 'machine_offline', error: 'Machine did not answer the plan' },
      } };
      return { respondAfter: options.retryMachinePlan, body: { ...envelope, execution: { ok: true,
        result: MachineSetupPlanResultV1Schema.parse({ ...baseline, sources: request.sources, recipePlans: [], review: {
          target: { homeId: request.homeId, machineId: request.machineId },
          administratorRequired: false, downtime: 'none', presetUpdateEffects: { toolchain: false, scripts: [] },
        } }),
      } } };
    } });
  }
  const summary = bindHomeDomainActionHttpRequestV1(
    TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1,
    { v: 1, teamId: team.id },
  );
  homes.answer(serverId, summary.path, {
    body: { teamId: team.id, kinds: [] },
  });
  if (options.countColdOpen) homes.answer(serverId, TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, {
    body: { resources: [], nextCursor: null, failures: [] },
  });
  const sourceIds = options.repositories ?? (options.countColdOpen ? ['acme-web', 'acme-app', 'acme-docs'] : ['acme-web']);
  const setupArtifactId = 'acme-docs-setup';
  const sources = sourceIds.map(id => {
    const source = teamProjectSourceFixture({ id, name: id, nameWithOwner: options.repositories ? id : 'acme/' + id, teamId: team.id });
    return id === 'acme-docs' ? {
      ...source,
      attachments: [{
        purpose: 'setup' as const,
        ref: { kind: 'doc' as const, artifactId: setupArtifactId },
        contentRevision: { headerVersion: 1, bodyVersion: 1 },
      }],
    } : source;
  });
  if (options.repositoryFreeSource) sources.push({
    ...teamProjectSourceFixture({ id: 'release-notes', name: 'Team release notes', nameWithOwner: 'acme/notes', teamId: team.id }),
    repository: undefined,
  });
  if (options.countColdOpen) {
    const header = { kind: 'project_setup.v1', title: 'Setup' };
    homes.answer(serverId, `GET /v1/artifacts/${setupArtifactId}`, { body: createPlainArtifactHttpFixture({
      id: setupArtifactId, isDecrypted: true, title: 'Setup', header, rawHeader: header,
      body: JSON.stringify({ kind: 'project_setup.v1', manifest: { version: 1,
        environmentVariables: [{ name: 'DOCS_TOKEN', kind: 'secret', required: true }],
      } }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    }, 'member') });
  }
  for (const source of sources) {
    homes.answer(serverId, '/v1/projects/sources/' + encodeURIComponent(source.id), { body: { ok: true, source, canManage: false } });
  }
  homes.answer(serverId, '/v1/projects/sources', {
    body: {
      ok: true,
      sources,
      coverage: { complete: true, nextCursor: null },
    },
  });
  // Offline: last seen long ago, and its daemon never answers.
  const machine = createMachineFixture(options.offline ? { id: machineId, active: false, activeAt: 1 } : { id: machineId, activeAt: Date.now() });
  const other = options.anotherMachineId ? createMachineFixture({
    id: options.anotherMachineId, activeAt: Date.now(),
    metadata: machine.metadata && { ...machine.metadata, homeDir: '/Users/other' },
  }) : null;
  const machines = other ? [machine, other] : [machine];
  homes.answer(serverId, '/v1/machines', { body: machines.map(machine =>
    createPlainMachineRowFixture({ id: machine.id, accountId: 'member', machine })),
  });
  for (const candidate of machines) homes.answer(serverId, `GET /v1/machines/${candidate.id}`, {
    body: { machine: createPlainMachineRowFixture({ id: candidate.id, accountId: 'member', machine: candidate }) },
  });
  const workspaceRefs: WorkspaceRefV1[] = options.occupiedPath ? [
    { id: 'existing', serverId: scope.serverId, machineId, rootPath: options.occupiedPath, createdAtMs: 1 },
  ] : [];
  const opens: OpenProjectInputV1[] = [];
  const openProject = (input: unknown) => {
    const open = OpenProjectInputV1Schema.parse(input);
    opens.push(open);
    if (open.source.kind === 'source' && open.source.id === options.refuse) {
      return { kind: 'refused', code: 'destination_exists', effectAttempted: false };
    }
    const rootPath = open.materialization.kind === 'clone'
      ? `${open.materialization.destinationParentPath}/${open.materialization.destinationDirectoryName}` : '/Users/tester/src/frontend';
    const workspaceId = `checkout-${opens.length}`;
    const setup = open.source.kind === 'source' && open.source.id === options.requestSetupApproval
      ? 'approvalRequired' : 'notRequired';
    return { kind: 'opened', directory: rootPath, setup,
      workspace: { serverId: scope.serverId, workspaceId, machineId: open.machineId, rootPath } };
  };
  await publishMachineInventoryForTest({ serverId, accountId: 'member' }, machines);
  // The checkout census has answered: this person has no checkout of the Source yet.
  applyProjectAccountRowsFixture(storage, { workspaceRefs });
  // The Machine this person last chose for Team Setup, as their device remembers it.
  await storage.getState().activateSettingsScope(scope);
  const settings = { ...storage.getState().settings, ...machineAdministrationTargetPreferencesFixture({
    [MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.managedMachines]: { serverIdentityId: 'srv_setup_sign_ins', machineId },
  })};
  if (options.requirementsDisabled) {
    settings.actionsSettingsV1 = normalizeActionsSettingsV1({ v: 1, actions: {
      [PROJECT_SOURCE_SETUP_REQUIREMENTS_ACTION_ID_V1]: { enabled: false },
    } });
    homes.answer(serverId, '/v2/account/settings', {
      body: { content: { t: 'plain', v: settings }, version: 1 },
    });
  }
  storage.getState().applySettingsForScope(scope, settings, 1);
  const { PLUGIN_MANIFEST: github } =
    await import('../../../../../../packages/plugins/scm-github/src/manifest');
  const definition = github.contributes!.systemTools!.find(
    (tool) => tool.id === 'gh',
  )!;
  const toolId = `${github.id}/${definition.id}`;
  daemon.rpc.mockImplementation(async ({ method, payload }: { method: string; payload: unknown }) => {
    if (options.repositories && method === RPC_METHODS.PROJECTS_OPEN) return openProject(payload);
    if (options.offline) return await new Promise(() => {});
    if (
      method ===
      RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
    )
      return {
        protocolVersion: 1,
        projection: {
          v: 2,
          generation: 1,
          installedPackagesById: {
            [github.id]: {
              id: github.id,
              displayName: resolvePluginLocalizedStringV2Text(github.displayName),
              version: github.version,
              enabled: true,
              source: { kind: 'path', locator: '/fixture/github' },
              occurrenceId: github.id,
            },
          },
          familiesById: {
            systemTools: {
              family: 'systemTools',
              entriesById: {
                [toolId]: {
                  id: toolId,
                  pluginId: github.id,
                  pluginVersion: github.version,
                  definition,
                },
              },
            },
          },
        },
      };
    if (method === 'daemon.agents.signIn.status') {
      statusRequested();
      await statusAnswered;
      return {
        installed: true,
        status: 'signedIn',
        credentialSource: 'machineLogin',
        accountLabel: null,
        checkedAt: Date.now(),
        nativeLogin: 'login_terminal',
        connectedServices: [
          {
            serviceId: 'happier.scm.forge.github/github-account',
            title: 'GitHub',
          },
        ],
      };
    }
    throw new Error(`Unexpected fixture RPC ${method}`);
  });
  const counts = createCommittedFiberRenderCounter();
  let root: ReturnType<typeof readTestRendererRoot> | undefined;
  const execute = createFrontDoorActionExecute();
  const authoring = vi.fn(execute);
  const screen = await renderScreen(
    <TeamSetupPlanProvider
      execute={Object.assign(authoring, execute)}
      context={{ surface: 'ui', serverId, expectedAccountId: 'member' }}
    >
      <React.Profiler id="team-setup" onRender={() => { if (root) counts.onCommitRoot(root()); }}>
        <TeamSetupScreen serverId={serverId} teamId={team.id} />
      </React.Profiler>
    </TeamSetupPlanProvider>,
  );
  root = readTestRendererRoot(screen.tree.root);
  const connected = `machine-setup-sign-in-connected:${toolId}`;
  return { screen, serverId, scope, team, connected, requested, counts, summaryPath: summary.path, setupArtifactId, opens, authoring, effects };
}

it('keeps the Sign-ins actions in place while the Team revalidates', async () => {
  // Cut 50 at 390: a routine Team revalidation closed Team writes for a moment, and the GitHub CLI's
  // "Use connected account" left and came back, moving the repositories 38 px. A sign-in is the person's
  // own Machine and Account, so the Team's write availability never decides it.
  const { screen, serverId, scope, team, connected } = await openColdSetup('devbox');
  try {
    await waitForHomeGovernance(() =>
      expect(
        screen.findByTestId(connected),
        screen.getTextContent(),
      ).not.toBeNull(),
    );
    // A Team wake marks the projection stale until its refetch answers; the row keeps its action meanwhile.
    homes.answer(serverId, '/v1/teams/get', {
      body: team,
      respondAfter: new Promise<void>(() => {}),
    });
    await act(async () => {
      invalidateTeamsSnapshotsForServer(scope.serverId);
    });
    expect(screen.findByTestId(connected)).not.toBeNull();
  } finally {
    await screen.unmount();
  }
});

it('reveals the plan once, with the Sign-ins row settled, when the sign-in report lands after the plan reads', async () => {
  // Cut 50 / 6b16c88d6aa at 390: the plan showed with Sign-ins still holding one loading row, then the GitHub CLI row
  // landed with its stacked action and pushed the repositories down 38 px. The sign-in report is one of the plan's
  // first reads, so the plan shows once with the row in its final shape.
  let answerStatus: () => void = () => {};
  const statusAnswered = new Promise<void>((resolve) => { answerStatus = resolve; });
  const { screen, connected, requested } = await openColdSetup('laptop', statusAnswered);
  try {
    await requested;
    // Every other plan read answers while the Machine's sign-in report is still out.
    await act(async () => { for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(screen.findByTestId('team-setup-run'), screen.getTextContent()).toBeNull();
    expect(screen.findByTestId('team-setup-repositories-frame')?.props.style).toMatchObject({ visibility: 'hidden' });
    answerStatus();
    await waitForHomeGovernance(() => expect(screen.findByTestId('team-setup-run'), screen.getTextContent()).not.toBeNull());
    expect(screen.findByTestId('team-setup-repositories-frame')?.props.style).toBeUndefined();
    expect(screen.findByTestId('machine-setup-sign-ins-loading')).toBeNull();
    expect(screen.findByTestId(connected)).not.toBeNull();
  } finally {
    await screen.unmount();
  }
});

it('keeps the Sign-ins section in place and lands the plan when the chosen Machine is offline', async () => {
  // 77e80c389b8 at 390 with the daemon stopped: the plan landed, but the Sign-ins section vanished. Offline, no report
  // can come, so the section settles on the Machine's offline presence and says when its sign-ins show.
  const { screen } = await openColdSetup('asleep-box', undefined, { offline: true });
  try {
    await waitForHomeGovernance(() => expect(screen.findByTestId('team-setup-run'), screen.getTextContent()).not.toBeNull());
    expect(screen.findByTestId('machine-setup-sign-ins')).not.toBeNull();
    expect(screen.findByTestId('machine-setup-sign-ins-offline')).not.toBeNull();
    expect(screen.findByTestId('machine-setup-sign-ins-loading')).toBeNull();
    expect(daemon.rpc.mock.calls.filter(([request]) => request.method === 'daemon.agents.signIn.status')).toHaveLength(0);
  } finally {
    await screen.unmount();
  }
});

it('keeps a three-Source cold open to four Home reads and renders only the toggled repository', async () => {
  const { screen, counts, summaryPath, setupArtifactId } = await openColdSetup('cost-devbox', Promise.resolve(), { countColdOpen: true });
  try {
    await waitForHomeGovernance(() => expect(screen.findByTestId('team-setup-run')).not.toBeNull());
    const artifactPath = `/v1/artifacts/${setupArtifactId}`;
    const paths = () => homes.requests.map(request => request.path.split('?')[0]);
    await waitForHomeGovernance(() => expect(paths()).toContain(artifactPath));
    expect.soft(paths().filter(path =>
      path === '/v1/teams/get' || path.startsWith('/v1/projects/sources') || path === summaryPath
      || path === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1 || path === artifactPath).sort()).toEqual([
      '/v1/teams/get', '/v1/projects/sources', TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, artifactPath,
    ].sort());

    counts.start();
    const toggle = screen.findByTestId('team-setup-repository-include:acme-web');
    expect(toggle?.props.value).toBe(true);
    await act(async () => toggle?.props.onValueChange(false));
    expect(screen.findByTestId('team-setup-repository-include:acme-web')?.props.value).toBe(false);
    const rows = [...counts.read().renders].filter(([name]) => name.startsWith('TeamSetupRepositoryRow'));
    expect(rows.reduce((sum, [, count]) => sum + count, 0), JSON.stringify([...counts.read().renders])).toBe(1);
  } finally {
    await screen.unmount();
  }
});

it('keeps Action policy on requirement names projected from the Source list', async () => {
  const { screen, setupArtifactId } = await openColdSetup('disabled-requirements', undefined,
    { countColdOpen: true, requirementsDisabled: true });
  try {
    await waitForHomeGovernance(() =>
      expect(screen.findByTestId('team-setup-run')).not.toBeNull());
    await waitForHomeGovernance(() =>
      expect(screen.getTextContent()).toContain(t('teams.join.setupPage.requirementsUnavailable')));
    const artifactPath = `/v1/artifacts/${setupArtifactId}`;
    expect(homes.requests.some(request => request.path.split('?')[0] === artifactPath)).toBe(false);
    expect(screen.getTextContent()).not.toContain('DOCS_TOKEN');
  } finally {
    await screen.unmount();
  }
});


it('opens the Team Home Source details after focus moves to another Home', async () => {
  const { screen } = await openColdSetup('source-link-box', undefined, { repositoryFreeSource: true });
  try {
    const row = 'team-setup-source:release-notes';
    await waitForHomeGovernance(() => expect(screen.findByTestId(row)).not.toBeNull());
    await screen.pressByTestIdAsync(row);
  } finally { await screen.unmount(); }
  const href: unknown = route.push.mock.lastCall?.[0];
  if (typeof href !== 'string') throw new Error('Expected the Setup row to open the Source editor');
  route.params = Object.fromEntries(new URL(href, 'https://app.test').searchParams);

  const otherHome = await homes.addHome({
    name: 'Other Home', serverUrl: 'https://other-source.example.test', accountId: 'member',
  });
  const focusedScope = { serverId: resolveServerProfileScopeIdForIdentifier(otherHome), accountId: 'member' };
  storage.getState().activateProfileScope(focusedScope);
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  const otherSource = {
    ...teamProjectSourceFixture({ id: 'release-notes', name: 'Other release notes', nameWithOwner: 'other/notes' }),
    repository: undefined,
  };
  homes.answer(otherHome, '/v1/projects/sources', {
    body: { ok: true, sources: [otherSource], coverage: { complete: true, nextCursor: null } },
  });
  homes.answer(otherHome, '/v1/projects/sources/release-notes', {
    body: { ok: true, source: otherSource, canManage: false },
  });
  const { ProjectSourcesScreen } = await import('@/components/projects/sources/ProjectSourcesScreen');
  const { ModalProvider } = await import('@/modal');
  const editor = await renderScreen(<ModalProvider><ProjectSourcesScreen /></ModalProvider>);
  try {
    await waitForHomeGovernance(() => expect(editor.getTextContent(), href).toContain('Team release notes'));
    expect(editor.getTextContent()).not.toContain('Other release notes');
    expect(storage.getState().profileScope).toEqual(focusedScope);
  } finally { await editor.unmount(); }
});

it('retries the same failed Machine plan in place before offering Run', async () => {
  let answerRetry: () => void = () => {};
  const retryMachinePlan = new Promise<void>(resolve => { answerRetry = resolve; });
  const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
  const { screen, effects } = await openColdSetup('replan-box', undefined, { retryMachinePlan });
  const runButton = () => screen.findAllByType(RoundButton).find(button => button.props.testID === 'team-setup-run');
  try {
    await waitForHomeGovernance(() => {
      expect(screen.findByTestId('team-setup-tools-failed'), screen.getTextContent()).not.toBeNull();
      expect(effects).toHaveLength(1);
    });
    expect(runButton()?.props.disabled).toBe(true);
    expect(screen.findByTestId('team-setup-tools-review.target.replan-box')).toBeNull();
    await screen.pressByTestIdAsync('team-setup-tools-retry');
    await waitForHomeGovernance(() => expect(effects).toHaveLength(2));
    expect(runButton()?.props.disabled).toBe(true);
    expect(screen.findByTestId('team-setup-tools-review.target.replan-box')).toBeNull();
    expect(effects[1]).toEqual(effects[0]);
    expect(effects[1]).toMatchObject({
      homeId: 'srv_setup_sign_ins', machineId: 'replan-box',
      sources: expect.arrayContaining([expect.objectContaining({ presetId: 'member-tools', presetRevision: 7 })]),
    });
    await act(async () => answerRetry());
    await waitForHomeGovernance(() => {
      expect(screen.findByTestId('team-setup-tools-review.target.replan-box'), screen.getTextContent()).not.toBeNull();
      expect(runButton()?.props.disabled).toBe(false);
    });
    expect(screen.findByTestId('team-setup-tools-failed')).toBeNull();
  } finally { answerRetry(); await screen.unmount(); }
});

it('returns from a partial run to the same review and lets the member exclude the refused repository', async () => {
  const { screen, opens, scope } = await openColdSetup('partial-box', undefined, {
    repositories: ['team/frontend', 'team/backend', 'team/ops'], refuse: 'team/backend', requestSetupApproval: 'team/ops',
  });
  try {
    await waitForHomeGovernance(() => expect(screen.findByTestId('team-setup-run')).not.toBeNull());
    await screen.pressByTestIdAsync('team-setup-run');
    await waitForHomeGovernance(() => {
      expect(opens, screen.getTextContent()).toHaveLength(3);
      expect(screen.findByTestId('team-setup-partial')).not.toBeNull();
      expect(screen.findByTestId('team-setup-repository-start:team/frontend')).not.toBeNull();
    });
    expect(screen.getTextContent()).toContain(t('projects.open.destinationExists'));
    expect(screen.getTextContent()).toContain(t('projects.open.destinationExistsHint'));
    const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
    const checkout = (sourceId: string, rootPath: string): WorkspaceRefV1 => ({
      id: `checkout-${opens.findIndex(open => open.source.kind === 'source' && open.source.id === sourceId) + 1}`,
      serverId: scope.serverId, machineId: 'partial-box', rootPath, source: { sourceId, revision: 1 }, createdAtMs: 1,
    });
    const successful = checkout('team/frontend', '/Users/tester/src/frontend');
    const waiting = checkout('team/ops', '/Users/tester/src/ops');
    if (!('machineId' in waiting)) throw new Error('Expected a Machine checkout');
    const held = ActionOperationSnapshotV1Schema.parse({
      version: 1, revision: 1, operationId: 'team-ops-setup', actionId: 'projects.prepare', state: 'accepted',
      scope: { accountId: scope.accountId, machineId: waiting.machineId }, title: 'Set up project', createdAt: 10,
      cancellation: 'supported',
      domainRef: { kind: 'projectCommand', purpose: 'setup', serverId: scope.serverId,
        machineId: waiting.machineId, workspaceRefId: waiting.id, cwd: waiting.rootPath,
        sourceWorkspace: { serverId: scope.serverId, machineId: waiting.machineId, workspaceId: waiting.id, rootPath: waiting.rootPath },
      },
      setupReview: { kind: 'pendingApproval', code: 'project_setup_consent_required',
        reviewedEffectDigest: 'ops-effect', reviewedEffect: { commands: [] } },
    });
    // The Home publishes both materialized checkouts, and the Machine reports the setup still held.
    await act(async () => {
      applyProjectAccountRowsFixture(storage, { workspaceRefs: [successful, waiting] });
      actionOperationStore.mergeSnapshots({ serverId: scope.serverId, snapshots: [held] });
    });
    try {
      await screen.pressByTestIdAsync('team-setup-repository-review:team/backend');
      await waitForHomeGovernance(() => {
        expect(screen.findByTestId('team-setup-held')).not.toBeNull();
        expect(screen.findByTestId('team-setup-run')).toBeNull();
        expect(screen.findByTestId('team-setup-repository-start:team/ops')).toBeNull();
      });
      // The setup owner then confirms that the pending approval has been cancelled.
      await act(async () => actionOperationStore.mergeSnapshots({ serverId: scope.serverId, snapshots: [
        ActionOperationSnapshotV1Schema.parse({ ...held, revision: 2, state: 'cancelled', startedAt: 11, settledAt: 12, setupReview: undefined }),
      ] }));
      await waitForHomeGovernance(() => expect(screen.findByTestId('team-setup-run')).not.toBeNull());
    } finally { await act(async () => actionOperationStore.reset()); }
    const waitingToggle = screen.findByTestId('team-setup-repository-include:team/ops');
    await act(async () => waitingToggle?.props.onValueChange(false));
    const toggle = screen.findByTestId('team-setup-repository-include:team/backend');
    expect(toggle?.props.value).toBe(true);
    await act(async () => toggle?.props.onValueChange(false));
    await screen.pressByTestIdAsync('team-setup-run');
    await waitForHomeGovernance(() => expect(opens).toHaveLength(4));
    expect(opens[3]).toMatchObject({ materialization: { kind: 'attach' },
      source: { kind: 'source', id: 'team/frontend', checkout: { rootPath: '/Users/tester/src/frontend' } } });
  } finally { await screen.unmount(); }
});

it('uses only the selected Machine’s checkout when setup moves to another Machine', async () => {
  const { screen, opens, scope, authoring } = await openColdSetup('first-box', undefined, {
    repositories: ['team/frontend'], anotherMachineId: 'other-box',
  });
  try {
    await waitForHomeGovernance(() => expect(screen.findByTestId('team-setup-run')).not.toBeNull());
    await screen.pressByTestIdAsync('team-setup-run');
    await waitForHomeGovernance(() => expect(screen.findByTestId('team-setup-another-run'), screen.getTextContent()).not.toBeNull());
    await screen.pressByTestIdAsync('team-setup-another-run');
    await screen.pressByTestIdAsync('team-setup-machine.current');
    await screen.pressByTestIdAsync('team-setup-machine.picker-option:other-box');
    expect(screen.findByTestId('team-setup-repository-start:team/frontend')).toBeNull();
    expect(screen.findByTestId('team-setup-repository:team/frontend')?.props.detail)
      .not.toBe(t('teams.join.setupPage.statusReady'));
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('/Users/other/src/frontend'));
    await screen.pressByTestIdAsync('team-setup-run');
    await waitForHomeGovernance(() => expect(screen.findByTestId('team-setup-repository-start:team/frontend')).not.toBeNull());
    expect(opens[1]).toMatchObject({ machineId: 'other-box', materialization: {
      kind: 'clone', destinationParentPath: '/Users/other/src', destinationDirectoryName: 'frontend',
    } });
    const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
    const { SessionAuthoringOpenResultV1Schema } = await import('@happier-dev/protocol/plugins/ui');
    const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
    await prepareSessionDraftPersistenceStorage();
    await screen.pressByTestIdAsync('team-setup-repository-start:team/frontend');
    const authoringIndex = () => authoring.mock.calls.findIndex(([id]) => id === 'session.authoring.open');
    await waitForHomeGovernance(() => expect(authoringIndex()).toBeGreaterThanOrEqual(0));
    const result = await authoring.mock.results[authoringIndex()]?.value;
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'opened' } });
    const parsed = SessionAuthoringOpenResultV1Schema.parse(result?.ok ? result.result : undefined);
    if (parsed.kind !== 'opened') throw new Error('Expected a Session draft');
    expect(readNewSessionDraftFromRepository({ scope, draftId: parsed.draftId })).toMatchObject({
      selectedMachineId: 'other-box', selectedPath: '/Users/other/src/frontend', targetServerId: scope.serverId,
    });
  } finally { await screen.unmount(); }
});

it.each([
  [undefined, ['web', 'web-2']],
  ['/Users/tester/src/web', ['web-2', 'web-3']],
] as const)('shows and opens distinct destinations for repositories with the same basename (%s)', async (occupiedPath, names) => {
  const { screen, opens } = await openColdSetup(occupiedPath ? 'occupied-box' : 'empty-box', undefined, {
    repositories: ['frontend/web', 'platform/web'], occupiedPath,
  });
  try {
    await waitForHomeGovernance(() => expect(screen.findByTestId('team-setup-run')).not.toBeNull());
    const { Item } = await import('@/components/ui/lists/Item');
    for (const [index, sourceId] of ['frontend/web', 'platform/web'].entries()) {
      const row = screen.findAllByType(Item).find(node => node.props.testID === `team-setup-repository:${sourceId}`);
      expect.soft(row?.props.subtitle).toBe(t('teams.join.setupPage.repositoryInto', { path: `/Users/tester/src/${names[index]}` }));
    }
    await screen.pressByTestIdAsync('team-setup-run');
    await waitForHomeGovernance(() => expect(opens, screen.getTextContent()).toHaveLength(2));
    expect(opens.map(open => open.materialization)).toMatchObject(names.map(destinationDirectoryName => ({
      kind: 'clone', destinationParentPath: '/Users/tester/src', destinationDirectoryName,
    })));
  } finally { await screen.unmount(); }
});
