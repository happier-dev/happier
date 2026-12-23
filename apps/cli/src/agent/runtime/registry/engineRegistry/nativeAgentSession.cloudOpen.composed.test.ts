import { expect, it, vi } from 'vitest';
import type { AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { ingestPluginManifestV2 } from '@happier-dev/protocol';

import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { createCodexAgentRuntime } from '../../../../../../../packages/plugins/codex/src/agent/runtime/engine';
import { PLUGIN_MANIFEST as CODEX } from '../../../../../../../packages/plugins/codex/src/manifest';
import { createCursorAgentRuntime } from '../../../../../../../packages/plugins/cursor/src/agent/runtime/engine';
import { PLUGIN_MANIFEST as CURSOR } from '../../../../../../../packages/plugins/cursor/src/manifest';
import { createDevinCloudRuntime } from '../../../../../../../packages/plugins/devin/src/agent/cloud/runtime';
import { DEVIN_CLOUD_ACCOUNT, DEVIN_CLOUD_PLUGIN, DEVIN_REST_PURPOSE } from '../../../../../../../packages/plugins/devin/src/agent/cloud/selection';
import { PLUGIN_MANIFEST as DEVIN } from '../../../../../../../packages/plugins/devin/src/manifest';
import { createDroidAgentRuntime } from '../../../../../../../packages/plugins/droid/src/agent/runtime/factory';
import { FACTORY_CLOUD_ACCOUNT, FACTORY_CLOUD_PURPOSE } from '../../../../../../../packages/plugins/droid/src/connectedAccounts/cloudIdentity';
import { PLUGIN_MANIFEST as DROID } from '../../../../../../../packages/plugins/droid/src/manifest';
import { createKiloAgentRuntime } from '../../../../../../../packages/plugins/kilo/src/agent/runtime/factory';
import { PLUGIN_MANIFEST as KILO } from '../../../../../../../packages/plugins/kilo/src/manifest';
import {
    createExternalContributionFixtures,
    createLease,
    createNativeAgentRuntimeSessionPlanFixture,
    createNativeSessionClientTestPort,
    createSessionHostServiceOwners,
} from './nativeAgentSession.composed.testkit';

const cloudAgents = [
    { agentId: 'kilo', manifest: KILO, factory: createKiloAgentRuntime,
        environment: { repository: { repo: 'fixture/repo', branch: 'main' } }, account: null },
    { agentId: 'droid', manifest: DROID, factory: createDroidAgentRuntime,
        environment: { savedEnvironmentId: 'environment:fixture' },
        account: { service: FACTORY_CLOUD_ACCOUNT, purpose: FACTORY_CLOUD_PURPOSE } },
    { agentId: 'devin', manifest: DEVIN, factory: createDevinCloudRuntime,
        environment: { savedEnvironmentId: 'fixture-org/fixture/repo' },
        account: { service: { pluginId: DEVIN_CLOUD_PLUGIN, localId: DEVIN_CLOUD_ACCOUNT }, purpose: DEVIN_REST_PURPOSE } },
    { agentId: 'codex', manifest: CODEX, factory: createCodexAgentRuntime,
        environment: { savedEnvironmentId: 'fixture' }, account: null },
    { agentId: 'cursor', manifest: CURSOR, factory: createCursorAgentRuntime,
        environment: { savedEnvironmentId: 'fixture' }, account: null },
] as const;

async function prepareCloudOpen(
    { agentId, manifest: shippedManifest, factory, environment, account }: typeof cloudAgents[number],
    permissionMode: 'default' | 'yolo',
    configurationContract: 'shipped' | 'missing updater' | 'configuration omitted' = 'shipped',
) {
        const declaration = configurationContract !== 'configuration omitted' ? shippedManifest : {
            ...shippedManifest,
            contributes: { ...shippedManifest.contributes, agents: shippedManifest.contributes.agents.map(agent => {
                if (agent.id !== agentId || !('primary' in agent) || agent.primary !== 'sessions') return agent;
                const { configuration: _configuration, ...sessions } = agent.capabilities.sessions;
                return { ...agent, capabilities: { ...agent.capabilities, sessions } };
            }) },
        };
        const admittedManifest = ingestPluginManifestV2(declaration);
        if (!admittedManifest.ok) throw new Error('Expected the shipped manifest to be admitted');
        const { manifest } = admittedManifest;
        const definition = manifest.contributes.agents?.find(agent => agent.id === agentId);
        if (!definition) throw new Error('Expected the published Agent declaration');
        const shippedRuntime = await factory({
            agent: { id: agentId }, plugin: { id: manifest.id, version: manifest.version }, signal: new AbortController().signal,
        });
        const sessions = shippedRuntime.sessions;
        if (!sessions) throw new Error('Expected the shipped runtime to open a Session');
        const descriptor = sessions.resolveCloudSourceDescriptor?.({ kind: 'environment', selection: environment });
        if (!descriptor) throw new Error('Expected the vendor Cloud descriptor');
        // The separate ABI control represents an external Cloud plugin with no updater.
        const runtime = configurationContract === 'shipped' ? shippedRuntime : {
            ...shippedRuntime, sessions: { ...sessions, async open(...args: Parameters<typeof sessions.open>) {
                const { updateConfiguration: _updateConfiguration, ...session } = await sessions.open(...args);
                return session;
            } },
        };
        const sessionConnectedAccounts = (account ? [{
            purpose: account.purpose, account: { service: account.service, accountId: 'fixture-account' },
        }] : []) satisfies AgentSessionOpenRequest['connectedAccounts'];
        const credentials = { token: 'fixture', encryption: null } as const;
        const directory = '/tmp/fixed-cloud-open';
        const services = createUnavailablePluginServices();
        const vendorRequest = vi.fn(services.http.request);
        const spawn = vi.fn(services.exec.spawn);
        const session = createNativeSessionClientTestPort(`fixed-cloud-${agentId}-${permissionMode}`);
        const { agent, backend } = createExternalContributionFixtures(agentId);
        const binding = buildPluginSessionBindingInput({ credentials, directory, permissionMode,
            resolveLateEnvironment: async () => ({ environmentVariables: {}, unsetEnvironmentVariables: [],
                sensitiveEnvironmentVariableNames: [], sessionConnectedAccounts }),
        });
        const plan = await createNativeAgentRuntimeSessionPlanFixture({
            agent: { ...agent, provenance: 'first_party', source: { kind: 'bundled' }, pluginId: manifest.id,
                richDefinition: { provenance: 'first_party', definition } },
            backend: { ...backend, provenance: 'first_party', source: { kind: 'bundled' }, pluginId: manifest.id },
            lease: { ...createLease(agentId), pluginId: manifest.id, pluginVersion: manifest.version },
            runtime,
            createSessionHostServiceOwners,
            createInvocationServices: async () => ({ ...services, http: { ...services.http, request: vendorRequest },
                exec: { ...services.exec, spawn, readEnvironment: () => ({}) }, connectedAccounts: { ...services.connectedAccounts,
                    // An Agent without a selected Account uses the sign-in its Machine already has.
                    ...(account ? {} : { async resolveSelection() { return { credentialSource: 'machineLogin' as const }; } }),
                    async materialize() { return { kind: 'httpHeaders', headers: { authorization: 'Bearer fixture' },
                        facts: { organizationId: 'fixture-org' } }; },
                },
            }),
            sessionInput: { ...binding, bootstrap: { ...binding.bootstrap, runtimeDescriptorV1: descriptor } },
        });
        const open = () => plan.config.createSessionRuntime({
            directory, metadata: { ...session.getMetadataSnapshot(), runtimeDescriptorV1: descriptor,
                sessionDirectoryV1: { v: 1, kind: 'managed' }, permissionMode }, machineId: 'fixture-machine',
            session, transcriptSession: session, messageBuffer: {}, mcpServers: {}, permissionHandler: {},
            getPermissionMode: () => permissionMode, setThinking() {}, memoryRecallGuidanceEnabled: false,
        } as never);
        return { open, vendorRequest, spawn };
}

it.each(cloudAgents.flatMap(agent => (['default', 'yolo'] as const).map(permissionMode => ({ agent, agentId: agent.agentId, permissionMode }))))(
    'opens shipped $agentId Cloud on $permissionMode and acknowledges an unchanged permission',
    async ({ agent, permissionMode }) => {
        const { open, vendorRequest, spawn } = await prepareCloudOpen(agent, permissionMode);
        const created = await open();
        try {
            await expect(created.operations.updateSessionRuntimeConfig({ permissionMode })).resolves.toMatchObject({ status: 'applied' });
            await expect(created.operations.updateSessionRuntimeConfig({ permissionMode: permissionMode === 'default' ? 'yolo' : 'default' }))
                .resolves.toMatchObject({ status: 'unsupported', diagnostic: { code: 'cloud_permission_policy_unsupported' } });
            expect(vendorRequest).not.toHaveBeenCalled();
            expect(spawn).not.toHaveBeenCalled();
        } finally {
            await created.operations.resetOrDisposeRuntime('runtime_recovery');
        }
    },
);

it('opens an otherwise admissible Cloud runtime without an updater if the admitted manifest omits configuration', async () => {
    const { open, vendorRequest, spawn } = await prepareCloudOpen(cloudAgents[0], 'yolo', 'configuration omitted');
    const created = await open();
    try {
        // The open already applied this permission; without an updater nothing else can change.
        await expect(created.operations.updateSessionRuntimeConfig({ permissionMode: 'yolo' })).resolves
            .toMatchObject({ status: 'applied' });
        await expect(created.operations.updateSessionRuntimeConfig({ permissionMode: 'default' })).resolves
            .toMatchObject({ status: 'unsupported', reason: 'native_agent_configuration_unsupported' });
        expect(vendorRequest).not.toHaveBeenCalled();
        expect(spawn).not.toHaveBeenCalled();
    } finally {
        await created.operations.resetOrDisposeRuntime('runtime_recovery');
    }
});

it('reports a mismatch at Cloud open when the admitted manifest declares configuration but the updater is missing', async () => {
    const { open, vendorRequest, spawn } = await prepareCloudOpen(cloudAgents[0], 'yolo', 'missing updater');
    await expect(open()).rejects.toMatchObject({ code: 'agent_session_configuration_contract_mismatch' });
    expect(vendorRequest).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
});
