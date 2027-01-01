import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildQualifiedPluginContributionKey, qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createDeploymentTargetsTestPlugin, DEPLOYMENT_TARGETS_TEST_EXECUTION, DEPLOYMENT_TARGETS_TEST_SERVICE } from './deploymentPlatformTargetPlugin.testFixture';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
const receiverRpc = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
  (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(receiverRpc.call));

const teamCatalogState = vi.hoisted(() => ({
  enabled: true,
  catalog: {
    resources: [] as Array<Record<string, unknown>>,
    declarationContext: { kind: 'unavailable' as const },
    displayNames: {} as Record<string, string | null>,
    teamNameById: {} as Record<string, string>,
    homeNameByTeamId: {} as Record<string, string>,
    resourceStatusByKey: new Map<string, { kind: 'current' }>(),
    current: true,
    condition: null,
    probe: undefined,
    reload: async () => {},
  },
}));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
  useFeatureEnabled: (featureId: string) => featureId === 'teams.credentialResources' ? teamCatalogState.enabled : false,
}));

vi.mock('@/hooks/teams/useHomeTeamCredentialModelCatalog', () => ({
  useHomeTeamCredentialModelCatalog: () => teamCatalogState.catalog,
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
const { createDeploymentActions } = await import('./deploymentActions');
const { DeploymentPlatformTargetEditor } = await import('./DeploymentPlatformTargetSheet');
const { ConnectedAccountPurposeTargetChooser } = await import('@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser');
const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
const { storage } = await import('@/sync/domains/state/storageStore');

afterEach(() => {
  standardCleanup();
});

it('shows the entitled broker-only Team credential when the user has 0 personal connections, retries a failed check with the Team ref, and preserves the prepared draft when the same project is selected', async () => {
  await homes.reset();
  const pluginId = 'com.example.railway-brokered';
  const service = DEPLOYMENT_TARGETS_TEST_SERVICE;
  const teamId = 'team-qa-1';
  const resourceId = 'res-railway-brokered-1';
  const brokeredSelection = {
    source: 'team_resource' as const,
    resourceId,
    deliveryMode: 'brokered' as const,
  };
  const brokeredRef = { teamId, selection: brokeredSelection };

  teamCatalogState.enabled = true;
  teamCatalogState.catalog = {
    ...teamCatalogState.catalog,
    resources: [{
      id: resourceId,
      teamId,
      label: 'Shared Railway',
      readiness: { kind: 'available' },
      sourcePresentation: { kind: 'connected_service', service },
      connectedServiceSelections: [brokeredSelection],
    }],
    displayNames: { [resourceId]: 'Shared Railway' },
    teamNameById: { [teamId]: 'QA Team' },
    resourceStatusByKey: new Map([[`${teamId}:${resourceId}`, { kind: 'current' }]]),
  };

  const authored = createDeploymentTargetsTestPlugin(pluginId, undefined, { create: true, emptyChoices: true });
  const serverId = await homes.addHome({
    name: 'Brokered Railway Home',
    serverUrl: 'https://brokered-railway.test',
    serverIdentityId: `srv_${'r'.repeat(32)}`,
    accountId: 'recipient-account',
    currentAccount: true,
  });
  const context = await captureLazyActionAccountContext(serverId);
  // Explicitly ensure 0 personal connected accounts for the recipient.
  storage.setState(state => ({
    ...state,
    profileScope: context.accountLifetime.scope,
    profile: { ...state.profile, id: 'recipient-account', connectedAccountsV4: [] },
  }));

  const installed = await installPortableAccountPluginReleaseForTest({
    manifest: authored.manifest,
    activate: api => authored.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
    accountLifetime: context.accountLifetime,
    publishProjection: true,
  });

  try {
    const machineId = 'recipient-machine';
    const projectSourceId = 'source-brokered';
    const inputTypes = authored.manifest.contributes.inputTypes ?? [];
    const inputTypeEntries = Object.fromEntries(inputTypes.map(definition => {
      const key = buildQualifiedPluginContributionKey({ pluginId, localId: definition.id });
      return [key, { id: key, pluginId, pluginVersion: authored.manifest.version, definition }];
    }));
    const resourceEntries = Object.fromEntries((authored.manifest.contributes.resources ?? [])
      .filter(resource => resource.source === 'dynamic')
      .map(resource => {
        const ref = qualifyPluginContributionReferenceV1(resource.id, pluginId);
        return [buildQualifiedPluginContributionKey(ref), {
          pluginId, id: resource.id, resourceKind: resource.kind, scope: resource.scope,
          execution: resource.execution, accountRuntimeDeclared: true,
        }];
      }));
    const receiverProjection = PluginProjectionV2Schema.parse({
      v: 2, generation: 1,
      familiesById: { inputTypes: { family: 'inputTypes', entriesById: inputTypeEntries } },
      resourcesById: resourceEntries,
    });
    receiverRpc.call.mockImplementation(async () => ({ protocolVersion: 1, projection: receiverProjection }));
    await publishMachineInventoryForTest(context, [createMachineFixture({
      id: machineId,
      activeAt: Date.now(),
      access: {
        custodian: { accountId: context.accountId, displayName: 'Recipient' },
        role: 'manage',
        resourceMode: 'plain',
        accessState: 'ready',
      },
    })]);

    const optionDrafts: unknown[] = [];
    await answerExternalActionAccountForHome(homes, serverId, {
      actionId: 'action.options.resolve',
      machineId,
      installationId: 'recipient-installation',
      tokenEpoch: 0,
      execute: async raw => {
        const input = getActionSpec('action.options.resolve').inputSchema.parse(raw);
        optionDrafts.push(input.draftInput);
        const options = [{ value: 'beta-team-region', label: 'Team Region' }];
        return getActionSpec('action.options.resolve').outputSchema!.parse({
          actionId: input.actionId ?? null,
          fieldPath: input.fieldPath ?? null,
          optionsSourceId: input.optionsSourceId ?? null,
          options,
        });
      },
    });

    homes.answer(serverId, `GET /v1/projects/sources/${projectSourceId}`, {
      body: {
        ok: true,
        canManage: true,
        source: {
          id: projectSourceId,
          revision: 1,
          name: 'App',
          owner: { kind: 'account', accountId: 'recipient-account' },
          audience: [],
          createdByAccountId: 'recipient-account',
          repository: {
            provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: 'example/app' },
            protocol: 'https',
          },
        },
      },
    });
    homes.answer(serverId, 'POST /v1/deployments/targets/list', {
      body: { ok: true, items: [], nextCursor: null, coverage: 'complete' },
    });

    const checkCalls: unknown[] = [];
    const preparedCalls: unknown[] = [];
    const baseActions = createDeploymentActions(context.accountLifetime, projectSourceId);
    const actions = {
      ...baseActions,
      checkPlatformTarget: vi.fn(async (input: Parameters<typeof baseActions.checkPlatformTarget>[0]) => {
        checkCalls.push(input);
        if (checkCalls.length === 1) {
          throw createActionExecuteFailureError({
            ok: false, errorCode: 'plugin_ui_action_read_failed', error: 'plugin_ui_action_read_failed',
          });
        }
        return {
          kind: 'ready' as const,
          provider: {
            credentialPrincipal: {
              kind: 'team' as const,
              teamId,
              purpose: { consumer: { pluginId, localId: 'beta-inspect' }, purpose: 'deploy.manage' },
              selection: brokeredSelection,
            },
            providerIdentity: {
              providerAccountId: 'proj-team-1',
              providerResourceId: 'svc-1',
              providerEnvironment: 'production',
            },
            providerEnvironment: {
              kind: 'native' as const,
              selection: { projectId: 'proj-team-1', serviceId: 'svc-1' },
            },
          },
        };
      }),
    };

    const screen = await renderScreen(
      <DeploymentPlatformTargetEditor
        name="Site"
        environment={{ projectSourceId, definition: { kind: 'repository' }, controllerMachineId: machineId, repositoryBranch: 'main' }}
        ownerAccountId="recipient-account"
        lifetime={context.accountLifetime}
        initialTargetKey={`${pluginId}/beta`}
        actions={actions}
        sourceMethod="gitIntegration"
        presentation="card"
        onPrepared={prepared => { preparedCalls.push(prepared); }}
        onClose={() => {}}
        onApproval={() => {}}
      />,
    );

    // Must NOT show the personal-only "Connect" gate when an entitled Team share exists.
    await vi.waitFor(() => {
      expect(screen.findByTestId('project-deployments.platform.connect')).toBeNull();
      expect(screen.root.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(1);
    }, { timeout: 4_000 });

    const chooser = screen.root.findByType(ConnectedAccountPurposeTargetChooser);
    expect(chooser.props.teamCredentialCatalog).toBeDefined();

    // Select the brokered Team resource (also auto-selected via onSelectSingleEligible when catalog settles).
    await act(async () => {
      chooser.props.onChange(null, { teamId, selection: brokeredSelection });
    });

    // Options resolution must receive the Team brokered credentialRef and kind:'team' credentialPrincipal.
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(optionDrafts.length, JSON.stringify({
        visible: screen.getTextContent(),
        refusalCodes: [...new Set(screen.root.findAll(node => typeof node.props.diagnosticCode === 'string').map(node => node.props.diagnosticCode))],
        requests: [...new Set(homes.requests.map(({ path }) => path.split('?')[0]))],
        receiverCalls: receiverRpc.call.mock.calls.length,
      })).toBeGreaterThan(0);
    });
    expect(optionDrafts[0]).toMatchObject({
      credentialRef: brokeredRef,
      credentialPrincipal: {
        kind: 'team',
        teamId,
        selection: brokeredSelection,
      },
    });

    // Patch required providerAccountId and providerEnvironment progressively so autoCheck runs checkPlatformTarget with the Team ref.
    const field = (path: string) => screen.root.findAllByType(ActionInputFields).find(node => node.props.fields[0]?.path === path);
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(field('providerAccountId')).toBeDefined();
    }, { timeout: 4_000 });
    await act(async () => {
      field('providerAccountId')!.props.onPatch({ providerAccountId: 'proj-team-1' });
    });
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(field('providerEnvironment')).toBeDefined();
    }, { timeout: 4_000 });
    await act(async () => {
      field('providerEnvironment')!.props.onPatch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } });
    });
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(checkCalls.length).toBeGreaterThan(0);
    }, { timeout: 4_000 });
    expect(checkCalls[0]).toMatchObject({
      credentialRef: brokeredRef,
    });
    expect(screen.findHostByTestId('project-deployments.platform.refused')).not.toBeNull();
    expect(preparedCalls.at(-1)).toBeNull();

    await screen.pressByTestIdAsync('project-deployments.platform.check');
    await vi.waitFor(() => {
      expect(preparedCalls.at(-1)).toMatchObject({ kind: 'existing' });
    }, { timeout: 4_000 });
    expect(checkCalls[1]).toEqual(checkCalls[0]);

    await act(async () => {
      field('providerAccountId')!.props.onPatch({ providerAccountId: 'proj-team-1' });
    });
    expect(preparedCalls.at(-1)).toMatchObject({
      kind: 'existing',
      provider: {
        credentialPrincipal: {
          kind: 'team',
          teamId,
          selection: brokeredSelection,
        },
      },
    });

    await screen.unmount();
  } finally {
    await installed.dispose();
    context.dispose();
  }
}, 20_000);
