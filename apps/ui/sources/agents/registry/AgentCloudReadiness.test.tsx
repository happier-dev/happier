import * as React from 'react';
import { afterAll, expect, it, vi } from 'vitest';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { projectConnectedAccountDescriptorV1 } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createHydratedPlainMachineFixture, createPlainMachineRowFixture, createReadyMachineAgentInventoryFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { renderScreen } from '@/dev/testkit';

import { AgentCloudReadiness } from './AgentCloudReadiness';
import type { AgentUiCloudDeclarationV1 } from '@happier-dev/protocol/plugins/contributions/agentUiGrammar';

const network = await installSessionOpsNetworkBoundary();
afterAll(() => network.dispose());

it('shows only the admitted API credential for the chosen controller and never uses a native Agent probe', async () => {
    const home = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(home);
    const accountId = 'api-cloud-requester';
    const serverId = await home.addHome({ name: 'Cloud readiness', serverUrl: 'https://cloud-readiness.test', accountId, currentAccount: true });
    const machineId = 'cloud-controller';
    const machine = createHydratedPlainMachineFixture({ id: machineId, accountId, machine: { activeAt: Date.now() } });
    await publishMachineInventoryForTest({ serverId, accountId }, [machine]);
    home.answer(serverId, `/v1/machines/${machineId}`, {
        body: { machine: createPlainMachineRowFixture({ id: machineId, accountId, machine }) },
    });
    const service = { pluginId: 'fixture.api-cloud', localId: 'credentials' };
    const purpose = { consumer: { pluginId: service.pluginId, localId: 'cloud-launch' }, purpose: 'cloud-launch' };
    const ref = { service, accountId: 'api-connection' };
    const entry = projectConnectedAccountDescriptorV1({
        descriptor: { id: service.localId, title: 'API connection', authentication: { defaultModeId: 'api-key', modes: [
            { id: 'api-key', apiKey: true, kind: 'manual', credentialKind: 'token', outcomeReconciliation: 'none', fields: [{ id: 'token', title: 'API key', schema: { type: 'string' }, secret: true }] },
        ] } },
        serviceId: service.localId, pluginId: service.pluginId, provenance: 'external', sourceKind: 'package',
        availability: { state: 'available', reason: 'ready' }, diagnostics: [],
    });
    const { projection } = createReadyMachineAgentInventoryFixture([]);
    network.respond(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, {
        protocolVersion: 1, projection: { ...projection,
            installedPackagesById: { [service.pluginId]: { id: service.pluginId, enabled: true, displayName: 'API Cloud',
                source: { kind: 'builtin', locator: service.pluginId } } },
            resourcesById: { [purpose.consumer.localId]: { id: purpose.consumer.localId, pluginId: service.pluginId,
                resourceKind: 'config', path: 'cloud.json', connectedAccountPurposes: [{ purpose: purpose.purpose, serviceRefs: [service] }] } },
            familiesById: { connectedAccounts: { family: 'connectedAccounts', entriesById: { [entry.id]: entry } } },
        },
    });
    home.answer(serverId, '/v1/account/entity-rows/connected-accounts/purposes', {
        body: { status: 'present', revision: 1, content: { t: 'plain', v: {
            key: 'purposes', value: { v: 1, bindings: [{ purpose, target: { kind: 'account', account: ref } }] },
        } } },
    });
    home.answer(serverId, '/v1/account/profile', {
        body: { id: accountId, connectedAccountsV4: [{ ref, status: 'connected', authenticationModeId: 'api-key',
            revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz',
            configurationReady: false, configurationRevision: null, scopes: [] }] },
    });
    const declaration: AgentUiCloudDeclarationV1 = {
        destination: { labelKey: 'Cloud', titleKey: 'Cloud', mark: 'cloud' },
        environment: { requiredKey: 'Environment required', fields: [{ key: 'id', labelKey: 'Environment', kind: 'text' }], selection: { kind: 'savedId' } },
        readiness: { kind: 'credential', purpose, checkingKey: 'Checking credential', unavailableKey: 'Credential unavailable',
            missingKey: 'Connect an API credential', readyKey: 'API credential ready' },
        payer: { labelKey: 'Your connected account' },
    };
    const translate = (key: string) => key;
    const controllerProps = { scope: { serverId, accountId }, targetKey: 'fixture-api-cloud', machineId,
        awaitingPreparation: false, awaitingWake: false, controller: 'ready' as const, openAgentSetup: () => {} };
    const mounted = await renderScreen(<AgentCloudReadiness declaration={declaration} translate={translate} controllerProps={controllerProps} />);
    try {
        await vi.waitFor(() => expect(mounted.getTextContent(), JSON.stringify({
            ui: mounted.tree.toJSON(), home: home.requests.map(request => request.path),
            rpc: network.requests.map(request => request.method),
        })).toContain('API credential ready'));
        expect(network.requests.some(request => request.method === 'capabilities.detect')).toBe(false);
        const reads = home.requests.length;
        await mounted.update(<AgentCloudReadiness declaration={declaration} translate={translate} controllerProps={{
            ...controllerProps, scope: { serverId, accountId: 'foreign-account' },
        }} />);
        await vi.waitFor(() => expect(mounted.getTextContent()).toContain('Credential unavailable'));
        expect(mounted.getTextContent()).not.toContain('API credential ready');
        expect(home.requests.slice(reads).some(request => request.path.includes('/connected-accounts/purposes'))).toBe(false);
    } finally {
        await mounted.unmount();
        await home.reset();
    }
});
