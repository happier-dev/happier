import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { NO_TEAM_CAPABILITIES_V1, TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { answerTeamCredentialDiscoveryForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { executeUiManagedProvisionerList } from '@/sync/ops/actions/managedProvisionerAction';
import { readUiConnectedAccountActionFormOptions } from './connectedAccountFormOptions';

// Only the app-packaged plugin inventory is substituted. Declaration selection stays real.
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', async () => {
    const { PluginManifestV2LoadSchema } = await import('@happier-dev/protocol/plugins/manifest');
    const { PLUGIN } = await import('../../../../../../packages/plugins/machine-hetzner/src/manifest');
    const { projectBundledPluginUiDeclaration, projectBundledPluginUiFirstPaintDeclaration } = await import(
        '../../../../../../apps/cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
    const { emptyBundledPluginUiAssetsModule } = await vi.importActual<typeof import('@/dev/testkit/mocks/bundledPluginUiAssets')>(
        '@/dev/testkit/mocks/bundledPluginUiAssets');
    const manifest = PluginManifestV2LoadSchema.parse(PLUGIN.manifest);
    const declaration = await projectBundledPluginUiDeclaration({ packageName: '@happier-dev/plugins-machine-hetzner',
        packageVersion: manifest.version, manifest, artifactGraphs: [] });
    return { ...emptyBundledPluginUiAssetsModule, BUNDLED_PLUGIN_UI_APP_DECLARATIONS: [{
        ...await projectBundledPluginUiFirstPaintDeclaration(declaration), loadDeclaration: async () => declaration,
    }] };
});

installApprovalCommonModuleMocks();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
beforeAll(loadSyncSingletonForTests);
afterEach(clearPluginAccountAvailabilityProjection);

const contribution = { pluginId: 'happier.machine.hetzner', localId: 'hetzner' };
const service = { pluginId: contribution.pluginId, localId: 'hetzner-account' };
const selection = { source: 'team_resource', resourceId: 'shared-hetzner', deliveryMode: 'brokered' } as const;
const option = {
    value: { teamId: 'team-a', selection },
    label: 'Shared Hetzner',
};
const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
    id: 'shared-hetzner', teamId: 'team-a', resourceRevision: 1,
    displayName: { content: { t: 'plain', v: option.label }, recipientEnvelope: null },
    readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
    directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
    sourcePresentation: { kind: 'connected_service', service }, providerModels: [], connectedServiceSelections: [selection],
});

async function withAccount(
    run: (account: Awaited<ReturnType<typeof captureLazyActionAccountContext>>) => Promise<void>,
    features: { teamsEnabled?: boolean; credentialResourcesEnabled?: boolean } = {},
) {
    const accountId = 'recipient';
    const homeId = 'srv_hetzner_team_form';
    const serverId = await homes.addHome({ name: 'Hetzner Team form', serverUrl: 'https://hetzner-team-form.test',
        serverIdentityId: homeId, accountId, currentAccount: true,
        teamsEnabled: true, credentialResourcesEnabled: true, ...features });
    homes.answer(serverId, 'GET /v4/connect/qualified/accounts', { body: { service, accounts: [] } });
    homes.answer(serverId, 'POST /v1/teams/list', features.teamsEnabled === false
        ? { status: 404, body: { error: 'teams_unavailable' } }
        : { body: { items: [{
        id: 'team-a', name: 'Team A', description: null, logo: null, archivedAt: null, recovery: null, viewerRole: 'member',
        policy: { v: 1, sessionCreationPolicy: 'team_default', externalSharingPolicy: 'allowed',
            defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only', authenticationPolicy: null },
        capabilities: NO_TEAM_CAPABILITIES_V1, admission: { historyChoice: { admin: 'choice', member: 'choice', guest: 'hidden' } },
        counts: null,
    }], nextCursor: null } });
    if (features.credentialResourcesEnabled === false) {
        homes.answer(serverId, `POST ${TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1}`, {
            status: 503, body: { error: 'feature_disabled' },
        });
    } else {
        answerTeamCredentialDiscoveryForTests(homes, serverId, () => ({ resources: [
            resource,
            { ...resource, id: 'source-unavailable', readiness: { kind: 'source_unavailable' },
                connectedServiceSelections: [{ ...selection, resourceId: 'source-unavailable' }] },
            { ...resource, id: 'wrong-service', sourcePresentation: { kind: 'connected_service', service: { ...service, localId: 'other' } },
                connectedServiceSelections: [{ ...selection, resourceId: 'wrong-service' }] },
            { ...resource, id: 'no-offered-delivery', connectedServiceSelections: [] },
            { ...resource, id: 'not-brokerable', mayBroker: false, connectedServiceSelections: [] },
        ], nextCursor: null, failures: [] }));
    }
    const account = await captureLazyActionAccountContext(serverId);
    replacePluginAccountAvailabilityProjection({ scope: account.accountLifetime.scope,
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    try {
        await run(account);
    } finally { account.dispose(); }
}

it('offers only the eligible broker-only Team credential when there are zero personal accounts', async () => {
    await withAccount(async account => {
        expect(await readUiConnectedAccountActionFormOptions(account, [service], new AbortController().signal))
            .toEqual([option]);
    });
});

it('returns the Team credential in the controller-free Hetzner provisioner list', async () => {
    await withAccount(async account => {
        const result = await executeUiManagedProvisionerList(account, { homeId: account.serverIdentityId!, contribution });
        expect(result).toMatchObject({ provisioners: [{ contribution, credentialPurposes: [{
            purpose: { consumer: contribution, purpose: 'cloud-api' }, options: [option],
        }] }] });
    });
});

it.each([{ teamsEnabled: false }, { credentialResourcesEnabled: false }])(
    'omits Team credentials when the Home disables %j', async features => {
        await withAccount(async account => {
            expect(await readUiConnectedAccountActionFormOptions(account, [service], new AbortController().signal)).toEqual([]);
        }, features);
    },
);
