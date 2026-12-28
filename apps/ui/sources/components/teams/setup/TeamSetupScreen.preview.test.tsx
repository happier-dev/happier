import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { PluginAccountAvailabilityIntentReadResponseV1Schema } from '@happier-dev/protocol/plugins/availability';
import { ProjectSourceListItemV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import {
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
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';

const router = vi.hoisted(() => ({ back: vi.fn(), replace: vi.fn(), canGoBack: true }));
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('expo-router', async () => {
  const mock = (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    router: { back: router.back, replace: router.replace, canGoBack: () => router.canGoBack },
  });
  return mock.module;
});
// Only Home HTTP is scripted; the Team, Source and summary owners run as in production.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { t } = await import('@/text');
const { TeamSetupScreen } = await import('./TeamSetupScreen');
const { TeamSetupPlanProvider } = await import('./TeamSetupPlanProvider');
const { replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
beforeEach(async () => {
  await homes.reset();
  router.back.mockReset();
  router.replace.mockReset();
});
afterEach(async () => {
  standardCleanup();
  await homes.reset();
});

it.each([true, false])('previews the member page from the same Team reads, with nothing to run and a way back (page before it: %s)', async (canGoBack) => {
  router.canGoBack = canGoBack;
  onTestFinished(await installRealActionExecutorModuleLoader());
  const serverId = await homes.addHome({
    name: 'Preview Home',
    serverUrl: 'https://setup-preview.example.test',
    serverIdentityId: 'srv_setup_preview',
    accountId: 'admin',
    currentAccount: true,
    teamsEnabled: true,
  });
  storage.getState().activateProfileScope({
    serverId: resolveServerProfileScopeIdForIdentifier(serverId),
    accountId: 'admin',
  });
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  const homeId = 'srv_setup_preview';
  const team = teamSummaryFixture({ id: 'preview-team', name: 'Acme', managedDefaultsGroupIds: ['engineering'],
    policy: teamPolicyFixture({ managedDefaultsStatus: 'available', managedDefaults: {
      team: { placement: { kind: 'preset', homeId, presetId: 'team-preset' } },
      groups: { engineering: { placement: { kind: 'preset', homeId, presetId: 'group-preset' } } },
    } }),
  });
  const presetReads: unknown[] = [];
  homes.answer(serverId, '/v1/machines/presets/list', { select: input => {
    presetReads.push(input);
    return { body: { kind: 'listed', presets: [{
      ...createPlainManagedMachinePresetFixture({
        id: 'team-preset', homeId, revision: 1, name: 'Team preset', owner: { kind: 'team', teamId: team.id },
        setup: { scripts: [{ body: 'echo team-tools' }] },
      }),
      sharedWithTeamScope: 'team',
    }] } };
  } });
  homes.answer(serverId, '/v1/teams/get', { body: team });
  const summary = bindHomeDomainActionHttpRequestV1(TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1, { v: 1, teamId: team.id });
  homes.answer(serverId, summary.path, { body: { teamId: team.id, kinds: [] } });
  const web = ProjectSourceListItemV1Schema.parse({
    id: 'source-web', revision: 1, name: 'Storefront', createdByAccountId: 'admin',
    owner: { kind: 'team', teamId: team.id },
    audience: [],
    sharedWithTeamScope: 'team',
    repository: {
      provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'acme/web' }, protocol: 'https',
    },
  });
  homes.answer(serverId, '/v1/projects/sources', {
    body: { ok: true, sources: [web, ProjectSourceListItemV1Schema.parse({
      ...web, id: 'source-group', name: 'Group source', owner: { kind: 'account', accountId: 'admin' },
      sharedWithTeamScope: 'group', audience: [
        { principal: { kind: 'group', teamId: team.id, groupId: 'engineering' }, level: 'view' },
      ],
    })], coverage: { complete: true, nextCursor: null } },
  });
  const screen = await renderScreen(<TeamSetupPlanProvider execute={createFrontDoorActionExecute()}
    context={{ surface: 'ui', serverId, expectedAccountId: 'admin' }}>
    <TeamSetupScreen serverId={serverId} teamId={team.id} preview />
  </TeamSetupPlanProvider>);
  try {
    await waitForHomeGovernance(() => {
      const sourceRequests = homes.requests.filter(request => request.path.startsWith('/v1/projects/sources?'));
      expect(sourceRequests.some(request => new URL(request.path, 'https://setup-preview.example.test')
        .searchParams.get('sharedWithTeamId') === team.id), JSON.stringify(homes.requests.map(request => request.path))).toBe(true);
      expect(screen.findByTestId('team-setup-repository:source-web'), screen.getTextContent()).not.toBeNull();
    });
    await waitForHomeGovernance(() => {
      expect(screen.findByTestId('team-setup-preview-tools'), JSON.stringify({ presetReads, requests: homes.requests.map(request => request.path), text: screen.getTextContent() })).not.toBeNull();
      expect(presetReads).toEqual([expect.objectContaining({ homeId, sharedWithTeamId: team.id })]);
      expect(screen.getTextContent()).toContain('echo team-tools');
    });
    expect(homes.requests.some(request => /presets\/prepare|operations\/execute/.test(request.path))).toBe(false);
    const text = screen.getTextContent();
    expect(screen.findByTestId('team-setup-repository:source-group')).toBeNull();
    expect(screen.findByTestId('team-setup-preview-audience')).not.toBeNull();
    expect(text).toContain(t('teams.join.setupPage.previewLead', { team: 'Acme' }));
    expect(text).toContain(t('teams.join.setupPage.previewMachine'));
    expect(screen.findByTestId('team-setup-run')).toBeNull();
    // Nothing is searched without a Machine, so the page offers no clone search it cannot run.
    expect(screen.findByTestId('team-setup-find-clones')).toBeNull();
    await screen.pressByTestIdAsync('team-setup-preview-close');
    expect(router.back).toHaveBeenCalledTimes(canGoBack ? 1 : 0);
    expect(router.replace.mock.calls).toEqual(canGoBack ? [] : [[`/settings/teams/${homeId}/preview-team/new-members`]]);
  } finally {
    await screen.unmount();
  }
});

it('names a preset\'s recipes as the preset page does, and holds the name until it is known', async () => {
  onTestFinished(await installRealActionExecutorModuleLoader());
  const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/machine-recipes/src/manifest');
  const serverId = await homes.addHome({
    name: 'Preview Home', serverUrl: 'https://setup-preview-names.example.test', serverIdentityId: 'srv_setup_preview_names',
    accountId: 'admin', currentAccount: true, teamsEnabled: true,
  });
  const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'admin' };
  storage.getState().activateProfileScope(scope);
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  const homeId = 'srv_setup_preview_names';
  const team = teamSummaryFixture({ id: 'names-team', name: 'Acme',
    policy: teamPolicyFixture({ managedDefaultsStatus: 'available', managedDefaults: {
      team: { placement: { kind: 'preset', homeId, presetId: 'team-preset' } }, groups: {},
    } }),
  });
  homes.answer(serverId, '/v1/machines/presets/list', { body: { kind: 'listed', presets: [{
    ...createPlainManagedMachinePresetFixture({
      id: 'team-preset', homeId, revision: 1, name: 'Team preset', owner: { kind: 'team', teamId: team.id },
      setup: { items: ['docker-engine', 'google-chrome'].map(recipeId => ({ kind: 'softwareRecipe' as const,
        selection: { ref: { pluginId: PLUGIN_MANIFEST.id, recipeId, revision: '1' }, inputs: {} } })) },
    }),
    sharedWithTeamScope: 'team',
  }] } });
  homes.answer(serverId, '/v1/teams/get', { body: team });
  const summary = bindHomeDomainActionHttpRequestV1(TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1, { v: 1, teamId: team.id });
  homes.answer(serverId, summary.path, { body: { teamId: team.id, kinds: [] } });
  homes.answer(serverId, '/v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
  const screen = await renderScreen(<TeamSetupPlanProvider execute={createFrontDoorActionExecute()}
    context={{ surface: 'ui', serverId, expectedAccountId: 'admin' }}>
    <TeamSetupScreen serverId={serverId} teamId={team.id} preview />
  </TeamSetupPlanProvider>);
  try {
    await waitForHomeGovernance(() => {
      expect(screen.findByTestId('team-setup-preview-tools'), screen.getTextContent()).not.toBeNull();
    });
    // The Account's declarations have not arrived: a technical id is not a name to show meanwhile.
    expect.soft(screen.getTextContent()).not.toContain('docker-engine');
    expect.soft(screen.getTextContent()).not.toContain('google-chrome');
    const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
      availabilityCursor: 1, hostingCapability: { enabled: false },
      intent: { pluginId: PLUGIN_MANIFEST.id, desiredVersion: PLUGIN_MANIFEST.version, enabled: true,
        offlineUiHosting: 'disabled', writableCollections: [], revision: 'intent-1' },
      release: {
        ref: { pluginId: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
        archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: PLUGIN_MANIFEST, collectionContracts: [], uiSlots: [],
        packageAssetArchive: { archiveDigestSha256: `sha256:${'b'.repeat(64)}`, resources: [] },
      },
      packageAssets: [], uiArtifacts: [],
    });
    await act(async () => { replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1,
      intentReads: [{ pluginId: PLUGIN_MANIFEST.id, response }], materializations: [], snapshots: [] } }); });
    await waitForHomeGovernance(() => {
      expect(screen.getTextContent()).toContain('Docker Engine');
      expect(screen.getTextContent()).toContain('Google Chrome');
    });
  } finally {
    await screen.unmount();
  }
});
