import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
  buildDeferredDaemonProjectionSections,
  DaemonContributionRegistryProjectionDescribeResponseSchema,
  PluginProjectedActionV2Schema,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import type { MachineProvisionersListResultV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { ProvisionersCheckBatchInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createManagedControllerMachineFixture as createControllerFixture, createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE } from '@/dev/testkit/fixtures/pluginProviderDaemonProjection';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { buildMachineAdministrationCandidateInventoryRowsFromSnapshots } from '@/sync/domains/machines/administration/targetState';
import { MachineAdministrationTargetV1Schema } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';
import { PLUGIN as VERCEL_PLUGIN } from '../../../../../../../packages/plugins/machine-vercel/src/manifest';
import { LIMA_PLUGIN } from '../../../../../../../packages/plugins/machine-lima/src/manifest';

const boundary = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
  const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
  return createServerScopedMachineRpcBoundaryMock(boundary.rpc);
});

installApprovalCommonModuleMocks({
  text: async () => vi.importActual<typeof import('@/text')>('@/text'),
  router: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);

const { resetScopedHomeActionExecutorsForTests } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
const { resetMachineProjectionReadsForTests } = await import('@/sync/ops/machineContributionRegistryProjection');
const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
const { MachineProvisionerPicker } = await import('./MachineProvisionerPicker');
const { usePresetTableAnatomy, usePresetTableRowItem } = await import('../presets/presetTable');

const vercelManifest = PluginPortableReleaseManifestV1Schema.parse(VERCEL_PLUGIN.manifest);
const limaManifest = PluginPortableReleaseManifestV1Schema.parse(LIMA_PLUGIN.manifest);

type LoadedBundledDeclaration = Readonly<{
  pluginId: string;
  pluginVersion: string;
  packageName: string;
  displayName: string;
  hasMachineProvisioners: true;
  entriesById: Record<string, never>;
  normalizedManifest: typeof vercelManifest;
}>;
let activeVercelLoader: () => Promise<LoadedBundledDeclaration> = async () => ({
  pluginId: vercelManifest.id,
  pluginVersion: vercelManifest.version,
  packageName: '@happier-dev/plugins-machine-vercel',
  displayName: 'Vercel Machines',
  hasMachineProvisioners: true,
  entriesById: {},
  normalizedManifest: vercelManifest,
});
const loadVercelSpy = vi.fn(() => activeVercelLoader());
const loadLimaSpy = vi.fn(async () => ({
  pluginId: limaManifest.id,
  pluginVersion: limaManifest.version,
  packageName: '@happier-dev/plugins-machine-lima',
  displayName: 'Lima Machines',
  hasMachineProvisioners: true,
  entriesById: {},
  normalizedManifest: limaManifest,
}));
const vercelPresentationManifest = PluginPortableReleaseManifestV1Schema.parse({
  ...VERCEL_PLUGIN.manifest,
  contributes: {},
});
const limaPresentationManifest = PluginPortableReleaseManifestV1Schema.parse({
  ...LIMA_PLUGIN.manifest,
  contributes: {},
});
installBundledPluginUiDeclarationsForTests([
  {
    pluginId: vercelManifest.id,
    pluginVersion: vercelManifest.version,
    packageName: '@happier-dev/plugins-machine-vercel',
    displayName: 'Vercel Machines',
    hasMachineProvisioners: true,
    entriesById: {},
    presentationManifest: vercelPresentationManifest,
    loadDeclaration: loadVercelSpy,
  },
  {
    pluginId: limaManifest.id,
    pluginVersion: limaManifest.version,
    packageName: '@happier-dev/plugins-machine-lima',
    displayName: 'Lima Machines',
    hasMachineProvisioners: true,
    entriesById: {},
    presentationManifest: limaPresentationManifest,
    loadDeclaration: loadLimaSpy,
  },
]);

describe('MachineProvisionerPicker open cost contracts', () => {
  beforeEach(async () => {
    await harness.reset();
    resetScopedHomeActionExecutorsForTests();
    clearDaemonMergedProjectionCacheForTests();
    resetMachineProjectionReadsForTests();
    clearPluginAccountAvailabilityProjection();
    boundary.rpc.mockReset();
    loadVercelSpy.mockClear();
    loadLimaSpy.mockClear();
  });

  afterEach(async () => {
    standardCleanup();
    clearPluginAccountAvailabilityProjection();
    clearDaemonMergedProjectionCacheForTests();
    resetMachineProjectionReadsForTests();
    await harness.reset();
  });

  it('reads each shown provisioner once when drawing three saved Presets across two providers', async () => {
    const homeId = 'srv_saved_preset_facts';
    const accountId = 'preset-owner';
    const serverId = await harness.addHome({ name: 'Presets Home', serverUrl: 'https://preset-facts.example',
      serverIdentityId: homeId, accountId, currentAccount: true, active: true });
    const machine = createControllerFixture({ id: 'presets-controller', installationId: 'presets-installation', activeAt: Date.now() });
    await publishMachineInventoryForTest({ serverId, accountId }, [machine]);

    const providers = [vercelManifest, limaManifest].map(manifest => {
      const definition = { ...manifest.contributes.machineProvisioners[0]!, title: `Fixture ${manifest.id}` };
      const provider = { pluginId: manifest.id, localId: definition.id };
      return { definition, provider, manifest };
    });
    const action = (pluginId: string, id: string, title: string) => PluginProjectedActionV2Schema.parse({
      id, pluginId, title, occurrenceId: 'fixture-occurrence',
      scopes: ['global'], surfaces: ['ui'], execution: { target: 'daemon' }, dangerLevel: 'safe', available: true,
    });
    const actions = [
      ...providers.flatMap(({ provider, definition }) => definition.actions.options
        ? [action(provider.pluginId, definition.actions.options, 'Saved Preset options')] : []),
      ...Array.from({ length: 64 }, (_, index) => action('fixture.unrelated', `unrelated-${index}`, 'Unrelated action '.repeat(60))),
    ];
    const deferred = buildDeferredDaemonProjectionSections(
      DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
        protocolVersion: 1, projectionDigest: 'a'.repeat(64),
        projection: {
          ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE, agentsById: {}, diagnostics: [],
          actionsById: Object.fromEntries(actions.map(entry => [
            buildQualifiedPluginContributionKey({ pluginId: entry.pluginId, localId: entry.id }), entry,
          ])),
          familiesById: { machineProvisioners: { family: 'machineProvisioners', entriesById: Object.fromEntries(
            providers.map(({ provider, definition, manifest }) => {
              const key = buildQualifiedPluginContributionKey(provider);
              return [key, { id: key, pluginId: provider.pluginId, pluginVersion: manifest.version, definition }];
            }),
          ) } },
        },
      }),
    );
    boundary.rpc.mockImplementation(async (request: {
      method: string;
      payload: { sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] }; sectionDemand?: readonly string[] };
    }) => {
      if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
        return { ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
      }
      const { sectionRead, sectionDemand } = request.payload;
      return sectionRead
        ? deferred.read(sectionRead.digest, sectionRead.offset, sectionRead.includeDigests)
        : deferred.describe(sectionDemand);
    });

    const names = ['Studio sandbox', 'Review sandbox', 'Build sandbox'];
    const presets = names.map((name, index) => {
      const { provider, definition } = providers[index % providers.length]!;
      return createPlainManagedMachinePresetFixture({
        id: `saved-preset-${index}`, homeId, revision: 1, name, owner: { kind: 'account', accountId },
        controller: { machineId: machine.id, installationId: 'presets-installation' },
        launch: { name, provider, schemaVersion: definition.schemaVersion, choices: {} },
      }).opened;
    });
    function PresetRows() {
      const anatomy = usePresetTableAnatomy({ host: 'presets', facts: { inUse: true, lastUsed: true, nextStep: false }, onNextStep() {} });
      return <>{presets.map(preset => <PresetRow key={preset.id} preset={preset} anatomy={anatomy} />)}</>;
    }
    function PresetRow({ preset, anatomy }: Readonly<{
      preset: typeof presets[number];
      anatomy: ReturnType<typeof usePresetTableAnatomy>;
    }>) {
      const item = usePresetTableRowItem({ key: preset.id, title: preset.name, preset, serverId });
      const layout = { fieldColumns: true };
      const size = anatomy.fields?.find(field => field.key === 'size');
      return <>{anatomy.glyph(item, layout)}{anatomy.byline?.(item, layout)}{size?.render(item)}</>;
    }
    const screen = await renderScreen(<PresetRows />);
    try {
      await waitForHomeGovernance(() => {
        for (const { definition } of providers) expect(screen.getTextContent()).toContain(definition.title);
      });
      const reads = boundary.rpc.mock.calls.filter(([request]) =>
        request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
      expect(reads).toHaveLength(providers.length);
    } finally {
      await screen.unmount();
    }
  });

  it('does not hydrate actionsById/resourcesById/connectedAccounts, does not re-issue list, and skips bundled loads when controller covers account offers', async () => {

    const serverId = await harness.addHome({
      name: 'Build',
      serverUrl: 'https://picker-sections.example',
      serverIdentityId: 'srv_picker_sections',
      accountId: 'owner',
      currentAccount: true,
    });
    const scopeId = resolveServerProfileScopeIdForIdentifier(serverId) || serverId;
    replacePluginAccountAvailabilityProjection({
      scope: { serverId: scopeId, accountId: 'owner' },
      snapshot: { availabilityCursor: 1, inventoryComplete: false, intentReads: [], materializations: [], snapshots: [] },
    });

    const machine = createControllerFixture({ id: 'controller-1', installationId: 'inst-1', activeAt: Date.now() });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);
    const machineRow = { ...createPlainMachineRowFixture({ id: machine.id, accountId: 'owner', machine }), installationId: 'inst-1' };

    const vercelDescriptor = vercelManifest.contributes.machineProvisioners[0]!;
    const controllerProvisioners: MachineProvisionersListResultV1['provisioners'] = Array.from({ length: 26 }, (_, index) => {
      const localId = index === 0 ? vercelDescriptor.id : `test-offer-${index}`;
      return {
        contribution: { pluginId: vercelManifest.id, localId },
        occurrenceId: 'occ:vercel',
        credentialPurposes: [],
        acquireExecutionTarget: 'daemon',
        descriptor: { ...vercelDescriptor, id: localId },
      };
    });

    const sectionsRead = new Set<string>();
    const actionKey = buildQualifiedPluginContributionKey({ pluginId: vercelManifest.id, localId: 'repair' });
    const projectedAction = PluginProjectedActionV2Schema.parse({
      id: 'repair',
      pluginId: vercelManifest.id,
      occurrenceId: 'occ:vercel',
      title: 'Repair Vercel',
      scopes: ['global'],
      surfaces: ['ui'],
      execution: { target: 'daemon' },
      dangerLevel: 'safe',
      available: true,
    });
    const deferred = buildDeferredDaemonProjectionSections(
      DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
        protocolVersion: 1,
        projectionDigest: 'a'.repeat(64),
        projection: {
          ...PLUGIN_PROVIDER_DAEMON_PROJECTION_FIXTURE,
          agentsById: {},
          diagnostics: [],
          installedPackagesById: {
            [vercelManifest.id]: {
              id: vercelManifest.id,
              displayName: 'Vercel',
              version: '1.0.0',
              enabled: true,
              source: { kind: 'bundled' as const, locator: `bundled:${vercelManifest.id}` },
            },
          },
          actionsById: { [actionKey]: projectedAction },
          resourcesById: {
            [`${vercelManifest.id}/guide`]: {
              id: 'guide',
              pluginId: vercelManifest.id,
              occurrenceId: 'occ:vercel',
              resourceKind: 'asset',
              path: 'guide.txt',
              contentType: 'text/plain',
            },
          },
        },
      }),
    );
    const sectionByDigest = new Map(Object.entries(deferred.manifest.sections).map(([section, digest]) => [digest, section]));
    boundary.rpc.mockImplementation(async (request: { method: string; payload: unknown }) => {
      if (request.method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
        return { ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
      }
      const read = (request.payload as { sectionRead?: { digest: string; offset: number; includeDigests?: readonly string[] } })?.sectionRead;
      if (!read) return deferred.manifest;
      for (const digest of [read.digest, ...(read.includeDigests ?? [])]) {
        const section = sectionByDigest.get(digest);
        if (section) sectionsRead.add(section);
      }
      return deferred.read(read.digest, read.offset, read.includeDigests);
    });

    const listBoundary = await answerExternalActionAccountForHome(harness, serverId, {
      machineId: machine.id,
      installationId: 'inst-1',
      actionId: 'machines.provisioners.list',
      tokenEpoch: 0,
      requesterInvocation: 'optional',
      execute: () => ({
        controller: { machineId: machine.id, installationId: 'inst-1' },
        provisioners: controllerProvisioners,
      }),
    });
    await answerExternalActionAccountForHome(harness, serverId, {
      machineId: machine.id,
      installationId: 'inst-1',
      actionId: 'machines.provisioners.check',
      tokenEpoch: 0,
      requesterInvocation: 'optional',
      execute: input => {
        const batch = ProvisionersCheckBatchInputV1Schema.parse(input);
        expect(batch.contributions).toEqual(controllerProvisioners.map(offer => offer.contribution));
        return { checks: batch.contributions.map(() => ({ ok: true, result: { available: true } })) };
      },
    });
    const installedMachineRow = { ...machineRow, installationMlDsa65PublicKey: listBoundary.machine.installationMlDsa65PublicKey };
    harness.answer(serverId, 'POST /v1/machines/read-batch', {
      select: async (body) => ({
        body: await createMachineReadBatchResponseFixture(body, (id) => (id === installedMachineRow.id ? installedMachineRow : null)).json(),
      }),
    });

    const screen = await renderScreen(
      <ListPresentationProvider value="page">
        <MachineProvisionerPicker serverId={serverId} />
      </ListPresentationProvider>,
    );
    try {
      await waitForHomeGovernance(() => {
        const cards = screen.tree.findAll((node) => Array.isArray(node.props.cards)).flatMap((node) => node.props.cards);
        const cardsById = new Map(cards.map(card => [card.id, card]));
        for (const offer of controllerProvisioners) {
          expect(cardsById.get(buildQualifiedPluginContributionKey(offer.contribution))?.needsSetup).toBeUndefined();
          expect(cardsById.has(buildQualifiedPluginContributionKey(offer.contribution))).toBe(true);
        }
      });
      await new Promise((resolve) => setTimeout(resolve, 150));

      expect(sectionsRead.has('actionsById')).toBe(false);
      expect(sectionsRead.has('resourcesById')).toBe(false);
      expect(sectionsRead.has('familiesById.connectedAccounts')).toBe(false);
      expect(harness.requestsFor('/v1/actions/machines.provisioners.list')).toHaveLength(1);
      expect(harness.requestsFor('/v1/actions/machines.provisioners.check')).toHaveLength(1);
      expect(harness.requestsFor('/v1/actions/machines.provisioners.check/execution-authorization')).toHaveLength(1);
      const projectionReads = boundary.rpc.mock.calls.flatMap(([request]) =>
        request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
          ? [request.payload.sectionRead ? 'section' : 'manifest'] : []);
      expect(projectionReads).toEqual(['manifest', 'section', 'section']);
      // Vercel is already answered by controller, Lima is unconditionally controller-local: zero bundled declaration loads!
      expect(loadVercelSpy).not.toHaveBeenCalled();
      expect(loadLimaSpy).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
    }
  });

  it('publishes controller provisioners immediately and does not re-issue list when missing account declarations load', async () => {
    const deferredVercel = createDeferred<LoadedBundledDeclaration>();
    activeVercelLoader = () => deferredVercel.promise;

    const serverId = await harness.addHome({
      name: 'Build',
      serverUrl: 'https://picker-fast-publish.example',
      serverIdentityId: 'srv_picker_fast_publish',
      accountId: 'owner',
      currentAccount: true,
    });
    const scopeId = resolveServerProfileScopeIdForIdentifier(serverId) || serverId;
    replacePluginAccountAvailabilityProjection({
      scope: { serverId: scopeId, accountId: 'owner' },
      snapshot: { availabilityCursor: 1, inventoryComplete: false, intentReads: [], materializations: [], snapshots: [] },
    });

    const machine = createControllerFixture({ id: 'controller-2', installationId: 'inst-2', activeAt: Date.now() });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);
    const machineRow = { ...createPlainMachineRowFixture({ id: machine.id, accountId: 'owner', machine }), installationId: 'inst-2' };

    const limaDescriptor = limaManifest.contributes.machineProvisioners[0]!;
    const listBoundary = await answerExternalActionAccountForHome(harness, serverId, {
      machineId: machine.id,
      installationId: 'inst-2',
      actionId: 'machines.provisioners.list',
      tokenEpoch: 0,
      requesterInvocation: 'optional',
      execute: () => ({
        controller: { machineId: machine.id, installationId: 'inst-2' },
        provisioners: [{
          contribution: { pluginId: limaManifest.id, localId: limaDescriptor.id },
          occurrenceId: 'occ:lima',
          credentialPurposes: [],
          acquireExecutionTarget: 'daemon' as const,
          descriptor: limaDescriptor,
        }],
      }),
    });
    await answerExternalActionAccountForHome(harness, serverId, {
      machineId: machine.id,
      installationId: 'inst-2',
      actionId: 'machines.provisioners.check',
      tokenEpoch: 0,
      requesterInvocation: 'optional',
      execute: () => ({ available: true }),
    });
    const installedMachineRow = { ...machineRow, installationMlDsa65PublicKey: listBoundary.machine.installationMlDsa65PublicKey };
    harness.answer(serverId, 'POST /v1/machines/read-batch', {
      select: async (body) => ({
        body: await createMachineReadBatchResponseFixture(body, (id) => (id === installedMachineRow.id ? installedMachineRow : null)).json(),
      }),
    });
    boundary.rpc.mockResolvedValue({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });

    const screen = await renderScreen(
      <ListPresentationProvider value="page">
        <MachineProvisionerPicker serverId={serverId} />
      </ListPresentationProvider>,
    );
    try {
      // Lima from controller MUST appear even while Vercel's bundled declaration load is still pending!
      await waitForHomeGovernance(() => {
        const cards = screen.tree.findAll((node) => Array.isArray(node.props.cards)).flatMap((node) => node.props.cards);
        expect(cards.some((c) => c.id === buildQualifiedPluginContributionKey({ pluginId: limaManifest.id, localId: limaDescriptor.id }))).toBe(true);
      });
      // Now resolve Vercel's bundled declaration: Vercel should merge in WITHOUT re-issuing controller machines.provisioners.list!
      deferredVercel.resolve({
        pluginId: vercelManifest.id,
        pluginVersion: vercelManifest.version,
        packageName: '@happier-dev/plugins-machine-vercel',
        displayName: 'Vercel Machines',
        hasMachineProvisioners: true,
        entriesById: {},
        normalizedManifest: vercelManifest,
      });
      await waitForHomeGovernance(() => {
        const cards = screen.tree.findAll((node) => Array.isArray(node.props.cards)).flatMap((node) => node.props.cards);
        expect(cards.some((c) => c.id === buildQualifiedPluginContributionKey({ pluginId: vercelManifest.id, localId: vercelManifest.contributes.machineProvisioners[0]!.id }))).toBe(true);
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(harness.requestsFor('/v1/actions/machines.provisioners.list')).toHaveLength(1);
    } finally {
      deferredVercel.resolve({
        pluginId: vercelManifest.id,
        pluginVersion: vercelManifest.version,
        packageName: '@happier-dev/plugins-machine-vercel',
        displayName: 'Vercel Machines',
        hasMachineProvisioners: true,
        entriesById: {},
        normalizedManifest: vercelManifest,
      });
      await screen.unmount();
    }
  });

  it('validates 470 machine administration targets without invoking per-machine Zod safeParse', () => {
    const spy = vi.spyOn(MachineAdministrationTargetV1Schema, 'safeParse');
    const machines = Array.from({ length: 470 }, (_, idx) =>
      createControllerFixture({ id: `machine-${idx}`, installationId: `inst-${idx}`, activeAt: 1000 + idx }),
    );
    const rows = buildMachineAdministrationCandidateInventoryRowsFromSnapshots({
      snapshots: [{
        kind: 'resolved',
        profileId: 'home-1',
        serverIdentityId: 'srv_validhome123456',
        serverName: 'Home',
        accountId: 'owner',
        observation: 'live',
        machines,
      }],
    });
    expect(rows).toHaveLength(470);
    expect(spy.mock.calls.length).toBeLessThanOrEqual(2);
    spy.mockRestore();
  });
});
