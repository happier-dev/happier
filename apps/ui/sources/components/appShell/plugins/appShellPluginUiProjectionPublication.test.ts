import { describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { renderHook } from '@/dev/testkit';
import { PluginMachineExecutionOriginV1Schema } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { PluginMachineMaterializationV1Schema, PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { PluginDeclarativeProjectedModelV1Schema, projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { createPluginAccountAvailabilityReader, createPluginAccountAvailabilityReaderStore } from '@/sync/domains/plugins/availability/reader';

import { EMPTY_PLUGIN_UI_PROJECTION, normalizePluginInstalledUiDeclarations, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { PluginUiProjectionCurrentness } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { readPluginUiContributionSupplies } from '@/sync/domains/plugins/ui/projectionUnion';
import * as projectionUnion from '@/sync/domains/plugins/ui/projectionUnion';
import * as projectionIndex from '@/sync/domains/plugins/ui/projectionUnionIndex';
import * as originCandidates from '@/sync/domains/plugins/ui/projectionUnionCandidates';
import { BUNDLED_ACCOUNT_CONNECTED_SERVICE_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import { projectConnectedAccountDescriptorV1 } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import { advanceConnectedAccountDescriptorProjectionState, createConnectedAccountDescriptorProjectionLoadingState } from '@/sync/domains/connectedServices/connectedAccountDescriptorProjection';
import { projectConnectedServiceRegistryEntries } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { buildConnectedServicesIndexModel } from '@/components/settings/connectedServices/model/buildConnectedServicesIndexModel';
import { presentConnectedServiceIndexDiagnostics, presentConnectedServiceRegistryReadState } from '@/components/settings/connectedServices/model/presentConnectedServiceIndexDiagnostics';
import { buildConnectedServicesAddChoices, presentConnectedServicesAddMenuNotice } from '@/components/settings/connectedServices/collection/connectedServicesAddChoices';
import { resolveWidgetPlacementBySurface } from '@/sync/domains/plugins/ui/widgetContract';
import { PLUGIN_MANIFEST as ANALYTICS_VIEWS_MANIFEST } from '../../../../../../packages/plugins/analytics-views/src/manifest';
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_WIDGET_ID } from '../../../../../../packages/plugins/analytics-views/src/actionIds';
import { createAppShellPluginUiProjectionPublication } from './appShellPluginUiProjectionPublication';
import {
    publishCommittedAppShellPluginUiProjection,
    readCurrentAppShellPluginUiExecutionOriginCandidates,
    readCurrentAppShellPluginUiProjection,
    subscribeCommittedAppShellPluginUiExecutionOriginCandidates,
    subscribeCommittedAppShellPluginUiProjection,
} from './committedPluginUiProjection';

function translationProjection(generation: number, title: string): PluginUiProjectionModel {
    return Object.freeze({ ...EMPTY_PLUGIN_UI_PROJECTION, generation,
        installedPackagesById: Object.freeze({ 'acme.publication': { id: 'acme.publication', displayName: 'Publication',
            version: '1.0.0', enabled: true, source: { kind: 'registryPackage' as const, locator: 'acme.publication' } } }),
        translationsByPluginId: Object.freeze({ 'acme.publication': Object.freeze({ id: 'translations:acme.publication',
            pluginId: 'acme.publication', contributionKind: 'translations' as const, locales: ['en'], bundles: { en: { title } } }) }),
    });
}

function currentness(projection: PluginUiProjectionModel): PluginUiProjectionCurrentness {
    return Object.freeze({ pluginUiProjection: projection, pluginBrowserProjection: null,
        phase: 'current', interactionEnabled: true, machineId: 'machine', serverId: null,
        platform: 'web', accountLifetime: null });
}

describe('AppShell projection source publication', () => {
    it('does not rebuild a declaration index for each Machine replica of an admitted installation', () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const scope = { serverId: 'replica-home', accountId: 'replica-account' };
        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: [] });
        const seed = PluginMachineMaterializationV1Schema.parse({
            serverIdentityId: 'srv_test', machineId: 'machine-0', materializationId: 'replica-0',
            pluginId: 'acme.replicas', version: '1.0.0', sourceClass: 'localPath', portableRelease: false,
            uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1, declaredUiEntries: {},
            declaredManifest: { schemaVersion: 2, id: 'acme.replicas', version: '1.0.0', displayName: 'Replicas',
                runtime: { apiVersion: 1 }, contributes: { registrySources: [{ id: 'skills', title: 'Skills',
                    format: 'git', kinds: ['skill'], url: 'https://example.com/skills' }] } },
        });
        const machines = Array.from({ length: 32 }, (_, index) => `machine-${index}`);
        const materializations = machines.map((machineId, index) => ({ ...seed, machineId, materializationId: `replica-${index}` }));
        const indexPreparation = vi.spyOn(projectionIndex, 'prepareProjectionPluginIndex');
        try {
            store.replace({ scope, snapshot: { availabilityCursor: 1, intentReads: [], materializations, snapshots: [] } });
            const availabilityInputs = store.bind(scope).readUiProjectionInputs();
            const installations = availabilityInputs?.installedPlugins?.[0]?.installations ?? [];
            const replicaModels = new Set(installations.map(row => row.uiModel));
            expect(replicaModels.size).toBe(machines.length);
            expect(new Set(installations.map(row =>
                row.uiModel.installedPackagesById['acme.replicas']?.source?.locator)).size).toBe(machines.length);
            // d00e543ce7a indexes declarations with for-in; measure the canonical index owner.
            expect(indexPreparation.mock.calls.filter(([model, previous]) =>
                !previous && Object.hasOwn(model.registrySourcesById, 'acme.replicas/skills'))).toHaveLength(1);
            owner.publishSources({ accountLifetime: null, availabilityInputs, hostBundledUiEnabled: false,
                activeServerId: scope.serverId, serverProfilesGeneration: 0, activeInventoryLoaded: true,
                onlineMachineIds: machines, selectableMachineIds: machines });
            expect(owner.getSnapshot().pluginUiProjection?.registrySourcesById['acme.replicas/skills']?.pluginId)
                .toBe('acme.replicas');
            expect(indexPreparation.mock.calls.filter(([model, previous]) => replicaModels.has(model) && !previous)).toHaveLength(0);
            expect(indexPreparation.mock.calls.filter(([model, previous]) =>
                previous && model.installedPackagesById['acme.replicas']?.source?.locator.startsWith('replica-'))).toHaveLength(0);
            const composeMachine = projectionUnion.createInstalledPluginUiProjectionDeclarationBatch();
            const publishedDeclarations = installations.map(row => {
                const model = composeMachine([row.uiModel]);
                const slice = projectionIndex.readPublishedProjectionPluginIndex(model)?.slices['acme.replicas'];
                expect(slice?.model.registrySourcesById['acme.replicas/skills'])
                    .toBe(row.uiModel.registrySourcesById['acme.replicas/skills']);
                expect(slice?.model.installedPackagesById['acme.replicas'])
                    .toBe(row.uiModel.installedPackagesById['acme.replicas']);
                return slice?.entries;
            });
            expect(new Set(publishedDeclarations).size).toBe(1);
        } finally {
            indexPreparation.mockRestore(); owner.dispose(); store.clear();
        }
    });

    it('finalizes each Machine declaration vector once with linear element work and retains unrelated identities', async () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: [] });
        const scope = { serverId: 'server-linear', accountId: 'account-linear' };
        const rows = Array.from({ length: 100 }, (_, index) => {
            const pluginId = `acme.linear-${index}`;
            return PluginMachineMaterializationV1Schema.parse({
                serverIdentityId: 'srv_test', machineId: index < 99 ? 'machine-a' : 'machine-b', materializationId: pluginId,
                pluginId, version: '1.0.0', sourceClass: 'localPath', portableRelease: false,
                uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1,
                declaredManifest: { schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: pluginId,
                    runtime: { apiVersion: 1 }, contributes: { registrySources: [{ id: 'skills', title: 'Skills',
                        format: 'git', kinds: ['skill'], url: `https://example.com/${index}` }] } }, declaredUiEntries: {},
            });
        });
        const sources = { accountLifetime: null, hostBundledUiEnabled: false, activeServerId: scope.serverId,
            serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: ['machine-a', 'machine-b'], selectableMachineIds: ['machine-a', 'machine-b'] };
        const prepare = (materializations: typeof rows) => {
            store.replace({ scope, snapshot: { availabilityCursor: 1, intentReads: [], materializations, snapshots: [] } });
            return store.bind(scope).readUiProjectionInputs();
        };
        const inputs = prepare(rows);
        const markers = new Set(inputs?.installedPlugins?.flatMap(plugin => plugin.installations.map(row => row.uiModel)));
        let vectors = 0, elements = 0;
        const freeze = Object.freeze;
        const counter = vi.spyOn(Object, 'freeze').mockImplementation(value => {
            if (Array.isArray(value) && value.length > 0 && value.every(item => markers.has(item))) {
                vectors++; elements += value.length;
            }
            return freeze(value);
        });
        try {
            owner.publishSources({ ...sources, availabilityInputs: inputs });
            expect.soft(vectors).toBe(2);
            expect.soft(elements).toBe(rows.length);
            const key = `${rows[99]!.pluginId}/skills`;
            let renders = 0;
            const hook = await renderHook(() => {
                renders++;
                return React.useSyncExternalStore(listener => owner.subscribe(listener, 'committed'),
                    () => owner.getSnapshot().pluginUiProjection?.registrySourcesById[key]);
            });
            try {
                const initial = hook.getCurrent();
                expect(initial).toBeDefined();
                const settled = renders;
                const edited = rows.map((row, index) => index === 0 ? { ...row, declaredManifest: {
                    ...row.declaredManifest!, displayName: 'Edited',
                } } : row);
                const editedInputs = prepare(edited);
                for (const plugin of editedInputs?.installedPlugins ?? []) {
                    for (const installation of plugin.installations) markers.add(installation.uiModel);
                }
                vectors = 0;
                elements = 0;
                await act(async () => { owner.publishSources({ ...sources, availabilityInputs: editedInputs }); });
                expect.soft(vectors).toBe(1);
                expect.soft(elements).toBe(99);
                counter.mockRestore();
                expect(owner.getSnapshot().pluginUiProjection?.installedPackagesById[rows[0]!.pluginId]?.displayName).toBe('Edited');
                expect(hook.getCurrent()).toBe(initial);
                expect(renders).toBe(settled);
                await act(async () => { owner.publishSources({ ...sources,
                    availabilityInputs: prepare(edited.filter((_, index) => index !== 99)) }); });
                expect(hook.getCurrent()).toBeUndefined();
                await act(async () => { owner.publishSources({ ...sources, availabilityInputs: prepare(edited) }); });
                expect(hook.getCurrent()).toBeDefined();
            } finally { await hook.unmount(); }
        } finally { counter.mockRestore(); owner.dispose(); store.clear(); }
    });

    it('derives execution origins only for a demanded plugin in an installed catalog', () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const derive = vi.spyOn(originCandidates, 'derivePluginUiExecutionOriginCandidateFacts');
        const pluginId = 'acme.publication';
        const packages = {
            ...translationProjection(1, 'Visible').installedPackagesById,
            ...Object.fromEntries(Array.from({ length: 65 }, (_, index) => {
                const id = `acme.closed-${index}`;
                return [id, { id, displayName: id, version: '1.0.0', enabled: true,
                    source: { kind: 'registryPackage' as const, locator: id } }];
            })),
        };
        const projection = Object.freeze({ ...translationProjection(1, 'Visible'), installedPackagesById: Object.freeze(packages) });
        const unbind = publishCommittedAppShellPluginUiProjection(() => owner.getSnapshot().pluginUiProjection,
            owner.readExecutionOriginCandidates, listener => owner.subscribe(listener, 'committed'),
            undefined, undefined, undefined, owner.acquireExecutionOriginDemand);
        try {
            owner.publishSources({ accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
                activeServerId: null, serverProfilesGeneration: 0, activeInventoryLoaded: true,
                onlineMachineIds: ['machine'], selectableMachineIds: [] });
            owner.publishMachineCurrentness('machine', null, currentness(projection));
            expect(owner.getSnapshot().pluginUiProjection?.installedPackagesById).toHaveProperty([pluginId]);
            expect(owner.getSnapshot().candidateFactsByPluginId.size).toBe(0);
            expect(derive).not.toHaveBeenCalled();
            const exact = readCurrentAppShellPluginUiExecutionOriginCandidates(pluginId);
            expect(exact).toBe(owner.readExecutionOriginCandidates(pluginId));
            expect(owner.getSnapshot().candidateFactsByPluginId.size).toBe(0);
            expect(derive.mock.calls.map(([input]) => input.pluginId)).toEqual([pluginId]);
            const close = subscribeCommittedAppShellPluginUiExecutionOriginCandidates(pluginId, () => {});
            const closeSecond = subscribeCommittedAppShellPluginUiExecutionOriginCandidates(pluginId, () => {});
            try {
                expect([...owner.getSnapshot().candidateFactsByPluginId.keys()]).toEqual([pluginId]);
                const facts = owner.getSnapshot().candidateFactsByPluginId.get(pluginId);
                expect(facts).toBe(exact);
                close();
                expect(owner.getSnapshot().candidateFactsByPluginId.get(pluginId)).toBe(facts);
            } finally { close(); closeSecond(); }
            expect(owner.getSnapshot().candidateFactsByPluginId.size).toBe(0);
            expect(derive.mock.calls.map(([input]) => input.pluginId)).toEqual([pluginId]);
        } finally { unbind(); owner.dispose(); derive.mockRestore(); }
    });

    it('is pending until it first publishes, and unavailable only once its sources say so (Deploy an app starters)', () => {
        const owner = createAppShellPluginUiProjectionPublication();
        // Nothing published yet: a reader must keep waiting, never certify an empty catalog.
        expect(owner.getSnapshot().projectionUnion.phase).toBe('establishing');
        owner.publishSources({ accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
            activeServerId: 'server-none', serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: [], selectableMachineIds: [] });
        // Published with no Machine to read plugins from: settled, not pending.
        expect(owner.getSnapshot().projectionUnion.phase).toBe('unavailable');
    });
    it('keeps registry sources pending only for a Machine whose registry sources are unread (Deploy an app starters)', () => {
        const owner = createAppShellPluginUiProjectionPublication();
        try {
            // Nothing published yet: pending, with no Machine to read from.
            expect(owner.getSnapshot()).toMatchObject({ registrySourcesPending: true, registrySourcesPendingTargets: [] });
            owner.publishSources({ accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
                activeServerId: null, serverProfilesGeneration: 0, activeInventoryLoaded: true,
                onlineMachineIds: ['machine'], selectableMachineIds: ['machine'] });
            // An online Machine nobody has read yet may still carry the only source: it is the one to read.
            expect(owner.getSnapshot()).toMatchObject({ registrySourcesPending: true,
                registrySourcesPendingTargets: [{ machineId: 'machine', serverId: null }] });
            const establishing = { ...currentness(EMPTY_PLUGIN_UI_PROJECTION), phase: 'establishing' as const, interactionEnabled: false };
            owner.publishMachineCurrentness('machine', null, establishing);
            expect(owner.getSnapshot().registrySourcesPending).toBe(true);
            // Its registry sources answered (with none of this kind): settled, although its other sections still establish.
            owner.publishMachineCurrentness('machine', null, { ...establishing, registrySourcesCurrent: true,
                installedPackagesProjection: EMPTY_PLUGIN_UI_PROJECTION });
            expect(owner.getSnapshot().projectionUnion.hasEstablishingMembers).toBe(true);
            expect(owner.getSnapshot()).toMatchObject({ registrySourcesPending: false, registrySourcesPendingTargets: [] });
            // A Machine whose read failed is not pending either.
            owner.publishMachineCurrentness('machine', null, { ...establishing, phase: 'unavailable',
                unavailableReasonCode: 'plugin_daemon_unavailable' });
            expect(owner.getSnapshot().registrySourcesPending).toBe(false);
        } finally { owner.dispose(); }
    });
    it('tells committed readers when registry sources settle, so an imperative catalog read can wait on it', async () => {
        const owner = createAppShellPluginUiProjectionPublication();
        try {
            owner.publishSources({ accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
                activeServerId: null, serverProfilesGeneration: 0, activeInventoryLoaded: true,
                onlineMachineIds: ['machine'], selectableMachineIds: ['machine'] });
            const establishing = { ...currentness(EMPTY_PLUGIN_UI_PROJECTION), phase: 'establishing' as const, interactionEnabled: false };
            owner.publishMachineCurrentness('machine', null, establishing);
            expect(owner.getSnapshot().registrySourcesPending).toBe(true);
            await Promise.resolve();
            const committed = vi.fn();
            const unsubscribe = owner.subscribe(committed, 'committed');
            // Only the registry-source fact changes: the Machine answered its registry sources, the rest still establishes.
            owner.publishMachineCurrentness('machine', null, { ...establishing, registrySourcesCurrent: true });
            await Promise.resolve();
            expect(owner.getSnapshot().registrySourcesPending).toBe(false);
            expect(committed).toHaveBeenCalled();
            unsubscribe();
        } finally { owner.dispose(); }
    });
    it('settles Account discovery while passive Machine descriptor observers have no answer', async () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const store = createPluginAccountAvailabilityReaderStore();
        const scope = { serverId: 'server-discovery', accountId: 'account-discovery' };
        const reader = store.bind(scope);
        const sources = { accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
            activeServerId: scope.serverId, serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: ['machine'], selectableMachineIds: ['machine'] };
        const report = { ...currentness(translationProjection(1, 'Retained')), serverId: scope.serverId,
            phase: 'establishing' as const, interactionEnabled: false };
        try {
            owner.publishSources(sources);
            owner.publishMachineCurrentness('machine', null, report);
            expect(owner.getSnapshot().connectedAccountResolution.kind).toBe('loading');
            // Account discovery has answered; passive Machine observers have
            // issued no descriptor read and therefore cannot own its completion.
            store.replace({ scope, snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
            owner.publishSources({ ...sources, availabilityInputs: reader.readUiProjectionInputs() });
            const resolution = owner.getSnapshot().connectedAccountResolution;
            expect(resolution).toMatchObject({ kind: 'error', reason: 'partial_machine_failure' });
            const state = advanceConnectedAccountDescriptorProjectionState(
                createConnectedAccountDescriptorProjectionLoadingState('account-discovery'), resolution);
            expect(state.status).toBe('error');
            expect(projectConnectedServiceRegistryEntries(state).length).toBeGreaterThan(0);
            // Passive Machine coverage does not invalidate Account declarations.
            expect(presentConnectedServiceRegistryReadState(state)).toBeNull();

            await Promise.resolve();
            let publications = 0;
            const stop = owner.subscribe(() => { publications++; });
            for (let cursor = 2; cursor <= 10; cursor++) {
                store.replace({ scope, snapshot: { availabilityCursor: cursor, intentReads: [], materializations: [], snapshots: [] } });
                owner.publishSources({ ...sources, availabilityInputs: reader.readUiProjectionInputs() });
            }
            expect(publications).toBe(0);
            expect(owner.getSnapshot().connectedAccountResolution).toBe(resolution);
            owner.publishMachineCurrentness('machine', null, { ...report,
                connectedAccountProjection: { kind: 'ready', descriptors: [] } });
            expect(owner.getSnapshot().connectedAccountResolution.kind).toBe('ready');
            await Promise.resolve();
            expect(publications).toBe(1);
            stop();
        } finally { owner.dispose(); }
    });

    it('withdraws sign-in descriptors when their Machine leaves selectable membership, even with a retained ready answer', () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const sources = { accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
            activeServerId: null, serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: ['machine'], selectableMachineIds: ['machine'] };
        const report = currentness(translationProjection(1, 'Confirmed'));
        const email = BUNDLED_ACCOUNT_CONNECTED_SERVICE_DECLARATIONS['happier.channel.email/email-imap-smtp']!;
        const descriptor = projectConnectedAccountDescriptorV1({ descriptor: email.descriptor,
            pluginId: email.service.pluginId, serviceId: email.service.localId, provenance: 'first_party', sourceKind: 'bundled',
            availability: { state: 'available', reason: 'resolved' }, diagnostics: [] });
        try {
            owner.publishSources(sources);
            owner.publishMachineCurrentness('machine', null, { ...report,
                connectedAccountProjection: { kind: 'ready', descriptors: [descriptor] } });
            expect(owner.getSnapshot().connectedAccountResolution.descriptors).toHaveLength(1);
            owner.publishMachineCurrentness('machine', null, { ...report, phase: 'retainedOffline', interactionEnabled: false,
                connectedAccountProjection: { kind: 'ready', descriptors: [descriptor] } });
            owner.publishSources({ ...sources, selectableMachineIds: [] });
            expect(owner.getSnapshot().connectedAccountResolution).toMatchObject({ kind: 'ready', descriptors: [] });
        } finally { owner.dispose(); }
    });

    it('publishes pending, ready and failed Machine reads without inventing offline while establishing', () => {
        const owner = createAppShellPluginUiProjectionPublication();
        owner.publishSources({ accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
            activeServerId: null, serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: ['machine'], selectableMachineIds: ['machine'] });
        const report = currentness(translationProjection(1, 'Confirmed'));
        try {
            // A prior failed descriptor answer is not a verdict for an attempt
            // whose canonical currentness is still being established.
            owner.publishMachineCurrentness('machine', null, { ...report,
                phase: 'establishing', interactionEnabled: false,
                connectedAccountProjection: { kind: 'error', reason: 'transport' } });
            expect(owner.getSnapshot().projectionUnion.phase).toBe('establishing');
            expect(owner.getSnapshot().connectedAccountResolution.kind).toBe('loading');
            const email = BUNDLED_ACCOUNT_CONNECTED_SERVICE_DECLARATIONS['happier.channel.email/email-imap-smtp']!;
            const descriptor = projectConnectedAccountDescriptorV1({ descriptor: email.descriptor,
                pluginId: email.service.pluginId, serviceId: email.service.localId,
                provenance: 'first_party', sourceKind: 'bundled', availability: { state: 'available', reason: 'resolved' }, diagnostics: [] });
            const confirmed = advanceConnectedAccountDescriptorProjectionState(createConnectedAccountDescriptorProjectionLoadingState('account'),
                { kind: 'ready', descriptors: [descriptor], conflicts: [] });
            const pending = advanceConnectedAccountDescriptorProjectionState(confirmed, owner.getSnapshot().connectedAccountResolution);
            const entries = projectConnectedServiceRegistryEntries(pending);
            // Account-direct setup remains available without a Machine answer;
            // the retained descriptor still grants no native execution authority.
            expect(entries.find(entry => entry.service?.pluginId === email.service.pluginId && entry.service.localId === email.service.localId))
                .toMatchObject({ executable: false, projectionStatus: 'loading' });
            const model = buildConnectedServicesIndexModel({ transport: 'advertised-v4',
                entries, qualifiedAccounts: [], qualifiedGroups: [], legacyServices: [],
                defaultAccountByServiceKey: {}, resolveLabel: () => 'Email', resolveFallbackEntry: () => null,
                presentDiagnostics: entry => presentConnectedServiceIndexDiagnostics({ entry }), loadingLabel: 'Loading' });
            const choices = buildConnectedServicesAddChoices({ model, gateways: { status: 'unavailable', choices: [] },
                gatewayAdmission: { canAdd: false, reason: null }, gatewayPresentation: () => ({ title: '', purpose: null }) });
            expect(choices.find(choice => choice.serviceKey === 'happier.channel.email/email-imap-smtp'))
                .toMatchObject({ disabled: false, reason: 'Loading', href: null });
            expect(presentConnectedServicesAddMenuNotice(choices)).toBeNull();

            owner.publishMachineCurrentness('machine', null, { ...report,
                connectedAccountProjection: { kind: 'ready', descriptors: [] } });
            expect(owner.getSnapshot().projectionUnion.phase).toBe('current');
            expect(owner.getSnapshot().connectedAccountResolution.kind).toBe('ready');

            owner.publishMachineCurrentness('machine', null, { ...report,
                phase: 'unavailable', interactionEnabled: false,
                unavailableReasonCode: 'plugin_machine_unreachable',
                connectedAccountProjection: { kind: 'ready', descriptors: [descriptor] } });
            expect(owner.getSnapshot().projectionUnion.phase).toBe('unavailable');
            expect(owner.getSnapshot().connectedAccountResolution).toMatchObject({ kind: 'error', reason: 'transport' });
        } finally { owner.dispose(); }
    });

    it('settles cold declaration discovery on initial Availability failure and recovers without replacing confirmed content', () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const store = createPluginAccountAvailabilityReaderStore();
        const scope = { serverId: 'server-failed', accountId: 'account-failed' };
        const reader = store.bind(scope);
        const sources = { accountLifetime: null, hostBundledUiEnabled: true, activeServerId: null,
            serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: ['machine'], selectableMachineIds: ['machine'] };
        try {
            owner.publishSources({ ...sources, availabilityInputs: reader.readUiProjectionInputs() });
            expect(owner.getSnapshot().projectionUnion.phase).toBe('establishing');
            store.fail({ scope, code: 'plugin_availability_invalid_response' });
            owner.publishSources({ ...sources, availabilityInputs: reader.readUiProjectionInputs() });
            const failed = owner.getSnapshot();
            expect(failed.projectionUnion).toMatchObject({ phase: 'unavailable', hasEstablishingMembers: false,
                unavailableReasonCode: 'plugin_availability_invalid_response', interactionEnabled: false });
            store.fail({ scope, code: 'plugin_availability_invalid_response' });
            owner.publishSources({ ...sources, availabilityInputs: reader.readUiProjectionInputs() });
            expect(owner.getSnapshot()).toBe(failed);

            store.replace({ scope, snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
            owner.publishSources({ ...sources, availabilityInputs: reader.readUiProjectionInputs() });
            expect(owner.getSnapshot().projectionUnion.unavailableReasonCode).not.toBe('plugin_availability_invalid_response');
            owner.publishMachineCurrentness('machine', null, currentness(translationProjection(1, 'Confirmed')));
            const confirmed = owner.getSnapshot();
            store.fail({ scope, code: 'plugin_availability_invalid_response' });
            owner.publishSources({ ...sources, availabilityInputs: reader.readUiProjectionInputs() });
            expect(owner.getSnapshot()).toBe(confirmed);
            expect(confirmed.pluginUiProjection?.translationsByPluginId['acme.publication']).toBeDefined();
        } finally { owner.dispose(); }
    });

    it.each([
        ['plugin_availability_invalid_response', 'malformed'],
        ['plugin_availability_unavailable', 'transport'],
    ] as const)('keeps %s visible to Connected Services through full and incremental publications', (code, reason) => {
        const owner = createAppShellPluginUiProjectionPublication();
        const store = createPluginAccountAvailabilityReaderStore();
        const scope = { serverId: 'server-connected-failure', accountId: 'account-connected-failure' };
        const reader = store.bind(scope);
        const sources = { accountLifetime: null, hostBundledUiEnabled: true, activeServerId: null,
            serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: ['machine'], selectableMachineIds: ['machine'] };
        const report = currentness(translationProjection(1, 'Confirmed'));
        try {
            owner.publishSources({ ...sources, availabilityInputs: reader.readUiProjectionInputs() });
            expect(owner.getSnapshot().connectedAccountResolution.kind).toBe('loading');
            store.fail({ scope, code });
            owner.publishSources({ ...sources, availabilityInputs: reader.readUiProjectionInputs() });
            expect(owner.getSnapshot().connectedAccountResolution).toMatchObject({ kind: 'error', reason });
            const cold = advanceConnectedAccountDescriptorProjectionState(createConnectedAccountDescriptorProjectionLoadingState('account'),
                owner.getSnapshot().connectedAccountResolution);
            expect(cold).toMatchObject({ status: 'error', errorReason: reason });
            expect(presentConnectedServiceRegistryReadState(cold)).not.toBeNull();

            // A healthy Machine must not erase the Account acquisition failure.
            owner.publishMachineCurrentness('machine', null, { ...report,
                connectedAccountProjection: { kind: 'ready', descriptors: [] } });
            expect(owner.getSnapshot().connectedAccountResolution).toMatchObject({ kind: 'error', reason });
            const email = BUNDLED_ACCOUNT_CONNECTED_SERVICE_DECLARATIONS['happier.channel.email/email-imap-smtp']!;
            const descriptor = projectConnectedAccountDescriptorV1({ descriptor: email.descriptor,
                pluginId: email.service.pluginId, serviceId: email.service.localId, provenance: 'first_party', sourceKind: 'bundled',
                availability: { state: 'available', reason: 'resolved' }, diagnostics: [] });
            // Same UI facts: this descriptor arrival takes the incremental path.
            const answered = { ...report, connectedAccountProjection: { kind: 'ready' as const, descriptors: [descriptor] } };
            owner.publishMachineCurrentness('machine', null, answered);
            const failed = owner.getSnapshot().connectedAccountResolution;
            expect(failed).toMatchObject({ kind: 'error', reason, descriptors: [expect.objectContaining({ id: descriptor.id })] });
            const partial = advanceConnectedAccountDescriptorProjectionState(cold, failed);
            expect(partial).toMatchObject({ status: 'stale', errorReason: reason });
            expect(presentConnectedServiceRegistryReadState(partial)).not.toBeNull();
            owner.publishMachineCurrentness('machine', null, { ...answered, connectedAccountProjection: { ...answered.connectedAccountProjection } });
            expect(owner.getSnapshot().connectedAccountResolution).toBe(failed);
            owner.publishSources({ ...sources, serverProfilesGeneration: 1, availabilityInputs: reader.readUiProjectionInputs() });
            expect(owner.getSnapshot().connectedAccountResolution).toBe(failed);

            store.replace({ scope, snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
            owner.publishSources({ ...sources, availabilityInputs: reader.readUiProjectionInputs() });
            const recovered = advanceConnectedAccountDescriptorProjectionState(partial, owner.getSnapshot().connectedAccountResolution);
            expect(recovered).toMatchObject({ status: 'ready', errorReason: null });
            expect(recovered.descriptors).toHaveLength(1);
            expect(presentConnectedServiceRegistryReadState(recovered)).toBeNull();
        } finally { owner.dispose(); }
    });

    it('publishes presented plugin slices only while the full Machine catalog is establishing', () => {
        const owner = createAppShellPluginUiProjectionPublication();
        owner.publishSources({ accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false, activeServerId: null,
            serverProfilesGeneration: 0, activeInventoryLoaded: true, onlineMachineIds: ['machine'], selectableMachineIds: ['machine'] });
        const complete = translationProjection(1, 'Complete catalog');
        const presented = translationProjection(2, 'Presented slice');
        try {
            for (const phase of ['establishing', 'current', 'retainedOffline', 'unavailable'] as const) {
                for (const presentedPluginIds of [new Set(['acme.publication']), new Set<string>()]) {
                    owner.publishMachineCurrentness('machine', null, { ...currentness(complete), phase,
                        installedPackagesProjection: presented, presentedPluginIds, interactionEnabled: phase === 'current' });
                    expect(owner.getSnapshot().pluginUiProjection?.translationsByPluginId['acme.publication']?.bundles)
                        .toEqual({ en: { title: phase === 'establishing' ? 'Presented slice' : 'Complete catalog' } });
                }
            }
        } finally { owner.dispose(); }
    });

    it('settles the restored Machine descriptor answer while unrelated UI establishment is still pending', () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const sources = { accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false, activeServerId: null,
            serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: ['machine'], selectableMachineIds: ['machine'] };
        const report = { ...currentness(translationProjection(1, 'Confirmed')), phase: 'establishing' as const, interactionEnabled: false };
        try {
            owner.publishSources(sources);
            owner.publishMachineCurrentness('machine', null, { ...report, phase: 'unavailable',
                connectedAccountProjection: { kind: 'error', reason: 'transport' } });
            expect(owner.getSnapshot().connectedAccountResolution.kind).toBe('error');
            owner.publishMachineCurrentness('machine', null, { ...report, connectedAccountProjection: { kind: 'loading' } });
            expect(owner.getSnapshot().connectedAccountResolution.kind).toBe('loading');
            owner.publishMachineCurrentness('machine', null, { ...report, connectedAccountProjection: { kind: 'ready', descriptors: [] } });
            expect(owner.getSnapshot().projectionUnion.phase).toBe('establishing');
            expect(owner.getSnapshot().connectedAccountResolution).toMatchObject({ kind: 'ready', descriptors: [] });
        } finally { owner.dispose(); }
    });

    it('derives a cold wave of 148 Machine reports once and preserves untouched reports on later changes', async () => {
        const factory = vi.spyOn(projectionUnion, 'createPluginUiProjectionUnionPublication');
        const owner = createAppShellPluginUiProjectionPublication();
        const machines = Object.freeze(Array.from({ length: 148 }, (_, index) => `machine-${index}`));
        owner.publishSources({ accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
            activeServerId: null, serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: machines, selectableMachineIds: machines });
        const created = factory.mock.results.at(-1);
        if (created?.type !== 'return') throw new Error('Expected real union owner');
        const derivations = vi.spyOn(created.value, 'publish');
        const listener = vi.fn();
        const stop = owner.subscribe(listener);
        const reports = machines.map(machineId => ({ ...currentness(EMPTY_PLUGIN_UI_PROJECTION), machineId }));
        try {
            for (const report of reports) owner.publishMachineCurrentness(report.machineId, null, report);
            const first = owner.getSnapshot();
            expect(first.currentnessForActiveAccountByMachineId.size).toBe(machines.length);
            expect(first.currentnessForActiveAccountByMachineId.get(machines[0]!)).toBe(reports[0]);
            await Promise.resolve();
            expect.soft(derivations).toHaveBeenCalledTimes(1);
            expect.soft(listener).toHaveBeenCalledTimes(1);

            derivations.mockClear();
            listener.mockClear();
            for (const report of reports) owner.publishMachineCurrentness(report.machineId, null, { ...report });
            await Promise.resolve();
            expect(owner.getSnapshot()).toBe(first);
            expect(derivations).not.toHaveBeenCalled();
            expect(listener).not.toHaveBeenCalled();

            const edited = { ...reports[0]!, pluginUiProjection: translationProjection(1, 'Edited') };
            owner.publishMachineCurrentness(edited.machineId, null, edited);
            await Promise.resolve();
            expect(derivations).toHaveBeenCalledTimes(1);
            expect(listener).toHaveBeenCalledTimes(1);
            const next = owner.getSnapshot();
            expect(next.currentnessForActiveAccountByMachineId.get(edited.machineId)).toBe(edited);
            expect(next.currentnessForActiveAccountByMachineId.get(machines[1]!)).toBe(reports[1]);
            expect(next.pluginUiProjection?.translationsByPluginId['acme.publication']?.bundles).toEqual({ en: { title: 'Edited' } });
        } finally { stop(); derivations.mockRestore(); factory.mockRestore(); owner.dispose(); }
    });

    it('publishes no UI union for 148 Machine descriptor arrivals with unchanged plugin facts', () => {
        const factory = vi.spyOn(projectionUnion, 'createPluginUiProjectionUnionPublication');
        const owner = createAppShellPluginUiProjectionPublication();
        const machines = Object.freeze(Array.from({ length: 148 }, (_, index) => `machine-${index}`));
        let pluginFactReads = 0;
        const model = new Proxy(translationProjection(1, 'Unchanged'), {
            get(target, key, receiver) {
                if (key === 'installedPackagesById') pluginFactReads++;
                return Reflect.get(target, key, receiver);
            },
        });
        owner.publishSources({ accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
            activeServerId: null, serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: machines, selectableMachineIds: machines });
        for (const machineId of machines) owner.publishMachineCurrentness(machineId, null, { ...currentness(model), machineId });
        const before = owner.getSnapshot();
        const created = factory.mock.results.at(-1);
        if (created?.type !== 'return') throw new Error('Expected real union owner');
        const publications = vi.spyOn(created.value, 'publish');
        pluginFactReads = 0;
        try {
            for (const machineId of machines) owner.publishMachineCurrentness(machineId, null, {
                ...currentness(model), machineId, connectedAccountProjection: { kind: 'ready', descriptors: [] },
            });
            expect(owner.getSnapshot().projectionUnion).toBe(before.projectionUnion);
            expect.soft(publications).toHaveBeenCalledTimes(0);
            expect.soft(pluginFactReads).toBe(0);
            expect(owner.getSnapshot().pluginUiProjection?.translationsByPluginId['acme.publication'])
                .toBe(before.pluginUiProjection?.translationsByPluginId['acme.publication']);
            // A real declaration edit still reaches the union and changes its row.
            owner.publishMachineCurrentness(machines[0]!, null, {
                ...currentness(translationProjection(1, 'Edited')), machineId: machines[0]!,
            });
            expect(owner.getSnapshot().pluginUiProjection).not.toBe(before.pluginUiProjection);
            expect(publications).toHaveBeenCalledTimes(1);
        } finally { publications.mockRestore(); factory.mockRestore(); owner.dispose(); }
    });

    it('publishes no catalog for reordered equal facts at 66-plugin scale, and one for each real edit', () => {
        // Observe the real owner's publication method, without replacing any domain logic.
        const unionFactory = vi.spyOn(projectionUnion, 'createPluginUiProjectionUnionPublication');
        const owner = createAppShellPluginUiProjectionPublication();
        const store = createPluginAccountAvailabilityReaderStore();
        const scope = { serverId: 'server-1', accountId: 'account-1' };
        const rows = Array.from({ length: 66 }, (_, index) => {
            const pluginId = `acme.cost-${String(index).padStart(2, '0')}`;
            return PluginMachineMaterializationV1Schema.parse({
                serverIdentityId: 'srv_test', machineId: 'machine', materializationId: pluginId,
                pluginId, version: '1.0.0', sourceClass: 'localPath', portableRelease: false,
                uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1,
                declaredManifest: { schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: pluginId,
                    runtime: { apiVersion: 1 }, contributes: { registrySources: [{ id: 'skills', title: 'Skills',
                        format: 'git', kinds: ['skill'], url: `https://example.com/${index}` }] } },
                declaredUiEntries: {},
            });
        });
        const machines = ['machine'];
        const sources = { accountLifetime: null, hostBundledUiEnabled: false, activeServerId: scope.serverId,
            serverProfilesGeneration: 0, activeInventoryLoaded: true, onlineMachineIds: machines, selectableMachineIds: machines };
        type Inputs = NonNullable<ReturnType<ReturnType<typeof store.bind>['readUiProjectionInputs']>>;
        type Plugin = NonNullable<Inputs['installedPlugins']>[number];
        const watchedInputs = new WeakMap<Inputs, Inputs>();
        const watchedPlugins = new WeakMap<Plugin, Plugin>();
        let siblingInstallationReads = 0;
        const publish = (materializations: typeof rows, accountId = scope.accountId) => {
            store.replace({ scope: { ...scope, accountId }, snapshot: { availabilityCursor: 1, intentReads: [], materializations,
                snapshots: [{ serverIdentityId: 'srv_test', machineId: 'machine', materializations }] } });
            const inputs = store.bind({ ...scope, accountId }).readUiProjectionInputs();
            if (!inputs) throw new Error('Expected the composed Availability projection');
            let watched = watchedInputs.get(inputs);
            if (!watched) {
                watched = { ...inputs, installedPlugins: inputs.installedPlugins?.map(plugin => {
                    let existing = watchedPlugins.get(plugin);
                    if (!existing) {
                        // Only the canonical reader's identity is observed. Rows
                        // and models take the real AppShell publication path.
                        existing = new Proxy(plugin, { get(target, key, receiver) {
                            if (key === 'installations' && target.pluginId !== rows[17]!.pluginId) siblingInstallationReads++;
                            return Reflect.get(target, key, receiver);
                        } });
                        watchedPlugins.set(plugin, existing);
                    }
                    return existing;
                }) };
                watchedInputs.set(inputs, watched);
            }
            owner.publishSources({ ...sources, availabilityInputs: watched });
        };
        publish(rows);
        const createdUnion = unionFactory.mock.results.at(-1);
        if (createdUnion?.type !== 'return') throw new Error('Expected real union publication owner');
        const unions = vi.spyOn(createdUnion.value, 'publish');
        const initial = owner.getSnapshot();
        const initialInputs = store.bind(scope).readUiProjectionInputs();
        let publications = 0;
        const stop = owner.subscribe(() => { publications++; });
        try {
            for (let arrival = 1; arrival <= 24; arrival++) publish([...rows.slice(arrival), ...rows.slice(0, arrival)]);
            expect.soft(publications).toBe(0);
            expect.soft(unions).toHaveBeenCalledTimes(0);
            expect.soft(owner.getSnapshot()).toBe(initial);
            const edited = rows.map((row, index) => index === 17 ? { ...row, declaredManifest: {
                ...row.declaredManifest!, displayName: 'Changed declaration',
            } } : row);
            siblingInstallationReads = 0;
            publish(edited);
            expect.soft(siblingInstallationReads, 'unchanged plugin installation groups reopened after one-row change').toBe(0);
            expect(publications).toBe(1);
            expect(unions).toHaveBeenCalledTimes(1);
            const changed = owner.getSnapshot();
            for (const row of rows.filter((_, index) => index !== 17)) {
                expect(changed.pluginUiProjection?.registrySourcesById[`${row.pluginId}/skills`])
                    .toBe(initial.pluginUiProjection?.registrySourcesById[`${row.pluginId}/skills`]);
            }
            const disabled = edited.map((row, index) => index === 17 ? { ...row, enabled: false } : row);
            publish(disabled);
            expect(publications).toBe(2);
            expect(unions).toHaveBeenCalledTimes(2);
            expect(owner.getSnapshot().pluginUiProjection?.installedPackagesById[rows[17]!.pluginId]).toBeUndefined();
            const installed = PluginMachineMaterializationV1Schema.parse({ ...rows[0]!, pluginId: 'acme.cost-000',
                materializationId: 'new-installation', declaredManifest: { ...rows[0]!.declaredManifest!, id: 'acme.cost-000' } });
            publish([installed, ...disabled]);
            expect(publications).toBe(3);
            expect(unions).toHaveBeenCalledTimes(3);
            const nextInputs = store.bind(scope).readUiProjectionInputs();
            for (const plugin of initialInputs?.installedPlugins ?? []) {
                if (plugin.pluginId === rows[17]!.pluginId) continue;
                expect(nextInputs?.installedPlugins?.find(row => row.pluginId === plugin.pluginId)).toBe(plugin);
            }
            publish([installed, ...edited]);
            expect(publications).toBe(4);
            expect(unions).toHaveBeenCalledTimes(4);
            expect(owner.getSnapshot().pluginUiProjection?.installedPackagesById[rows[17]!.pluginId]?.enabled).toBe(true);
        } finally { stop(); unions.mockRestore(); unionFactory.mockRestore(); owner.dispose(); }
    });

    it('publishes selected origins only when the origin report changes, not on unrelated Machine reports', () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const pluginId = 'acme.publication';
        let originFactReads = 0;
        const origin = new Proxy(Object.freeze(PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId: 'srv_test', sourceRef: {
            machineId: 'machine', pluginId, sourceCustody: { kind: 'development', registeredRootId: 'publication-root' },
        } })), {
            get(target, key, receiver) {
                if (key === 'sourceRef') originFactReads++;
                return Reflect.get(target, key, receiver);
            },
        });
        owner.publishSources({ accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
            activeServerId: null, serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: ['machine'], selectableMachineIds: [] });
        const model = translationProjection(1, 'Visible');
        owner.publishMachineCurrentness('machine', null, currentness(model));
        owner.publishExecutionOrigin(pluginId, null, origin, [origin], true);
        const initial = owner.getSnapshot().pluginUiProjection;
        expect(originFactReads).toBeGreaterThan(0);
        originFactReads = 0;
        let committedPublications = 0;
        const loading = Object.freeze({ kind: 'loading' as const });
        const transportFailure = Object.freeze({ kind: 'error' as const, reason: 'transport' as const });
        const stop = owner.subscribe(() => { committedPublications++; }, 'committed');
        try {
            for (let report = 0; report < 20; report++) {
                const connectedAccountProjection = report % 2 === 0 ? loading : transportFailure;
                owner.publishMachineCurrentness('machine', null, {
                    ...currentness(model), connectedAccountProjection,
                });
                expect(owner.getSnapshot().pluginUiProjection).toBe(initial);
                expect(owner.getSnapshot().currentnessForActiveAccountByMachineId.get('machine')?.connectedAccountProjection)
                    .toEqual(connectedAccountProjection);
            }
            // Count reads of the real immutable source fact, not calls to an
            // internal comparator. Unrelated reports cannot change its grouping.
            for (let report = 0; report < 20; report++) owner.publishExecutionOrigin(pluginId, null, origin, [origin], true);
            expect(committedPublications).toBe(0);
            expect(originFactReads).toBe(0);
        } finally { stop(); owner.dispose(); }
    });

    it('keeps settled declarations quiet across cursor and observation-only Availability publications', () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const store = createPluginAccountAvailabilityReaderStore();
        const scope = { serverId: 'server-1', accountId: 'account-1' };
        const manifest = PluginPortableReleaseManifestV1Schema.parse({ schemaVersion: 2, id: 'acme.publication',
            version: '1.0.0', displayName: 'Publication', runtime: { apiVersion: 1 }, contributes: {
                registrySources: [{ id: 'skills', title: 'Skills', format: 'git', kinds: ['skill'], url: 'https://example.com/skills' }],
            } });
        const materialization = PluginMachineMaterializationV1Schema.parse({ serverIdentityId: 'srv_test', machineId: 'machine',
            materializationId: 'installation', pluginId: manifest.id, version: manifest.version, sourceClass: 'localPath',
            portableRelease: false, uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1,
            declaredManifest: manifest, declaredUiEntries: {} });
        const machines = ['machine'];
        const sources = { accountLifetime: null, hostBundledUiEnabled: false, activeServerId: scope.serverId,
            serverProfilesGeneration: 0, activeInventoryLoaded: true, onlineMachineIds: machines, selectableMachineIds: machines };
        const publish = (cursor: number, row = materialization) => {
            store.replace({ scope, snapshot: { availabilityCursor: cursor, intentReads: [], materializations: [row],
                snapshots: [{ serverIdentityId: row.serverIdentityId, machineId: row.machineId, materializations: [row] }] } });
            owner.publishSources({ ...sources, availabilityInputs: store.bind(scope).readUiProjectionInputs() });
        };
        publish(1);
        const initial = owner.getSnapshot();
        let publications = 0;
        const stop = owner.subscribe(() => { publications++; });
        try {
            for (let cursor = 2; cursor <= 21; cursor++) publish(cursor, { ...materialization, observedAt: cursor });
            expect.soft(publications).toBe(0);
            expect.soft(owner.getSnapshot()).toBe(initial);
            publish(22, { ...materialization, declaredManifest: { ...manifest, contributes: {
                ...manifest.contributes, registrySources: [{ ...manifest.contributes.registrySources![0]!, url: 'https://example.com/changed' }],
            } } });
            expect(publications).toBe(1);
            expect(owner.getSnapshot().pluginUiProjection?.registrySourcesById['acme.publication/skills']?.definition)
                .toMatchObject({ url: 'https://example.com/changed' });
            publish(23, { ...materialization, enabled: false, trustState: 'revoked' });
            expect(publications).toBe(2);
            expect(owner.getSnapshot().pluginUiProjection?.installedPackagesById[manifest.id]).toBeUndefined();
            expect(owner.getSnapshot().pluginUiProjection?.registrySourcesById['acme.publication/skills']).toBeUndefined();
        } finally { stop(); owner.dispose(); }
    });

    it('does not republish equivalent Machine currentness wrappers and still withdraws changed authority', async () => {
        const owner = createAppShellPluginUiProjectionPublication();
        owner.publishSources({ accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
            activeServerId: null, serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: ['machine'], selectableMachineIds: ['machine'] });
        const report = currentness(translationProjection(1, 'First'));
        owner.publishMachineCurrentness('machine', null, report);
        const first = owner.getSnapshot();
        await Promise.resolve();
        let publications = 0;
        const stop = owner.subscribe(() => { publications += 1; });
        try {
            for (let index = 0; index < 20; index += 1) {
                owner.publishMachineCurrentness('machine', null, { ...report });
            }
            expect(publications).toBe(0);
            expect(owner.getSnapshot()).toBe(first);
            owner.publishMachineCurrentness('machine', null, {
                ...report, phase: 'retainedOffline', interactionEnabled: false,
            });
            await Promise.resolve();
            expect(publications).toBe(1);
            expect(owner.getSnapshot().projectionUnion.interactionEnabled).toBe(false);
        } finally { stop(); owner.dispose(); }
    });

    it('keeps committed UI quiet across unrelated registry generations and publishes changed declarations and availability', async () => {
        const owner = createAppShellPluginUiProjectionPublication();
        owner.publishSources({ accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
            activeServerId: null, serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: ['machine'], selectableMachineIds: ['machine'] });
        const model = translationProjection(1, 'First');
        owner.publishMachineCurrentness('machine', null, currentness(model));
        const initial = owner.getSnapshot().pluginUiProjection;
        await Promise.resolve();
        const detach = publishCommittedAppShellPluginUiProjection(() => owner.getSnapshot().pluginUiProjection,
            id => owner.getSnapshot().candidateFactsByPluginId.get(id) ?? null, listener => owner.subscribe(listener, 'committed'));
        let publications = 0;
        let rawPublications = 0;
        const stop = subscribeCommittedAppShellPluginUiProjection(() => { publications++; });
        const stopRaw = owner.subscribe(() => { rawPublications++; });
        try {
            for (let generation = 2; generation <= 21; generation++) {
                owner.publishMachineCurrentness('machine', null, currentness({ ...model, generation }));
                await Promise.resolve();
            }
            expect.soft(publications).toBe(0);
            expect(rawPublications).toBe(20);
            expect(owner.getSnapshot().currentnessForActiveAccountByMachineId.get('machine')?.pluginUiProjection?.generation).toBe(21);
            expect.soft(owner.getSnapshot().pluginUiProjection).toBe(initial);
            const changed = translationProjection(21, 'Changed');
            owner.publishMachineCurrentness('machine', null, currentness(changed));
            await Promise.resolve();
            expect(publications).toBe(1);
            expect(readCurrentAppShellPluginUiProjection()?.translationsByPluginId['acme.publication']?.bundles)
                .toEqual({ en: { title: 'Changed' } });
            owner.publishMachineCurrentness('machine', null, { ...currentness(changed),
                phase: 'retainedOffline', interactionEnabled: false });
            await Promise.resolve();
            expect(publications).toBe(2);
            expect(owner.getSnapshot().projectionUnion.interactionEnabled).toBe(false);
            owner.publishMachineCurrentness('machine', null, currentness(changed));
            await Promise.resolve();
            expect(publications).toBe(3);
            owner.publishMachineCurrentness('machine', null, { ...currentness({ ...changed, generation: null }),
                phase: 'establishing', interactionEnabled: false });
            await Promise.resolve();
            expect(publications).toBe(4);
            expect(owner.getSnapshot().projectionUnion.interactionEnabled).toBe(false);
            owner.publishMachineCurrentness('machine', null, currentness(changed));
            await Promise.resolve();
            expect(publications).toBe(5);
            expect(owner.getSnapshot().projectionUnion.interactionEnabled).toBe(true);
            owner.publishMachineCurrentness('machine', null, currentness({ ...EMPTY_PLUGIN_UI_PROJECTION, generation: 21 }));
            await Promise.resolve();
            expect(publications).toBe(6);
            expect(readCurrentAppShellPluginUiProjection()?.translationsByPluginId['acme.publication']).toBeUndefined();
        } finally { stopRaw(); stop(); detach(); owner.dispose(); }
    });

    it('publishes the prepared Skills identity atomically and retains it across runtime generation changes', async () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const pluginId = 'acme.publication';
        const id = `${pluginId}/check`;
        const model = { ...translationProjection(1, 'First'), skillsById: { [id]: { id, pluginId, pluginVersion: '1.0.0',
            definition: { id: 'check', directory: './skills/check' } } } };
        const emptyIdentity = owner.getSnapshot().skillSourceIdentity;
        owner.publishSources({ accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
            activeServerId: null, serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: ['machine'], selectableMachineIds: ['machine'] });
        owner.publishMachineCurrentness('machine', null, currentness(model));
        const first = owner.getSnapshot().skillSourceIdentity;
        const firstProjection = owner.getSnapshot().pluginUiProjection;
        expect(first).not.toBe(emptyIdentity);
        const generations = { ...model, generation: 999 };
        owner.publishMachineCurrentness('machine', null, currentness(generations));
        expect(owner.getSnapshot().skillSourceIdentity).toBe(first);
        expect(owner.getSnapshot().pluginUiProjection).toBe(firstProjection);
        await Promise.resolve();
        const notifications: Array<ReturnType<typeof owner.getSnapshot>> = [];
        const stop = owner.subscribe(() => { notifications.push(owner.getSnapshot()); });
        try {
            owner.publishMachineCurrentness('machine', null, currentness({ ...generations, skillsById: { [id]: {
                ...model.skillsById[id]!, definition: { id: 'check', directory: './skills/changed' },
            } } }));
            await Promise.resolve();
            expect(notifications).toHaveLength(1);
            expect(notifications[0]?.skillSourceIdentity).not.toBe(first);
            expect(notifications[0]?.pluginUiProjection?.skillsById[id]?.definition.directory).toBe('./skills/changed');
        } finally { stop(); owner.dispose(); }
        expect(owner.getSnapshot().skillSourceIdentity).toBe(emptyIdentity);
    });

    it('does not withdraw current declarations until the installed UI census is known', () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const scope = { serverId: 'server-1', accountId: 'account-1' };
        const materialization = PluginMachineMaterializationV1Schema.parse({
            serverIdentityId: 'srv_test', machineId: 'machine', materializationId: 'installation',
            pluginId: 'acme.publication', version: '1.0.0', sourceClass: 'localPath', portableRelease: false,
            uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1_700_000_000_000,
        });
        const manifest = PluginPortableReleaseManifestV1Schema.parse({ schemaVersion: 2, id: materialization.pluginId,
            version: materialization.version, displayName: 'Publication', runtime: { apiVersion: 1 },
            contributes: { registrySources: [{ id: 'skills', title: 'Skills', format: 'git', kinds: ['skill'],
                url: 'https://github.com/acme/skills' }] } });
        const readerFor = (stage: 'unknown' | 'manifest' | 'complete') => {
            const installation = stage === 'unknown' ? materialization
                : { ...materialization, declaredManifest: manifest, ...(stage === 'complete' ? { declaredUiEntries: {} } : {}) };
            return createPluginAccountAvailabilityReader({ scope, snapshot: {
                availabilityCursor: stage === 'unknown' ? 1 : stage === 'manifest' ? 2 : 3,
                intentReads: [], materializations: [installation],
                snapshots: [{ serverIdentityId: installation.serverIdentityId, machineId: installation.machineId,
                    materializations: [installation] }],
            } });
        };
        const sourceBound = readerFor('unknown');
        // FIX-DECL-BRIEF item2: source-bound descriptors have no census preparation producer.
        expect(sourceBound.readInstalledPlugins()).toMatchObject({ plugins: [{ installations: [{ uiDeclarationState: 'unavailable' }] }] });
        const sources = { accountLifetime: null, availabilityInputs: sourceBound.readUiProjectionInputs(), hostBundledUiEnabled: false,
            activeServerId: scope.serverId, serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: ['machine'], selectableMachineIds: ['machine'] };
        try {
            owner.publishSources(sources);
            owner.publishMachineCurrentness('machine', null, { ...currentness(EMPTY_PLUGIN_UI_PROJECTION), serverId: scope.serverId });
            expect(owner.getSnapshot().projectionUnion.hasEstablishingMembers).toBe(false);
            owner.publishMachineCurrentness('machine', null, { ...currentness(translationProjection(1, 'Live title')),
                serverId: scope.serverId });
            expect(owner.getSnapshot().pluginUiProjection?.translationsByPluginId['acme.publication']?.bundles)
                .toEqual({ en: { title: 'Live title' } });

            // Missing source-bound UI descriptors do not withdraw live declarations.
            owner.publishSources({ ...sources, availabilityInputs: readerFor('manifest').readUiProjectionInputs() });
            expect(owner.getSnapshot().pluginUiProjection?.translationsByPluginId['acme.publication']?.bundles)
                .toEqual({ en: { title: 'Live title' } });
            expect(owner.getSnapshot().pluginUiProjection?.registrySourcesById['acme.publication/skills'])
                .toMatchObject({ definition: { id: 'skills' } });

            // A proven empty census really does withdraw the preceding daemon declaration.
            owner.publishSources({ ...sources, availabilityInputs: readerFor('complete').readUiProjectionInputs() });
            expect(owner.getSnapshot().pluginUiProjection?.translationsByPluginId['acme.publication']).toBeUndefined();
            expect(owner.getSnapshot().pluginUiProjection?.registrySourcesById['acme.publication/skills'])
                .toMatchObject({ definition: { id: 'skills' } });
        } finally { owner.dispose(); }
    });

    it.each(['cold declaration', 'hydrated declaration', 'document resource', 'title', 'input schema'] as const)(
        'publishes the installed Data View widget with a %s',
        (scenario) => {
            const owner = createAppShellPluginUiProjectionPublication();
            const scope = { serverId: 'server-1', accountId: 'account-1' };
            const pluginId = ANALYTICS_VIEWS_PLUGIN_ID;
            const surface = { pluginId, localId: ANALYTICS_VIEW_WIDGET_ID };
            const id = `surfacePlacement:${pluginId}:${surface.localId}`;
            const occurrenceId = `${pluginId}:22`;
            const executionOrigin = PluginMachineExecutionOriginV1Schema.parse({
                serverIdentityId: 'srv_test', sourceRef: { machineId: 'machine', pluginId,
                    sourceCustody: { kind: 'development', registeredRootId: 'views-root' } },
            });
            const manifest = PluginPortableReleaseManifestV1Schema.parse(ANALYTICS_VIEWS_MANIFEST);
            const entries = projectPluginPortableUiDeclarationsV1(manifest);
            const entry = entries[id]!;
            const { model: _model, ...renderer } = entry.renderer as Record<string, unknown>;
            const installedEntry = {
                ...entry,
                renderer: scenario === 'hydrated declaration' ? entry.renderer
                    : scenario === 'document resource'
                        ? { ...renderer, documentSource: { kind: 'resource', resourceId: 'another-document' } }
                        : renderer,
                ...(scenario === 'title' ? { display: { ...entry.display as object, title: 'Another title' } } : {}),
                ...(scenario === 'input schema' ? { inputSchema: { type: 'object', additionalProperties: true } } : {}),
            };
            const materialization = PluginMachineMaterializationV1Schema.parse({
                serverIdentityId: executionOrigin.serverIdentityId, machineId: 'machine', materializationId: 'views-installation',
                pluginId, version: manifest.version, sourceClass: 'localPath', portableRelease: false,
                uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1,
                declaredManifest: manifest, declaredUiEntries: { ...entries, [id]: installedEntry },
            });
            const reader = createPluginAccountAvailabilityReader({ scope, hostBundledUi: [], snapshot: {
                availabilityCursor: 1, intentReads: [], materializations: [materialization], snapshots: [],
            } });
            const liveEntries = projectPluginPortableUiDeclarationsV1(manifest, undefined, occurrenceId);
            const liveRenderer = liveEntries[id]!.renderer as Record<string, unknown>;
            const parsed = PluginDeclarativeProjectedModelV1Schema.parse(liveRenderer.model);
            const anotherDestination = { pluginId: 'acme.other-plugin', localId: 'page' };
            const model = { ...parsed, declarativeInventory: {
                ...parsed.declarativeInventory,
                actions: parsed.declarativeInventory.actions.map(action => ({ ...action, enabled: true })),
                // The live Registry includes navigation destinations of other installed plugins.
                destinations: [...parsed.declarativeInventory.destinations, {
                    identity: anotherDestination, qualifiedId: 'acme.other-plugin/page', occurrenceId,
                }],
            } };
            const live = normalizePluginInstalledUiDeclarations(liveEntries, 'web', {
                id: pluginId, displayName: 'Data Views', version: manifest.version, enabled: true, occurrenceId, executionOrigin,
                source: { kind: 'localPath', locator: materialization.materializationId },
            });
            const unbind = publishCommittedAppShellPluginUiProjection(() => owner.getSnapshot().pluginUiProjection);
            try {
                owner.publishSources({ accountLifetime: null, availabilityInputs: reader.readUiProjectionInputs(), hostBundledUiEnabled: false,
                    activeServerId: scope.serverId, serverProfilesGeneration: 0, activeInventoryLoaded: true,
                    onlineMachineIds: ['machine'], selectableMachineIds: ['machine'] });
                owner.publishMachineCurrentness('machine', null, { ...currentness({
                    ...live, generation: 1, surfacePlacementsById: { ...live.surfacePlacementsById, [id]: {
                        ...live.surfacePlacementsById[id]!, occurrenceId, executionOrigin, renderer: { ...liveRenderer, model },
                    } },
                }), serverId: scope.serverId });
                owner.publishExecutionOrigin(pluginId, null, executionOrigin, [executionOrigin]);
                const published = readCurrentAppShellPluginUiProjection();
                if (!published) throw new Error('Expected the committed App Shell projection');
                const match = resolveWidgetPlacementBySurface(published, surface);
                expect(match.kind).toBe('unique');
                if (match.kind !== 'unique') throw new Error('Expected the Data View widget placement');
                if (scenario === 'cold declaration' || scenario === 'hydrated declaration') {
                    expect(match.placement).toMatchObject({ occurrenceId, executionOrigin, renderer: { model } });
                } else {
                    expect(match.placement.occurrenceId).toBeUndefined();
                    expect(match.placement.executionOrigin).toBeUndefined();
                    if (scenario === 'document resource') expect(match.placement.renderer).toEqual(installedEntry.renderer);
                    if (scenario === 'title') expect(match.placement.display).toMatchObject({ title: 'Another title' });
                    if (scenario === 'input schema') expect(match.placement.inputSchema).toEqual({ type: 'object', additionalProperties: true });
                }
            } finally { unbind(); owner.dispose(); }
        },
    );

    it('retains the installed package with its development Widget when the Account inventory arrives', () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const scope = { serverId: 'server-1', accountId: 'account-1' };
        const pluginId = 'acme.outside-widget';
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Outside Widgets', runtime: { apiVersion: 1 },
            contributes: { ui: {
                views: [{ id: 'forecast', title: 'Forecast', renderer: 'forecast', container: 'widget', target: { kind: 'app' },
                    sizeDeclaration: { sizes: ['wide'], defaultSize: 'wide' } }],
                renderers: [{ id: 'forecast', kind: 'declarative', root: { kind: 'text', text: 'Forecast' } }],
            } },
        });
        const materialization = PluginMachineMaterializationV1Schema.parse({ serverIdentityId: 'srv_test', machineId: 'machine',
            materializationId: 'machine:development:forecast', pluginId, version: manifest.version, sourceClass: 'localPath',
            portableRelease: false, uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1 });
        const installations = [materialization];
        const reader = createPluginAccountAvailabilityReader({ scope, snapshot: { availabilityCursor: 1,
            intentReads: [], materializations: installations, snapshots: [{ serverIdentityId: materialization.serverIdentityId,
                machineId: materialization.machineId, materializations: installations }] } });
        const projection = normalizePluginInstalledUiDeclarations(projectPluginPortableUiDeclarationsV1(manifest), 'web', {
            id: pluginId, displayName: 'Outside Widgets', version: manifest.version, enabled: true,
            source: { kind: 'localPath', locator: materialization.materializationId },
        });
        const sources = { accountLifetime: null, hostBundledUiEnabled: true,
            activeServerId: scope.serverId, serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: ['machine'], selectableMachineIds: ['machine'] };
        try {
            owner.publishSources({ ...sources, availabilityInputs: null });
            owner.publishMachineCurrentness('machine', null, { ...currentness({ ...projection, generation: 1 }),
                serverId: scope.serverId, interactionEnabled: false });
            expect(owner.getSnapshot().pluginUiProjection?.installedPackagesById[pluginId]).toBeDefined();

            owner.publishSources({ ...sources, availabilityInputs: reader.readUiProjectionInputs() });
            const published = owner.getSnapshot().pluginUiProjection;
            expect(published?.surfacePlacementsById[`surfacePlacement:${pluginId}:forecast`]?.pluginId).toBe(pluginId);
            expect(published?.installedPackagesById[pluginId]).toMatchObject({ displayName: 'Outside Widgets', version: '1.0.0' });
        } finally { owner.dispose(); }
    });

    it('ignores non-declaring selectable-origin changes without hiding real unpinned conflict transitions', () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const pluginId = 'acme.publication';
        const machines = ['conflict-a', 'conflict-b', 'conflict-c'];
        const origins = machines.map(machineId => PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId: 'srv_test',
            sourceRef: { machineId, pluginId, sourceCustody: { kind: 'development', registeredRootId: `${machineId}-root` } } }));
        const unrepresented = PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId: 'srv_test', sourceRef: {
            machineId: machines[0]!, pluginId, sourceCustody: { kind: 'development', registeredRootId: 'not-the-declaring-root' },
        } });
        let declarationWalks = 0;
        const models = machines.map((machineId, index) => {
            const base = translationProjection(1, `Conflicting content from ${machineId}`);
            return Object.freeze({ ...base,
                installedPackagesById: Object.freeze({ [pluginId]: Object.freeze({ ...base.installedPackagesById[pluginId]!,
                    occurrenceId: machineId, executionOrigin: origins[index]!,
                    source: { kind: 'localPath' as const, locator: machineId } }) }),
                translationsByPluginId: Object.freeze({ [pluginId]: new Proxy(Object.freeze({ ...base.translationsByPluginId[pluginId]!,
                    occurrenceId: machineId, executionOrigin: origins[index]!,
                }), { ownKeys(target) { declarationWalks++; return Reflect.ownKeys(target); } }) }),
            });
        });
        const declaration = () => owner.getSnapshot().pluginUiProjection?.translationsByPluginId[pluginId];
        try {
            owner.publishSources({ accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
                activeServerId: 'server-1', serverProfilesGeneration: 0, activeInventoryLoaded: true,
                onlineMachineIds: machines, selectableMachineIds: machines });
            models.forEach((model, index) => owner.publishMachineCurrentness(machines[index]!, null,
                { ...currentness(model), machineId: machines[index]!, serverId: 'server-1' }));
            owner.publishExecutionOrigin(pluginId, null, null, [origins[0]!, unrepresented, origins[1]!]);
            expect(declaration()).toMatchObject({ hostCompatibility: 'conflict' });
            expect(declarationWalks).toBeGreaterThan(0);
            const initial = owner.getSnapshot();
            const unchangedNotifications = vi.fn();
            const stopUnchanged = owner.subscribe(unchangedNotifications);
            declarationWalks = 0;
            for (const selectable of [[unrepresented, origins[0]!, origins[1]!], [origins[0]!, origins[1]!],
                [origins[0]!, unrepresented, origins[1]!]]) {
                owner.publishExecutionOrigin(pluginId, null, null, selectable);
                expect(owner.getSnapshot().projectionUnion).toBe(initial.projectionUnion);
                expect(owner.getSnapshot().candidateFactsByPluginId).toBe(initial.candidateFactsByPluginId);
            }
            stopUnchanged();
            expect.soft(unchangedNotifications).not.toHaveBeenCalled();
            expect.soft(declarationWalks).toBe(0);
            declarationWalks = 0;
            owner.publishExecutionOrigin(pluginId, null, null, [origins[0]!, unrepresented]);
            expect(declaration()).toMatchObject({ hostCompatibility: 'compatible' });
            expect(declarationWalks).toBeGreaterThan(0);
            owner.publishExecutionOrigin(pluginId, null, null, [origins[0]!, origins[2]!]);
            expect(declaration()).toMatchObject({ hostCompatibility: 'conflict' });
            owner.publishMachineCurrentness(machines[2]!, null, { ...currentness(models[2]!), machineId: machines[2]!, serverId: 'server-1',
                phase: 'establishing', interactionEnabled: false });
            expect(declaration()).toMatchObject({ hostCompatibility: 'compatible' });
        } finally { owner.dispose(); }
    });

    it('isolates currentness reports to changed plugin slices across a many-Machine catalog', () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const machines = Array.from({ length: 12 }, (_, index) => `report-machine-${index}`);
        const ids = machines.map((_, index) => `acme.report-${index}`);
        const models = machines.map((machineId, index) => {
            const pluginId = ids[index]!;
            const sourceCustody = { kind: 'development' as const, registeredRootId: `${machineId}-root` };
            const executionOrigin = PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId: 'srv_test',
                sourceRef: { machineId, pluginId, sourceCustody } });
            return Object.freeze({ ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1,
                installedPackagesById: Object.freeze({ [pluginId]: Object.freeze({ id: pluginId, displayName: pluginId,
                    version: '1.0.0', enabled: true, source: { kind: 'localPath' as const, locator: `${machineId}-root` },
                    occurrenceId: `${machineId}-occurrence`, executionOrigin, sourceCustody }) }),
                translationsByPluginId: Object.freeze(index === 11 ? {} : { [pluginId]: Object.freeze({
                    id: `translations:${pluginId}`, pluginId, contributionKind: 'translations' as const,
                    locales: ['en'], bundles: { en: { title: pluginId } },
                    occurrenceId: `${machineId}-occurrence`, executionOrigin,
                }) }),
            }) satisfies PluginUiProjectionModel;
        });
        const sources = { accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
            activeServerId: 'server-1', serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: machines, selectableMachineIds: machines };
        owner.publishSources(sources);
        models.forEach((model, index) => owner.publishMachineCurrentness(machines[index]!, null,
            { ...currentness(model), machineId: machines[index]!, serverId: 'server-1' }));
        const initial = owner.getSnapshot();
        const siblingMaps = new Set(models.slice(1, 11).flatMap(model => [model.translationsByPluginId, model.installedPackagesById]));
        const entries = vi.spyOn(Object, 'entries');
        const values = vi.spyOn(Object, 'values');
        const keys = vi.spyOn(Object, 'keys');
        const siblingWalks = () => entries.mock.calls.filter(([value]) => siblingMaps.has(value)).length
            + values.mock.calls.filter(([value]) => siblingMaps.has(value)).length
            + keys.mock.calls.filter(([value]) => siblingMaps.has(value)).length;
        try {
            // A global registry counter cannot change an admitted UI
            // declaration or the exact native source occurrence.
            for (let generation = 2; generation <= 4; generation++) {
                owner.publishMachineCurrentness(machines[11]!, null,
                    { ...currentness({ ...models[11]!, generation }), machineId: machines[11]!, serverId: 'server-1' });
                owner.publishSources({ ...sources });
                expect.soft(owner.getSnapshot().projectionUnion).toBe(initial.projectionUnion);
                expect(owner.getSnapshot().candidateFactsByPluginId.get(ids[11]!)).toBe(initial.candidateFactsByPluginId.get(ids[11]!));
            }
            expect.soft(siblingWalks()).toBe(0);
            owner.publishMachineCurrentness(machines[0]!, null, { ...currentness(models[0]!), machineId: machines[0]!, serverId: 'server-1',
                phase: 'establishing', interactionEnabled: false });
            const pending = owner.getSnapshot();
            expect(readPluginUiContributionSupplies(pending.pluginUiProjection?.translationsByPluginId[ids[0]!])).toMatchObject([
                { phase: 'establishing', interactionEnabled: false },
            ]);
            for (const id of ids.slice(1, 11)) {
                expect(pending.pluginUiProjection?.translationsByPluginId[id]).toBe(initial.pluginUiProjection?.translationsByPluginId[id]);
                expect(pending.candidateFactsByPluginId.get(id)).toBe(initial.candidateFactsByPluginId.get(id));
            }
            expect(siblingWalks()).toBe(0);
            const firstId = ids[0]!;
            const edited = { ...models[0]!, translationsByPluginId: {
                [firstId]: { ...models[0]!.translationsByPluginId[firstId]!, bundles: { en: { title: 'Edited same-generation source' } } },
            } };
            owner.publishMachineCurrentness(machines[0]!, null, { ...currentness(edited), machineId: machines[0]!, serverId: 'server-1' });
            const updated = owner.getSnapshot();
            expect(updated.pluginUiProjection?.translationsByPluginId[firstId]?.bundles).toEqual({ en: { title: 'Edited same-generation source' } });
            for (const id of ids.slice(1, 11)) expect(updated.pluginUiProjection?.translationsByPluginId[id])
                .toBe(initial.pluginUiProjection?.translationsByPluginId[id]);
            expect(siblingWalks()).toBe(0);
        } finally { entries.mockRestore(); values.mockRestore(); keys.mockRestore(); owner.dispose(); }
    });

    it('derives one commit of origin reports once, reads current synchronously, and publishes nothing for an unchanged report', async () => {
        const factory = vi.spyOn(projectionUnion, 'createPluginUiProjectionUnionPublication');
        const owner = createAppShellPluginUiProjectionPublication();
        // Workload: 20 plugins on one Machine; each reporter's first election lands in the same commit.
        const machineId = 'origin-wave-machine';
        const pluginIds = Array.from({ length: 20 }, (_, index) => `acme.wave-${index}`);
        const origins = new Map(pluginIds.map(pluginId => [pluginId, PluginMachineExecutionOriginV1Schema.parse({
            serverIdentityId: 'srv_test', sourceRef: { machineId, pluginId,
                sourceCustody: { kind: 'development', registeredRootId: `${pluginId}-root` } } })]));
        const model = Object.freeze({ ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1,
            installedPackagesById: Object.freeze(Object.fromEntries(pluginIds.map(pluginId => [pluginId, Object.freeze({
                id: pluginId, displayName: pluginId, version: '1.0.0', enabled: true, occurrenceId: `${pluginId}-occurrence`,
                executionOrigin: origins.get(pluginId)!, source: { kind: 'localPath' as const, locator: `${pluginId}-root` } })]))),
            translationsByPluginId: Object.freeze(Object.fromEntries(pluginIds.map(pluginId => [pluginId, Object.freeze({
                id: `translations:${pluginId}`, pluginId, contributionKind: 'translations' as const, locales: ['en'],
                bundles: { en: { title: pluginId } }, occurrenceId: `${pluginId}-occurrence`,
                executionOrigin: origins.get(pluginId)! })]))) }) satisfies PluginUiProjectionModel;
        try {
            owner.publishSources({ accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
                activeServerId: null, serverProfilesGeneration: 0, activeInventoryLoaded: true,
                onlineMachineIds: [machineId], selectableMachineIds: [machineId] });
            owner.publishMachineCurrentness(machineId, null, { ...currentness(model), machineId });
            const publication = factory.mock.results.at(-1);
            if (publication?.type !== 'return') throw new Error('Missing union publication');
            const derivations = vi.spyOn(publication.value, 'publish');
            let notifications = 0;
            const stop = owner.subscribe(() => { notifications++; });
            try {
                for (const pluginId of pluginIds) {
                    const origin = origins.get(pluginId)!;
                    owner.publishExecutionOrigin(pluginId, null, origin, [origin]);
                }
                // A synchronous reader still sees every report of the commit.
                expect(pluginIds.every(pluginId => readPluginUiContributionSupplies(
                    owner.getSnapshot().pluginUiProjection?.translationsByPluginId[pluginId]).length === 1)).toBe(true);
                await Promise.resolve();
                expect({ derivations: derivations.mock.calls.length, notifications }).toEqual({ derivations: 1, notifications: 1 });

                derivations.mockClear();
                notifications = 0;
                for (const pluginId of pluginIds) {
                    const origin = origins.get(pluginId)!;
                    owner.publishExecutionOrigin(pluginId, null, origin, [origin]);
                }
                owner.getSnapshot();
                await Promise.resolve();
                expect({ derivations: derivations.mock.calls.length, notifications }).toEqual({ derivations: 0, notifications: 0 });
            } finally { stop(); derivations.mockRestore(); }
        } finally { factory.mockRestore(); owner.dispose(); }
    });

    it('keeps eleven UI provisioners stable while controller selection checks stream in', async () => {
        const factory = vi.spyOn(projectionUnion, 'createPluginUiProjectionUnionPublication');
        const owner = createAppShellPluginUiProjectionPublication();
        const pluginIds = Array.from({ length: 11 }, (_, index) => `acme.provisioner-${index}`);
        const machines = ['controller-a', 'controller-b', 'controller-c'];
        let reportingPluginId = '';
        let unrelatedOriginReads = 0;
        let preparingMembers = false;
        const origins = new Map(machines.map(machineId => [machineId, new Map(pluginIds.map(pluginId => [pluginId,
            new Proxy(PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId: 'srv_test', sourceRef: {
                machineId, pluginId, sourceCustody: { kind: 'development', registeredRootId: `${machineId}-${pluginId}` },
            } }), { get(target, key, receiver) {
                if (key === 'sourceRef' && preparingMembers && pluginId !== reportingPluginId) unrelatedOriginReads++;
                return Reflect.get(target, key, receiver);
            } }),
        ]))]));
        const models = machines.map(machineId => {
            const installedPackagesById = Object.fromEntries(pluginIds.map(pluginId => [pluginId, {
                id: pluginId, displayName: pluginId, version: '1.0.0', enabled: true,
                occurrenceId: `${machineId}-${pluginId}`, executionOrigin: origins.get(machineId)!.get(pluginId)!,
                source: { kind: 'localPath', locator: `${machineId}-${pluginId}` },
            }]));
            const translationsByPluginId = Object.fromEntries(pluginIds.map(pluginId => [pluginId, {
                id: `translations:${pluginId}`, pluginId, contributionKind: 'translations' as const,
                locales: ['en'], bundles: { en: { title: pluginId } }, occurrenceId: `${machineId}-${pluginId}`,
                executionOrigin: origins.get(machineId)!.get(pluginId)!,
            }]));
            return Object.freeze({ ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1,
                installedPackagesById: Object.freeze(installedPackagesById),
                translationsByPluginId: Object.freeze(translationsByPluginId) }) satisfies PluginUiProjectionModel;
        });
        const values = vi.spyOn(Object, 'values');
        const entries = vi.spyOn(Object, 'entries');
        const keys = vi.spyOn(Object, 'keys');
        const sourceMaps = new Set<object>(models.flatMap(model => [model.installedPackagesById, model.translationsByPluginId]));
        const sourceWalks = () => values.mock.calls.filter(([value]) => sourceMaps.has(value)).length
            + entries.mock.calls.filter(([value]) => sourceMaps.has(value)).length
            + keys.mock.calls.filter(([value]) => sourceMaps.has(value)).length;
        try {
            owner.publishSources({ accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
                activeServerId: null, serverProfilesGeneration: 0, activeInventoryLoaded: true,
                onlineMachineIds: machines, selectableMachineIds: machines });
            models.forEach((model, index) => owner.publishMachineCurrentness(machines[index]!, null,
                { ...currentness(model), machineId: machines[index]! }));
            for (const pluginId of pluginIds) {
                const origin = origins.get(machines[0]!)!.get(pluginId)!;
                owner.publishExecutionOrigin(pluginId, null, origin, [origin]);
            }
            const initial = owner.getSnapshot();
            const publication = factory.mock.results.at(-1);
            if (publication?.type !== 'return') throw new Error('Missing union publication');
            const realPublish = publication.value.publish;
            const publish = vi.spyOn(publication.value, 'publish').mockImplementation((...args) => {
                preparingMembers = false;
                return realPublish(...args);
            });
            // Controller B/C reports change their own admissions. Controller A
            // must retain its producer-owned list and member throughout them.
            owner.publishExecutionOrigin(pluginIds[0]!, null, origins.get(machines[0]!)!.get(pluginIds[0]!)!,
                [origins.get(machines[0]!)!.get(pluginIds[0]!)!, origins.get(machines[1]!)!.get(pluginIds[0]!)!]);
            // Reports derive together; a synchronous reader derives them now.
            owner.getSnapshot();
            const incumbent = publish.mock.calls.at(-1)![0][0]!;
            let renders = 0;
            const mounted = await renderHook(() => {
                renders++;
                return React.useSyncExternalStore(listener => owner.subscribe(listener, 'committed'),
                    () => owner.getSnapshot().pluginUiProjection?.translationsByPluginId[pluginIds[0]!]);
            });
            const initialRenders = renders;
            const establishedWalks = sourceWalks();
            expect(establishedWalks).toBeGreaterThan(0);
            let candidatePublications = 0;
            let declarationPublications = 0;
            const unsubscribe = owner.subscribe(() => {
                if (owner.getSnapshot().candidateFactsByPluginId !== initial.candidateFactsByPluginId) candidatePublications++;
                if (owner.getSnapshot().pluginUiProjection !== initial.pluginUiProjection) declarationPublications++;
            });
            try {
                for (let controllerCount = 2; controllerCount <= machines.length; controllerCount++) {
                    for (const pluginId of pluginIds) {
                        reportingPluginId = pluginId;
                        preparingMembers = true;
                        owner.publishExecutionOrigin(pluginId, null, origins.get(machines[0]!)!.get(pluginId)!,
                            machines.slice(0, controllerCount).map(machineId => origins.get(machineId)!.get(pluginId)!));
                        owner.getSnapshot();
                        expect(publish.mock.calls.at(-1)![0][0]).toBe(incumbent);
                    }
                }
                expect(owner.getSnapshot().projectionUnion).toBe(initial.projectionUnion);
                expect(sourceWalks() - establishedWalks).toBe(0);
                expect(candidatePublications).toBe(0);
                expect(declarationPublications).toBe(0);
                expect(unrelatedOriginReads).toBe(0);
                expect(renders - initialRenders).toBe(0);
                preparingMembers = false;
                reportingPluginId = '';
                publish.mockClear();
                const changedId = pluginIds[0]!;
                const changed = { ...models[0]!, translationsByPluginId: Object.freeze({ ...models[0]!.translationsByPluginId,
                    [changedId]: { ...models[0]!.translationsByPluginId[changedId]!, bundles: { en: { title: 'Changed provisioner' } } },
                }) };
                await act(async () => { owner.publishMachineCurrentness(machines[0]!, null,
                    { ...currentness(changed), machineId: machines[0]! }); });
                expect(publish).toHaveBeenCalledTimes(1);
                expect(owner.getSnapshot().pluginUiProjection?.translationsByPluginId[changedId]?.bundles)
                    .toEqual({ en: { title: 'Changed provisioner' } });
                expect(candidatePublications).toBe(0);
                expect(declarationPublications).toBe(1);
                expect(renders - initialRenders).toBe(1);
                expect(mounted.getCurrent()?.bundles).toEqual({ en: { title: 'Changed provisioner' } });
            } finally { unsubscribe(); publish.mockRestore(); await mounted.unmount(); }
        } finally { factory.mockRestore(); values.mockRestore(); entries.mockRestore(); keys.mockRestore(); owner.dispose(); }
    });

    it('keeps the mounted origin answer when a surface hands its demand back to a launcher', async () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const pluginId = 'acme.publication';
        const origin = PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId: 'srv_test',
            sourceRef: { machineId: 'machine', pluginId,
                sourceCustody: { kind: 'development', registeredRootId: 'origin-report-root' } } });
        try {
            owner.publishSources({ accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
                activeServerId: null, serverProfilesGeneration: 0, activeInventoryLoaded: true,
                onlineMachineIds: ['machine'], selectableMachineIds: ['machine'] });
            owner.publishMachineCurrentness('machine', null, currentness(translationProjection(1, 'Visible')));
            const close = owner.acquireExecutionOriginDemand(pluginId);
            expect(owner.getSnapshot().candidateFactsByPluginId.has(pluginId)).toBe(true);
            owner.publishExecutionOrigin(pluginId, null, origin, [origin]);
            expect(owner.getSnapshot().executionOriginReportsByPluginId.get(pluginId)?.origin).toBe(origin);

            // React can keep the same producer mounted while the surface and launcher trade demand.
            close();
            const reopen = owner.acquireExecutionOriginDemand(pluginId);
            await Promise.resolve();
            const current = owner.getSnapshot();
            expect(current.candidateFactsByPluginId.has(pluginId)).toBe(true);
            expect(current.executionOriginReportsByPluginId.get(pluginId)?.origin).toBe(origin);
            reopen();
            owner.withdrawExecutionOriginReport(pluginId, null, 'different-home');
            expect(owner.getSnapshot().executionOriginReportsByPluginId.get(pluginId)?.origin).toBe(origin);
            owner.withdrawExecutionOriginReport(pluginId, null, null);
            expect(owner.getSnapshot().executionOriginReportsByPluginId.has(pluginId)).toBe(false);
        } finally { owner.dispose(); }
    });

    it('does not rederive the UI union or feed back candidate reports for native-only origin reports', () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const nativeId = 'acme.native-provisioner';
        owner.acquireExecutionOriginDemand(nativeId);
        const origin = PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId: 'srv_test',
            sourceRef: { machineId: 'machine', pluginId: nativeId,
                sourceCustody: { kind: 'development', registeredRootId: 'native-root' } } });
        if (!('sourceRef' in origin)) throw new Error('Fixture must retain exact native source custody');
        const base = translationProjection(1, 'Visible');
        const model = Object.freeze({ ...base, installedPackagesById: Object.freeze({ ...base.installedPackagesById,
            [nativeId]: Object.freeze({ id: nativeId, displayName: 'Native provisioner', enabled: true,
                version: '1.0.0', occurrenceId: 'native-occurrence', executionOrigin: origin,
                sourceCustody: origin.sourceRef.sourceCustody, source: { kind: 'localPath' as const, locator: 'native-root' } }) }) });
        owner.publishSources({ accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
            activeServerId: 'server-1', serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: ['machine'], selectableMachineIds: ['machine'] });
        owner.publishMachineCurrentness('machine', null, { ...currentness(model), serverId: 'server-1' });
        const initial = owner.getSnapshot();
        const facts = initial.candidateFactsByPluginId;
        expect(facts.get(nativeId)?.sourceCandidates).toHaveLength(1);
        let feedbackReports = 0;
        const unsubscribe = owner.subscribe(() => {
            if (owner.getSnapshot().candidateFactsByPluginId !== facts) {
                feedbackReports += 1;
                // The real reporter republishes its descriptive election after
                // a candidate change. Detect a cycle without mocking selection.
                if (feedbackReports < 3) owner.publishExecutionOrigin(nativeId, null, origin, [origin]);
            }
        });
        const values = vi.spyOn(Object, 'values');
        try {
            for (let index = 0; index < 10; index += 1) {
                owner.publishExecutionOrigin(nativeId, null, index % 2 ? null : origin, [origin]);
            }
            const declarationWalks = values.mock.calls.filter(([value]) => value === model.translationsByPluginId).length;
            expect(declarationWalks).toBe(0);
            expect(owner.getSnapshot().projectionUnion).toBe(initial.projectionUnion);
            expect(owner.getSnapshot().candidateFactsByPluginId).toBe(facts);
            expect(feedbackReports).toBe(0);
        } finally { values.mockRestore(); unsubscribe(); owner.dispose(); }
    });

    it('notifies committed candidate readers for native-only changes without replacing the aggregate declaration', async () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const sources = { accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
            activeServerId: 'server-1', serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: Object.freeze(['machine']), selectableMachineIds: Object.freeze(['machine']) };
        const pluginId = 'acme.native-only';
        owner.acquireExecutionOriginDemand(pluginId);
        let sourceReads = 0;
        const publishNative = (occurrence: number) => {
            const sourceCustody = Object.freeze({ kind: 'development' as const, registeredRootId: 'native-only-root' });
            const model: PluginUiProjectionModel = Object.freeze({ ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1,
                installedPackagesById: Object.freeze({ [pluginId]: Object.freeze({ id: pluginId, displayName: 'Native only',
                    version: '1.0.0', enabled: true, source: { kind: 'localPath' as const, locator: 'native-only-root' }, occurrenceId: `${pluginId}:occurrence-${occurrence}`,
                    executionOrigin: { serverIdentityId: 'srv_test', sourceRef: { machineId: 'machine', pluginId, sourceCustody } },
                    sourceCustody }) }) });
            const report = { ...currentness(new Proxy(model, {
                get(target, key, receiver) { sourceReads += 1; return Reflect.get(target, key, receiver); },
            })), serverId: 'server-1' };
            owner.publishMachineCurrentness('machine', null, report);
            return report;
        };
        owner.publishSources(sources);
        const firstReport = publishNative(7);
        const first = owner.getSnapshot();
        expect(first.pluginUiProjection).toBeNull();
        expect(first.candidateFactsByPluginId.get(pluginId)?.sourceCandidates[0]?.source.occurrenceId).toBe(`${pluginId}:occurrence-7`);
        await Promise.resolve();
        const read = () => owner.getSnapshot().pluginUiProjection;
        let sourceSubscriptions = 0;
        const bind = () => publishCommittedAppShellPluginUiProjection(read,
            id => owner.getSnapshot().candidateFactsByPluginId.get(id) ?? null,
            listener => {
                sourceSubscriptions += 1;
                const stop = owner.subscribe(listener, 'committed');
                return () => { sourceSubscriptions -= 1; stop(); };
            });
        const firstCleanup = bind();
        let notifications = 0;
        let observed = readCurrentAppShellPluginUiExecutionOriginCandidates(pluginId);
        const unsubscribe = subscribeCommittedAppShellPluginUiProjection(() => {
            notifications += 1;
            observed = readCurrentAppShellPluginUiExecutionOriginCandidates(pluginId);
        });
        let currentCleanup = firstCleanup;
        try {
            sourceReads = 0;
            for (let index = 0; index < 100; index += 1) {
                owner.publishSources({ ...sources });
                owner.publishMachineCurrentness('machine', null, firstReport);
                expect(readCurrentAppShellPluginUiExecutionOriginCandidates(pluginId)).toBe(observed);
            }
            expect(sourceReads).toBe(0);
            expect(notifications).toBe(0);
            publishNative(8);
            await Promise.resolve();
            expect(owner.getSnapshot().pluginUiProjection).toBe(first.pluginUiProjection);
            expect(owner.getSnapshot().projectionUnion.phase).toBe(first.projectionUnion.phase);
            expect(notifications).toBe(1);
            expect(observed.sourceCandidates[0]?.source.occurrenceId).toBe(`${pluginId}:occurrence-8`);
            expect(sourceReads).toBeGreaterThan(0);

            // Rebinding the same read function must detach its predecessor,
            // and an old cleanup must not clear or detach the new binding.
            currentCleanup = bind();
            expect(sourceSubscriptions).toBe(1);
            firstCleanup();
            expect(sourceSubscriptions).toBe(1);
            notifications = 0;
            publishNative(9);
            await Promise.resolve();
            expect(notifications).toBe(1);
            expect(observed.sourceCandidates[0]?.source.occurrenceId).toBe(`${pluginId}:occurrence-9`);
            currentCleanup();
            expect(sourceSubscriptions).toBe(0);
            expect(readCurrentAppShellPluginUiProjection()).toBeNull();
            expect(readCurrentAppShellPluginUiExecutionOriginCandidates(pluginId).sourceCandidates).toEqual([]);
            notifications = 0;
            publishNative(10);
            expect(notifications).toBe(0);
        } finally {
            unsubscribe();
            currentCleanup();
            owner.dispose();
        }
    });

    it('makes repeated reads inert and publishes a changed source without rebuilding on equivalent commits', async () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const sources = { accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
            activeServerId: null, serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: Object.freeze(['machine']), selectableMachineIds: Object.freeze(['machine']) };
        owner.publishSources(sources);
        let sourceReads = 0;
        const observed = (projection: PluginUiProjectionModel) => new Proxy(projection, {
            get(target, key, receiver) { sourceReads += 1; return Reflect.get(target, key, receiver); },
        });
        const first = currentness(observed(translationProjection(1, 'First')));
        owner.publishMachineCurrentness('machine', null, first);
        const ready = owner.getSnapshot();
        expect(ready.pluginUiProjection?.translationsByPluginId['acme.publication']?.bundles).toEqual({ en: { title: 'First' } });
        await Promise.resolve();
        let notifications = 0;
        const unsubscribe = owner.subscribe(() => { notifications += 1; });
        sourceReads = 0;
        for (let index = 0; index < 100; index += 1) {
            owner.publishSources({ ...sources });
            owner.publishMachineCurrentness('machine', null, first);
            expect(owner.getSnapshot()).toBe(ready);
        }
        expect(notifications).toBe(0);
        expect(sourceReads).toBe(0);
        owner.publishMachineCurrentness('machine', null, currentness(observed(translationProjection(2, 'Second'))));
        await Promise.resolve();
        expect(sourceReads).toBeGreaterThan(0);
        expect(owner.getSnapshot()).not.toBe(ready);
        expect(owner.getSnapshot().pluginUiProjection?.translationsByPluginId['acme.publication']?.bundles).toEqual({ en: { title: 'Second' } });
        expect(notifications).toBe(1);
        unsubscribe();
        owner.dispose();
    });

    it('drops a departing Machine report so its return cannot re-admit the old current snapshot', () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const sources = { accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
            activeServerId: null, serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: Object.freeze(['machine']), selectableMachineIds: Object.freeze(['machine']) };
        owner.publishSources(sources);
        owner.publishMachineCurrentness('machine', null, currentness(translationProjection(1, 'First')));
        expect(owner.getSnapshot().projectionUnion.interactionEnabled).toBe(true);
        owner.publishSources({ ...sources, onlineMachineIds: [] });
        expect(owner.getSnapshot().projectionTargets).toHaveLength(0);
        owner.publishSources({ ...sources });
        expect(owner.getSnapshot().projectionTargets).toHaveLength(1);
        expect(owner.getSnapshot().projectionUnion.interactionEnabled).toBe(false);
        expect(owner.getSnapshot().projectionUnion.hasEstablishingMembers).toBe(true);
        owner.dispose();
    });

    it('does not re-admit an old unscoped Home report under the same Machine id', () => {
        const owner = createAppShellPluginUiProjectionPublication();
        const sources = { accountLifetime: null, availabilityInputs: null, hostBundledUiEnabled: false,
            activeServerId: 'home-a', serverProfilesGeneration: 0, activeInventoryLoaded: true,
            onlineMachineIds: Object.freeze(['machine']), selectableMachineIds: Object.freeze(['machine']) };
        const first = { ...currentness(translationProjection(1, 'Home A')), serverId: 'home-a' };
        owner.publishSources(sources);
        owner.publishMachineCurrentness('machine', null, first);
        expect(owner.getSnapshot().projectionUnion.interactionEnabled).toBe(true);
        owner.publishSources({ ...sources, activeServerId: 'home-b' });
        owner.publishMachineCurrentness('machine', null, first);
        expect(owner.getSnapshot().projectionUnion.interactionEnabled).toBe(false);
        expect(owner.getSnapshot().projectionUnion.hasEstablishingMembers).toBe(true);
        owner.dispose();
    });
});
