import { expect, it, onTestFinished } from 'vitest';
import type { PluginMachineMaterializationV1 } from '@happier-dev/protocol/plugins/availability';
import type { InstalledPluginRow, InstalledProviderRow, InstalledSkillRow } from '../catalog/storeKinds';
import { createProviderConnectionViewFixture } from '@/dev/testkit/harness/providerSettingsHarness';
import { createSkillsSurfaceItem } from '@/dev/testkit/harness/skillsSurfaceHarness';
import { inventoryMachineKey, inventoryWhereWords, partitionIncludedRows, presentInventoryRow, type ManagedInventoryRowPresentation } from './inventoryRows';
import { readStoreMachineRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { t } from '@/text';
import { AutomationDefinitionListItemSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { HEALTH_CHECK_EVENT_REFS_V1, HOME_MONITOR_EVENT_REFS_V1, HealthCheckResultV1Schema } from '@happier-dev/protocol/deployments/healthCheckV1';
import { createAutomationDefinitionSummary } from '@/sync/domains/automations/automationDefinitionProjection';
import { readServiceCheckDefinitions, serviceCheckListFacts, serviceCheckStatusWord } from '@/components/projects/deployments/serviceCheckPresentation';
import { buildServiceCheckHref, readServiceCheckRouteParams } from '@/components/projects/deployments/deploymentNavigation';
import type { ManagedConfiguredCheckRow } from './managedOperationalInventory';
import { removeServerProfile, setServerProfileIdentityForUrl, upsertServerProfile } from '@/sync/domains/server/serverProfiles';

const scope = { serverId: 'srv_included', accountId: 'acct_included' };
const input = { scope, machine: null, projectKey: null };

function pluginRow(pluginId: string, sourceClass: PluginMachineMaterializationV1['sourceClass']): InstalledPluginRow {
    const materialization: PluginMachineMaterializationV1 = { serverIdentityId: 'srv_included', machineId: 'm1',
        materializationId: `${pluginId}-m1`, pluginId, version: '1.0.0', sourceClass, portableRelease: false,
        uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1 };
    const installation = { materialization } as InstalledPluginRow['installations'][number];
    return { kind: 'plugin', scope, key: `plugin:${pluginId}`, installations: [installation],
        native: { pluginId, installations: [installation] } as InstalledPluginRow['native'] };
}

it('keeps plugins that ship with Happier apart from the ones the person added', () => {
    const added = pluginRow('example.added', 'localPath');
    const bundled = pluginRow('example.bundled', 'bundledFirstParty');
    expect(presentInventoryRow(bundled, input).included).toBe(true);
    expect(presentInventoryRow(added, input).included).toBe(false);
    const presentations = new Map([added, bundled].map(row => [row.key, presentInventoryRow(row, input)]));
    expect(partitionIncludedRows([bundled, added], presentations)).toEqual({ added: [added], included: [bundled] });
});

it("leads to a plugin's page on the computer the person is looking at, and names none when the row stands for several", () => {
    const row = pluginRow('example.added', 'localPath');
    const machineOf = (entry: InstalledPluginRow, machine: typeof input.machine | { serverIdentityId: string; machineId: string }) => {
        const href = presentInventoryRow(entry, { ...input, machine }).home.href;
        return readStoreMachineRoute((href as { params: Record<string, unknown> }).params);
    };
    const several = { ...row, installations: [row.installations[0]!, { ...row.installations[0]!,
        materialization: { ...row.installations[0]!.materialization, machineId: 'm2' } }] };
    expect(machineOf(several, { serverIdentityId: 'srv_included', machineId: 'm2' })).toEqual({ serverId: 'srv_included', machineId: 'm2' });
    expect(machineOf(row, null)).toEqual({ serverId: 'srv_included', machineId: 'm1' });
    expect(machineOf(several, null)).toBeNull();
});

it('counts first-party skills as included and the person\'s own skills as added', () => {
    const skill = (skillId: string, provenance: InstalledSkillRow['native']['provenance']): InstalledSkillRow =>
        ({ kind: 'skill', scope, key: `skill:${skillId}`, reach: [], native: createSkillsSurfaceItem(skillId, { provenance }) }) as InstalledSkillRow;
    expect(presentInventoryRow(skill('happier', { kind: 'first_party' } as InstalledSkillRow['native']['provenance']), input).included).toBe(true);
    expect(presentInventoryRow(skill('mine', { kind: 'written' } as InstalledSkillRow['native']['provenance']), input).included).toBe(false);
});

it('says where in words: the one Machine, every Machine, or how many, never a list of Machine names', () => {
    const ids = ['m1', 'm2', 'm3', 'm4'];
    const names = { byId: new Map(ids.map(id => [id, `Machine ${id}`])),
        byKey: new Map(ids.map(id => [inventoryMachineKey(scope, { serverIdentityId: 'srv_included', machineId: id }), `Machine ${id}`])) };
    const on = (machineIds: readonly string[]) => ({ ...presentInventoryRow(pluginRow('example.where', 'localPath'), input),
        machines: machineIds.map(machineId => ({ serverIdentityId: 'srv_included', machineId })) }) as ManagedInventoryRowPresentation;
    expect(inventoryWhereWords(on(['m2']), input, names)).toBe('Machine m2');
    expect(inventoryWhereWords(on(ids), input, names)).toBe(t('storeInstalled.everyMachine'));
    expect(inventoryWhereWords(on(['m1', 'm2', 'm3']), input, names)).toBe(t('allMachines.machinesCount', { count: 3 }));
    expect(inventoryWhereWords(on(['m1', 'm2', 'm3']), { ...input, machine: { serverIdentityId: 'srv_included', machineId: 'm1' } }, names)).toBeNull();
});


it('files a switched-off provider under the same Off condition as every other kind, so the filter offers one Off', () => {
    const view = createProviderConnectionViewFixture({ grants: { accountEnabled: false, enabledMachineIds: [] } });
    const provider = { kind: 'provider', scope, key: 'provider:off', native: {}, catalog: {}, view } as unknown as InstalledProviderRow;
    const skill = { kind: 'skill', scope, key: 'skill:off', reach: [], native: createSkillsSurfaceItem('off-skill', { rules: [] }) } as unknown as InstalledSkillRow;
    const skillStatuses = presentInventoryRow(skill, input).facts.fields.status ?? [];
    expect(skillStatuses).toContain('off');
    expect(presentInventoryRow(provider, input).facts.fields.status).toEqual(['off']);
});

function configuredCheck(placement: 'home' | 'machine', name?: string): ManagedConfiguredCheckRow {
    const native = createAutomationDefinitionSummary(AutomationDefinitionListItemSchema.parse({
        id: 'check-automation', name: 'Generated Automation storage label', description: null, enabled: true,
        targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
        assignments: [], triggers: [{ id: '33333333-3333-4333-8333-333333333333', revision: 1, enabled: true,
            createdAt: 1, updatedAt: 1, kind: 'pluginEvent',
            eventRef: placement === 'home' ? HOME_MONITOR_EVENT_REFS_V1.monitor : HEALTH_CHECK_EVENT_REFS_V1.status,
            sourceSelectorId: '22222222-2222-4222-8222-222222222222', sourceContractVersion: 1,
            observation: { kind: 'checkpointedPull', watcher: null }, sourceStatus: null, sourceCatalogStatus: null }],
    }));
    const checks = readServiceCheckDefinitions({ sourceConfig: {
        v: 1, subject: { kind: 'environment', environmentId: 'production' }, checks: [{
            checkId: 'readiness', ...(name ? { name } : {}), kind: { pluginId: HEALTH_CHECK_EVENT_REFS_V1.status.pluginId, localId: 'http' },
            binding: { kind: 'healthCheck' }, config: { endpoint: 'https://storefront.example/health', expectStatus: 200 },
            periodMs: 300_000, consecutiveFailuresBeforeAlerting: 2,
        }],
    } }, { kindName: () => 'HTTP' });
    if (!checks) throw new Error('Expected the saved Check definition');
    return { kind: 'configuredCheck', key: 'configured-check:readiness', scope, automationId: native.id,
        triggerId: native.triggers[0]!.id, native, definitionFacts: { kind: 'available', checks,
            observerMachineId: placement === 'machine' ? 'm2' : null }, lastResults: { kind: 'neverObserved' } };
}

it.each([{ name: undefined, status: 'down' }, { name: 'Storefront readiness', status: 'up' }] as const)('names a Check as Monitoring does, shows its target and $status state, and opens that Check ($name)', ({ name, status }) => {
    const saved = configuredCheck('home', name);
    const row: ManagedConfiguredCheckRow = { ...saved, lastResults: { kind: 'available', checks: [{ checkId: 'readiness',
        result: HealthCheckResultV1Schema.parse({ status, observedAt: 1, evidence: { v: 1, items: [{
            source: { kind: 'alert', label: 'Health check' }, author: { kind: 'process' }, text: 'Observed response',
        }] } }) }] } };
    const presentation = presentInventoryRow(row, input);
    expect(presentation.facts.title).toBe(serviceCheckListFacts(row).title);
    expect(presentation.facts.title).not.toBe(row.native.name);
    expect(presentation.facts.context).toContain('storefront.example/health');
    expect(presentation.facts.context).toContain(t('projects.deployments.services.checkEveryAnywhere', { period: serviceCheckListFacts(row).every! }));
    expect(presentation.facts.context).toContain(serviceCheckStatusWord(status));
    expect(presentation.facts.context?.startsWith(serviceCheckStatusWord(status))).toBe(true);
    const destination = new URL(String(presentation.home.href), 'https://app.example');
    expect(destination.pathname).toBe(new URL(buildServiceCheckHref(row), destination).pathname);
    expect(readServiceCheckRouteParams(Object.fromEntries(destination.searchParams))).toEqual({ automationId: row.automationId, triggerId: row.triggerId });
});

it('keeps a paused Check visibly paused, and places Home and Machine checks truthfully even in a one-Machine fleet', async () => {
    const url = 'https://inventory-checks.example';
    await upsertServerProfile({ serverUrl: url, name: 'Check Home', source: 'manual' });
    const profile = await setServerProfileIdentityForUrl(url, scope.serverId);
    if (!profile) throw new Error('Expected the Check Home profile');
    onTestFinished(() => removeServerProfile(profile.id));
    const row = configuredCheck('home');
    expect(presentInventoryRow(row, input).facts.context).toContain(serviceCheckStatusWord('notChecked'));
    const paused = presentInventoryRow({ ...row, native: { ...row.native, enabled: false } }, input);
    expect(paused.facts.context).toContain(t('projects.deployments.services.paused'));
    expect(paused.facts.context?.startsWith(t('projects.deployments.services.paused'))).toBe(true);
    expect(paused.facts.fields.status).toEqual(['off']);
    expect(paused.machines).toEqual([]);
    expect(paused.projects).toEqual([]);
    const names = { byId: new Map([['m2', 'Studio Mac']]), byKey: new Map([[inventoryMachineKey(scope,
        { serverIdentityId: 'srv_included', machineId: 'm2' }), 'Studio Mac']]) };
    expect(inventoryWhereWords(paused, input, names)).toBe(t('common.home'));
    // Machine placement remains unknown until its definition owner has supplied the observing Machine.
    const machine = presentInventoryRow(configuredCheck('machine'), input);
    expect(inventoryWhereWords(machine, input, names)).toBe('Studio Mac');
    const unread = presentInventoryRow({ ...configuredCheck('machine'), definitionFacts: { kind: 'loading' } }, input);
    expect(unread.machines).toBeNull();
    expect(inventoryWhereWords(unread, input, names)).toBeNull();
});
