import * as React from 'react';
import { afterAll, expect, it, vi } from 'vitest';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { projectConnectedAccountDescriptorV1 } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import { buildAgentUniverseBackendTargetKey } from '@/agents/catalog/agentUniverse';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createHydratedPlainMachineFixture, createPlainMachineRowFixture, createReadyMachineAgentInventoryFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { renderScreen } from '@/dev/testkit';
import { t } from '@/text';
import { RoundButton } from '@/components/ui/buttons/RoundButton';

import { AgentCloudReadiness } from './AgentCloudReadiness';
import { translateAgentCloudLabel } from './agentCloudDeclarationPresentation';
import { resolveAgentUiBehavior } from './registryUiBehavior';
import type { AgentUiCloudDeclarationV1 } from '@happier-dev/protocol/plugins/contributions/agentUiGrammar';

const network = await installSessionOpsNetworkBoundary();
afterAll(() => network.dispose());

it.each([
    { supported: false, guideUrl: null },
    { supported: false, guideUrl: 'https://example.test/codex/setup' },
    { supported: true, guideUrl: 'https://example.test/codex/setup' },
])('uses the selected Controller update support ($supported, guide=$guideUrl)', async ({ supported, guideUrl }) => {
    const home = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(home);
    const accountId = 'codex-cloud-requester';
    const serverId = await home.addHome({ name: 'Codex Cloud', serverUrl: 'https://codex-cloud.test', accountId, currentAccount: true });
    const machineId = 'codex-controller';
    const machine = createHydratedPlainMachineFixture({ id: machineId, accountId, machine: { activeAt: Date.now() } });
    await publishMachineInventoryForTest({ serverId, accountId }, [machine]);
    home.answer(serverId, `/v1/machines/${machineId}`, {
        body: { machine: createPlainMachineRowFixture({ id: machineId, accountId, machine }) },
    });
    home.answer(serverId, ACP_CATALOG_ROWS_ROUTE_V1, {
        body: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } } },
    });
    const { projection, capabilities } = createReadyMachineAgentInventoryFixture([{ agentId: 'codex', title: 'Codex' }]);
    network.respond(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, { protocolVersion: 1, projection });
    const cli = capabilities.results['cli.codex']!;
    const respond = (version: string, cloudSupport: 'agent_cli_update_required' | 'supported') => {
        network.respond(RPC_METHODS.CAPABILITIES_DETECT, { ...capabilities, results: { 'cli.codex': { ...cli, data: {
            ...cli.data, version, latestVersion: '0.177.4', cloudSupport,
            update: { ...cli.data.update, supported },
            install: { ...cli.data.install, available: true, mode: 'managed', guideUrl },
        } } } });
    };
    const probes = () => network.requests.filter(request => request.method === RPC_METHODS.CAPABILITIES_DETECT && request.targetId === machineId);
    const initialProbeCount = probes().length;
    respond('0.162.1', 'agent_cli_update_required');
    // Load the real Action front door before timing its signed request. Cold
    // Vitest transforms of the executor's dependencies are outside that request.
    await import('@/sync/ops/actions/defaultActionExecutor');
    const behavior = resolveAgentUiBehavior('codex');
    const openAgentSetup = vi.fn();
    const mounted = await renderScreen(<AgentCloudReadiness declaration={behavior.cloud} translate={translateAgentCloudLabel(behavior)}
        controllerProps={{ machineId, machineName: guideUrl ? 'Build host' : null, scope: { serverId, accountId },
            targetKey: buildAgentUniverseBackendTargetKey('codex'), controller: 'ready',
            awaitingPreparation: false, awaitingWake: false, openAgentSetup }} />);
    try {
        const originalInstallerGuidance = 'the way you installed it';
        await vi.waitFor(() => {
            const copy = mounted.getTextContent();
            expect(probes(), JSON.stringify({ copy, home: home.requests.map(request => request.path),
                rpc: network.requests.map(request => [request.targetId, request.method]) })).toHaveLength(initialProbeCount + 1);
            expect(copy.includes(t('newSession.codexCloud.updateRequired')) || copy.includes(originalInstallerGuidance), copy).toBe(true);
        }, { timeout: 5000 });
        if (supported) {
            expect(mounted.getTextContent()).toContain(t('newSession.codexCloud.updateRequired'));
            expect(mounted.getTextContent()).toContain(t('newSession.cloudWhere.openAgentSetup'));
            expect(mounted.findByTestId('new-session-codex-cloud-readiness.guide')).toBeNull();
            expect(mounted.findByTestId('new-session-codex-cloud-readiness.check')).toBeNull();
            return;
        }
        expect(mounted.getTextContent()).toContain(originalInstallerGuidance);
        expect(mounted.getTextContent()).toContain(guideUrl ? 'Build host' : 'this controller');
        expect(mounted.getTextContent()).not.toContain(t('newSession.cloudWhere.openAgentSetup'));
        expect(mounted.findByTestId('new-session-codex-cloud-readiness.guide') !== null).toBe(guideUrl !== null);
        expect(probes()).toHaveLength(initialProbeCount + 1);

        respond('0.177.4', 'supported');
        await mounted.pressByTestIdAsync('new-session-codex-cloud-readiness.check');
        await vi.waitFor(() => expect(mounted.getTextContent()).toContain(t('newSession.codexCloud.ready')));
        expect(probes()).toHaveLength(initialProbeCount + 2);
        expect(openAgentSetup).not.toHaveBeenCalled();
    } finally {
        await mounted.unmount();
        await home.reset();
    }
});

it.each([
    { kind: 'credential', source: 'resource', selected: true, expected: 'API credential ready' },
    { kind: 'native', source: 'resource', selected: true, expected: 'API credential ready' },
    { kind: 'credential', source: 'agent', selected: true, expected: 'API credential ready' },
    { kind: 'native', source: 'agent', selected: true, expected: 'API credential ready' },
    { kind: 'native', source: 'agent', selected: true, signedOut: true, expected: 'Sign in natively' },
    { kind: 'native', source: 'agent', selected: true, updateNeeded: true, expected: 'Update the Agent' },
    { kind: 'native', source: 'agent', selected: false, expected: 'Native ready' },
    { kind: 'credential', source: 'agent', selected: false, expected: t('connectedServices.purposeTargets.requiredPrompt') },
    { kind: 'native', source: 'missing', selected: false, expected: 'Credential unavailable' },
    { kind: 'native', source: 'ambiguous', selected: true, expected: 'Credential unavailable' },
] as const)('reads $source Cloud purpose for $kind Where (selected=$selected)', async (scenario) => {
    const { kind, source, selected, expected } = scenario;
    const updateNeeded = 'updateNeeded' in scenario && scenario.updateNeeded;
    const signedOut = 'signedOut' in scenario && scenario.signedOut;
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
    const { projection, capabilities } = createReadyMachineAgentInventoryFixture([{ agentId: 'codex', title: 'Codex' }]);
    const agent = projection.agentsById.codex!;
    const cli = capabilities.results['cli.codex']!;
    home.answer(serverId, ACP_CATALOG_ROWS_ROUTE_V1, {
        body: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } } },
    });
    const respond = (loggedIn: boolean) => network.respond(RPC_METHODS.CAPABILITIES_DETECT, { ...capabilities, results: { 'cli.codex': {
        ...cli, data: { ...cli.data, cloudSupport: updateNeeded ? 'agent_cli_update_required' : 'supported',
            update: { ...cli.data.update, supported: true },
            signIn: { ...cli.data.signIn, status: loggedIn ? 'signedIn' : 'signedOut', loginSupport: 'login_terminal' },
            isLoggedIn: loggedIn,
            authStatus: { state: loggedIn ? 'logged_in' : 'logged_out', checkedAt: 1 },
        },
    } } });
    respond(!signedOut);
    network.respond(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, {
        protocolVersion: 1, projection: { ...projection,
            installedPackagesById: { [service.pluginId]: { id: service.pluginId, enabled: true, displayName: 'API Cloud',
                source: { kind: 'builtin', locator: service.pluginId } } },
            agentsById: { codex: source === 'agent' || source === 'ambiguous' ? {
                ...agent, identity: purpose.consumer,
                connectedAccounts: [{ purpose: purpose.purpose, service, materializationKinds: ['httpHeaders'], credentialKinds: ['token'] }],
            } : agent },
            resourcesById: source === 'resource' || source === 'ambiguous' ? { [purpose.consumer.localId]: {
                id: purpose.consumer.localId, pluginId: service.pluginId,
                resourceKind: 'config', path: 'cloud.json', connectedAccountPurposes: [{ purpose: purpose.purpose, serviceRefs: [service] }],
            } } : {},
            familiesById: { connectedAccounts: { family: 'connectedAccounts', entriesById: { [entry.id]: entry } } },
        },
    });
    home.answer(serverId, '/v1/account/entity-rows/connected-accounts/purposes', {
        body: { status: 'present', revision: 1, content: { t: 'plain', v: {
            key: 'purposes', value: { v: 1, bindings: selected ? [{ purpose, target: { kind: 'account', account: ref } }] : [] },
        } } },
    });
    home.answer(serverId, '/v1/account/profile', {
        body: { id: accountId, connectedAccountsV4: [{ ref, status: 'connected', authenticationModeId: 'api-key',
            revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz',
            configurationReady: false, configurationRevision: null, scopes: [] }] },
    });
    const credential = { purpose, checkingKey: 'Checking credential', unavailableKey: 'Credential unavailable',
        missingKey: 'Connect an API credential', readyKey: 'API credential ready' };
    const nativeReadiness = { kind: 'native' as const, credential, readyKey: 'Native ready',
        installKey: 'Install the Agent', updateKey: 'Update the Agent', signInKey: 'Sign in natively' };
    const declaration: AgentUiCloudDeclarationV1 = {
        destination: { labelKey: 'Cloud', titleKey: 'Cloud', mark: 'cloud' },
        environment: { requiredKey: 'Environment required', fields: [{ key: 'id', labelKey: 'Environment', kind: 'text' }], selection: { kind: 'savedId' } },
        readiness: kind === 'native' ? nativeReadiness : { kind: 'credential', ...credential },
        payer: { labelKey: 'Your connected account' },
    };
    const translate = (key: string) => key;
    const openAgentSetup = vi.fn();
    const controllerProps = { scope: { serverId, accountId }, targetKey: buildAgentUniverseBackendTargetKey('codex'), machineId,
        awaitingPreparation: false, awaitingWake: false, controller: 'ready' as const, openAgentSetup };
    const nativeProbeCount = () => network.requests.filter(request => request.targetId === machineId
        && request.method === RPC_METHODS.CAPABILITIES_DETECT).length;
    const previousNativeProbes = nativeProbeCount();
    await import('@/sync/ops/actions/defaultActionExecutor');
    const mounted = await renderScreen(<AgentCloudReadiness declaration={declaration} translate={translate} controllerProps={controllerProps} />);
    try {
        await vi.waitFor(() => expect(mounted.getTextContent(), JSON.stringify({
            ui: mounted.tree.toJSON(), home: home.requests.map(request => request.path),
            rpc: network.requests.map(request => request.method),
        })).toContain(expected), { timeout: 5000 });
        expect(nativeProbeCount() - previousNativeProbes).toBe(
            kind === 'native' && (source === 'agent' || source === 'resource') ? 1 : 0,
        );
        if (signedOut) {
            expect(mounted.getTextContent()).not.toContain('API credential ready');
            const setup = mounted.findAllByType(RoundButton).find(button => button.props.title === t('newSession.cloudWhere.openAgentSetup'));
            expect(setup).toBeDefined();
            await React.act(async () => setup?.props.onPress());
            expect(openAgentSetup).toHaveBeenCalledOnce();
            respond(true);
            await mounted.update(<AgentCloudReadiness key="after-setup" declaration={declaration}
                translate={translate} controllerProps={controllerProps} />);
            await vi.waitFor(() => expect(mounted.getTextContent()).toContain('API credential ready'));
            expect(mounted.getTextContent()).not.toContain('Sign in natively');
            return;
        }
        if (kind === 'native') {
            expect(mounted.getTextContent()).not.toContain('Sign in natively');
            if (updateNeeded) expect(mounted.getTextContent()).not.toContain('API credential ready');
        }
        if (expected !== 'API credential ready') return;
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
