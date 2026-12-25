import { describe, expect, it, vi } from 'vitest';
import {
    AccountSettingsSchema, DEFAULT_PROVIDER_SETTINGS_V1, ProviderContributionV1Schema, ProviderSettingsV1Schema,
    buildBackendTargetKeyV2, ProviderBoundModelRefSchema,
} from '@happier-dev/protocol';
import { splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { CODEX_PROVIDER_BINDING_ADAPTER_V1 } from '../../../../../../../../packages/plugins/codex/src/agent/providerBinding/adapter';
import { CLAUDE_PROVIDER_BINDING_ADAPTER_V1 } from '../../../../../../../../packages/plugins/claude/src/agent/providerBinding/adapter';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { resolveProviderConnectionForMachine } from '@/providers/registry/resolve';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { addressRunProviderConnectionV1, selectProviderConnectionForOwnRunV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { prepareExecutionRunProviderLaunch } from './providerLaunch';
import { prepareExecutionRunRuntimeProviderLaunch } from './providerPreparation';

function fixture(agentId: 'codex' | 'claude', modelId = 'model-a', keyRef?: string) {
    const contributionKey = 'acme.inheritance/models';
    const definition = ProviderContributionV1Schema.parse({
        v: 1, id: 'models', name: 'Inheritance models', kind: 'cloud',
        endpointTemplates: [{ id: 'responses', protocol: 'openai-responses', baseUrl: 'https://1.1.1.1/v1',
            capabilities: { streaming: 'supported', toolRoundTrips: 'supported', reasoningControls: 'supported', statefulResponses: 'supported' } }],
        ...(keyRef ? { credential: { kind: 'apiKey', slotId: 'apiKey', required: true, transports: [{ id: 'bearer', protocols: ['openai-responses'],
            uses: ['runtime'], destination: { kind: 'httpHeader', name: 'Authorization', format: 'bearer' } }] } } : {}),
        catalog: { source: 'static', manualModelPolicy: 'catalog-only', staticModels: [{ id: 'model-a', name: 'Model A',
            capabilities: { toolRoundTrips: 'supported' } }] },
        compatibilityOverrides: [{ agentTargetKey: 'agent:happier.agent.codex/codex', protocol: 'openai-responses',
            status: 'verified', reason: 'Controlled Provider boundary', evidence: { sourceUrls: ['https://example.test/contract'],
                verifiedAt: '2026-10-09', testIds: ['inherited-child-admission'] } }],
    });
    const contributes = {
        ...getResolvedContributionRegistry(),
        providersByContributionKey: new Map([[contributionKey, {
            provenance: 'external' as const, source: { kind: 'path' as const }, pluginId: 'acme.inheritance',
            identity: { pluginId: 'acme.inheritance', localId: 'models' }, definition,
        }]]),
    };
    const initialSettings = ProviderSettingsV1Schema.parse({
        ...DEFAULT_PROVIDER_SETTINGS_V1,
        connections: [{ v: 1, id: 'pc_inherited', source: { kind: 'contribution', contributionKey },
            role: 'default', displayName: 'Inherited', displayNameMode: 'automatic', revision: 1, createdAt: 1, updatedAt: 1 }],
        ...(keyRef ? { secretBindingsByConnectionId: { pc_inherited: { account: { apiKey: keyRef } } } } : {}),
    });
    const resolved = resolveProviderConnectionForMachine({
        connectionId: 'pc_inherited', machineId: 'machine-child', providerSettings: initialSettings, registry: contributes,
        dnsEvidenceByEndpointUrl: new Map([['https://1.1.1.1/v1', ['1.1.1.1']]]),
    });
    if (resolved.status !== 'resolved') throw new Error('Fixture Provider did not resolve');
    const settings = ProviderSettingsV1Schema.parse({ ...initialSettings, accountGrants: [{
        v: 1, connectionId: 'pc_inherited', connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint, confirmedAt: 1,
    }] });
    const adapter = agentId === 'codex' ? CODEX_PROVIDER_BINDING_ADAPTER_V1 : CLAUDE_PROVIDER_BINDING_ADAPTER_V1;
    // The executable registry is a system boundary. Keep the actual first-party adapter
    // and all host compatibility/authorization logic beneath that boundary real.
    const materialize = vi.fn(adapter.materialize);
    const release = vi.fn(async () => {});
    const activateContributionsOnDemand = vi.fn(async () => []);
    const lease: PluginRuntimeRegistryLease = {
        source: 'active', durableRevision: -1, release,
        registry: {
            contributes, activatedPluginIds: new Set([`happier.agent.${agentId}`]),
            activateContributionsOnDemand,
            agentRuntimesByAgentId: new Map([[agentId, {
                pluginId: `happier.agent.${agentId}`, providerBinding: { ...adapter, materialize },
                isCurrent: () => true, retirementSignal: new AbortController().signal,
            }]]),
        } as unknown as PluginRuntimeRegistryLease['registry'],
    };
    const accountSettingsSnapshot: ActiveAccountSettingsSnapshot = {
        scopeKey: 'account-fixture', source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [],
        providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(settings).catalog },
    };
    const backendTarget = { kind: 'backend' as const, backendId: agentId, sourceKind: 'built_in' as const };
    return { release, materialize, activateContributionsOnDemand, input: {
        backendTarget, agentId, runId: 'run-child', machineId: 'machine-child', featureEnabled: true,
        happyHomeDir: '/tmp/happier-inherited-admission', accountSettingsSnapshot,
        runtimeRegistryLease: lease,
        selection: ProviderBoundModelRefSchema.parse({ agentTargetKey: buildBackendTargetKeyV2(backendTarget), providerConnectionId: 'pc_inherited', modelId }),
    } };
}

describe('inherited child Provider admission', () => {
    it('launches the compatible exact model through its borrowed runtime lease', async () => {
        const { input, release, materialize } = fixture('codex');
        const prepared = await prepareExecutionRunProviderLaunch(input);
        expect(prepared.providerBinding).toMatchObject({ model: { id: 'model-a' } });
        expect(materialize).toHaveBeenCalledOnce();
        await prepared.cleanupOnExit?.();
        expect(release).not.toHaveBeenCalled();
    });

    it.each([
        ['claude', 'model-a', 'provider_incompatible_with_agent'],
        ['codex', 'missing-model', 'provider_model_not_found'],
    ] as const)('requires a new child choice for %s with %s rather than native/model fallback', async (agentId, modelId, providerErrorCode) => {
        const { input, release, materialize } = fixture(agentId, modelId);
        await expect(prepareExecutionRunProviderLaunch(input)).rejects.toMatchObject({
            code: providerErrorCode,
            details: { providerError: { code: providerErrorCode } },
        });
        expect(materialize).not.toHaveBeenCalled();
        expect(release).not.toHaveBeenCalled();
        const { message } = await prepareExecutionRunProviderLaunch(input).then(() => ({ message: '' }), (error: Error) => error);
        // A person reading the failed Run learns which model is missing on which Provider.
        if (modelId === 'missing-model') expect(message).toMatch(/Inherited.*missing-model.*pc_inherited/u);
        else expect(message).toBe(providerErrorCode);
    });

    it('starts a background step with the connection its Run brought, not with one of the computer\'s own Account or an account the step names too', async () => {
        const [guestRef, ownRef] = ['guest-key', 'own-key'].map(formatSharedSavedSecretRefV1);
        // Both people have a connection under the same id. The computer's Account could open its own.
        const { input, materialize } = fixture('codex', 'model-a', ownRef);
        const guest = fixture('codex', 'model-a', guestRef).input.accountSettingsSnapshot.providerConnectionsCatalog!;
        const credentials: StoredCredentials = { token: 'computer-account', encryption: null };
        const scopeKey = resolveAccountSettingsScopeKeyForToken(credentials.token);
        if (!scopeKey) throw new Error('Expected the Account scope');
        const snapshot: ActiveAccountSettingsSnapshot = { ...input.accountSettingsSnapshot, scopeKey, savedSecretCatalogState: 'ready',
            savedSecretResources: [{ resourceId: 'own-key', ownerAccountId: 'computer-account', displayName: 'Own key', kind: 'apiKey', encryptionMode: 'plain',
                revision: 1, materialStatus: 'ready', storedContent: { t: 'plain', v: { v: 1, name: 'Own key', kind: 'apiKey', value: 'fixture-own-key' } } }] };
        const operation = createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl: 'https://home.test', isCurrent: async () => true });
        const selected = selectProviderConnectionForOwnRunV1({ snapshot: guest, connectionId: 'pc_inherited' });
        const addressed = selected.ok && addressRunProviderConnectionV1(selected.connection, { machineId: 'machine-child', own: true });
        if (!addressed) throw new Error('Expected the brought connection');
        const { accountSettingsSnapshot: _own, featureEnabled: _enabled, ...launch } = input;
        const prepared = await prepareExecutionRunRuntimeProviderLaunch({ ...launch, scope: 'detached', resolveProvidersFeatureEnabled: () => true,
            resolveAccountSettingsSnapshot: Object.assign(async () => snapshot, { readOperationContext: () => operation }),
            // The step may name an account as well. The model it chose decides.
            connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' } } },
            broughtProvider: { ...addressed, credentials: [{ ref: guestRef!, value: 'fixture-guest-key' }] } });
        try {
            expect(prepared.providerBinding).toMatchObject({ connectionId: 'pc_inherited', model: { id: 'model-a' } });
            // Explicitly none: the account isn't used beside the Provider.
            expect(prepared.connectedServices).toBeNull();
            expect(materialize).toHaveBeenCalledOnce();
            expect(prepared.additionalRedactionValues).toContain('fixture-guest-key');
            expect(Object.values(prepared.environment)).toContain('fixture-guest-key');
            expect(JSON.stringify([prepared.environment, prepared.additionalRedactionValues])).not.toContain('fixture-own-key');
            expect(JSON.stringify(prepared.providerBinding)).not.toMatch(/fixture-/u);
        } finally {
            await prepared.cleanupOnExit?.();
        }
    });
});
