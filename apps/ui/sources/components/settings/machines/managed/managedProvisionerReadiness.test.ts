import { describe, expect, it } from 'vitest';
import { MachineProvisionerCheckResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { DOCKER_ENGINE_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { describeManagedProvisionerAccountConnection, describeManagedProvisionerReadiness } from './managedProvisionerReadiness';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { PLUGIN } from '../../../../../../../packages/plugins/machine-vercel/src/manifest';
import { ACCOUNT_ID } from '../../../../../../../packages/plugins/machine-vercel/src/account';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

describe('provisioner prerequisite repair', () => {
    it.each([
        { name: 'E2B', load: () => import('../../../../../../../packages/plugins/machine-e2b/src/manifest') },
        { name: 'Freestyle', load: () => import('../../../../../../../packages/plugins/machine-freestyle/src/manifest') },
    ])('presents a connected $name credential with no account configuration as ready', async ({ load }) => {
        const { PLUGIN } = await load();
        const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN.manifest);
        const service = manifest.contributes.connectedAccountDescriptors[0]!;
        const connection = describeManagedProvisionerAccountConnection({ manifest,
            descriptor: manifest.contributes.machineProvisioners[0]!, now: 100,
            accounts: [{ ref: { service: { pluginId: manifest.id, localId: service.id }, accountId: 'owner' },
                displayName: 'Owner', status: 'connected', authenticationModeId: 'token', revisionSemantics: 'revisioned',
                credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false, configurationRevision: null, scopes: [] }],
        });
        expect(describeManagedProvisionerReadiness({ failure: 'credential_unavailable', accountConnection: connection }))
            .toMatchObject({ kind: 'ready', canConfigure: true });
    });
    it('keeps an unselected credential separate from the scoped service connection', () => {
        expect(describeManagedProvisionerReadiness({ failure: 'credential_unavailable', accountConnection: 'connected' }))
            .toMatchObject({ kind: 'needsSetup', canConfigure: true });
        const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN.manifest);
        const descriptor = manifest.contributes.machineProvisioners[0]!;
        const connected = { ref: { service: { pluginId: manifest.id, localId: ACCOUNT_ID }, accountId: 'vercel-owner' },
            displayName: 'Vercel', status: 'connected' as const, authenticationModeId: 'token', revisionSemantics: 'revisioned' as const,
            credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false, configurationRevision: null, scopes: [] };
        const connection = (accounts: readonly QualifiedConnectedAccountProfileV4[] | undefined) => describeManagedProvisionerAccountConnection({
            manifest, descriptor, accounts, now: 100 });
        expect(connection([connected])).toBe('connected');
        expect(connection([{ ...connected, configurationReady: true }])).toBe('ready');
        expect(connection([{ ...connected, ref: { ...connected.ref, service: { ...connected.ref.service, pluginId: 'other.plugin' } } }])).toBe('missing');
        expect(connection([{ ...connected, status: 'needs_reauth' }])).toBe('missing');
        expect(connection([])).toBe('missing');
        expect(connection(undefined)).toBe('unknown');
        expect(describeManagedProvisionerReadiness({ failure: 'credential_unavailable', accountConnection: connection([connected]) }))
            .toMatchObject({ kind: 'needsSetup', canConfigure: true });
        expect(describeManagedProvisionerReadiness({ failure: 'credential_unavailable', accountConnection: connection([]) }).kind).toBe('needsAccount');
        expect(describeManagedProvisionerReadiness({ failure: 'credential_unavailable', accountConnection: connection(undefined) }).kind).toBe('unverified');
        expect(describeManagedProvisionerReadiness({ failure: 'account_signed_out', accountConnection: 'connected' }).kind).toBe('unavailable');
    });
    it('offers the missing prerequisite setup sources with their own repair Action, skipping installed requirements', () => {
        const sources = [{ kind: 'direct' as const, setup: { items: [{ kind: 'softwareRecipe' as const,
            selection: { ref: DOCKER_ENGINE_RECIPE_REF_V1, inputs: {} } }] } }];
        const action = { action: { pluginId: 'happier.devcontainer', localId: 'install-runtime' }, input: {} };
        const check = MachineProvisionerCheckResultV1Schema.parse({ available: false, prerequisites: [
            { requirement: { kind: 'systemTool', id: 'installed' }, status: 'available', repairAction: { ...action, input: { installed: true } } },
            { requirement: { kind: 'systemTool', id: 'docker' }, status: 'unavailable', setupSources: sources, repairAction: action },
        ] });
        expect(describeManagedProvisionerReadiness({ check }).repair).toEqual({ kind: 'install', action, setupSources: sources });
        expect(describeManagedProvisionerReadiness({ check: { ...check, available: true,
            prerequisites: check.prerequisites?.map(row => ({ ...row, status: 'available' })) } }).repair).toBeUndefined();
    });
});
