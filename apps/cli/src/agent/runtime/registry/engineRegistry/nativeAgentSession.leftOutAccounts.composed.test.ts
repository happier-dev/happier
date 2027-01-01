import { expect, it } from 'vitest';
import type { AgentSessionOpenRequest, AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE, OPENAI_CONNECTED_ACCOUNT_SERVICE, OPENAI_SELECTED_API_KEY_ENV } from '@happier-dev/plugin-sdk/connected-accounts';
import { SessionProviderBindingMetadataV1Schema, type SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers';
import type { SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import type { ResolvedAgentContribution, ResolvedCatalogEntry } from '@/plugins/projection/registry/types';
import { prepareCodeBuddyConnectedAccount } from '../../../../../../../packages/plugins/codebuddy/src/agent/runtime/connectedAccounts';
import { PLUGIN_MANIFEST as CODEBUDDY_MANIFEST } from '../../../../../../../packages/plugins/codebuddy/src/manifest';
import { CODEX_KEY_ENVIRONMENT_USES, prepareCodexConnectedAccountKeyRequest } from '../../../../../../../packages/plugins/codex/src/agent/runtime/connectedAccountKeys';
import { PLUGIN_MANIFEST as CODEX_MANIFEST } from '../../../../../../../packages/plugins/codex/src/manifest';
import {
    createExternalContributionFixtures, createLease, createNativeAgentRuntimeSessionPlanFixture,
    createNativeSessionClientTestPort, createSessionHostServiceOwners,
} from './nativeAgentSession.composed.testkit';

const agentId = 'acme-account-to-provider';
const agentTargetKey = `backend:${agentId}`;
const providerConnectionId = ProviderConnectionIdSchema.parse('pc_gateway');
const accountKey = 'synthetic-account-key';
const openAi = { service: OPENAI_CONNECTED_ACCOUNT_SERVICE, accountId: 'work' };
const github = { service: GITHUB_CONNECTED_ACCOUNT_SERVICE, accountId: 'octocat' };

function providerHandoff(manifest: typeof CODEX_MANIFEST | typeof CODEBUDDY_MANIFEST) {
    const requirements = manifest.contributes.agents[0]!.providerRequirements;
    if (!requirements) throw new Error('Expected the Agent to accept Providers');
    return { v: 1 as const, materialization: { v: 1 as const, kind: 'spawnEnv' as const },
        sessionBindingMetadata: SessionProviderBindingMetadataV1Schema.parse({
            v: 1, connectionId: providerConnectionId, connectionRevision: 1, contributionKey: null, protocol: 'openai-responses',
            materialization: 'spawnEnv', model: { id: 'gateway-model', name: 'gateway-model' },
            compatibilityFingerprint: 'fixture-compatibility', bindingSecurityFingerprint: 'fixture-security',
            displaySnapshot: { providerName: 'Gateway', connectionName: 'Gateway', connectionRole: 'named', connectionDisplayNameMode: 'automatic' },
            runtimeBindingBasis: { v: 1, agentTargetKey, connectionId: providerConnectionId, contributionKey: null,
                deployment: { kind: 'external' }, runtimeCredentialTransport: null, adapterVersion: 1, prepared: { v: 1, materialization: 'spawnEnv' },
                endpoint: { endpointTemplateId: 'api', normalizedUrl: 'https://gateway.example/v1', protocol: 'openai-responses', publicHeaders: {} },
                credentialAuthorization: { connectionSecurityFingerprint: 'fixture-security', grantFingerprint: 'fixture-grant',
                    selectedSecretBindingId: null, selectedSecretRecordFingerprint: null },
                // The Agent's own declaration says which accounts its Provider replaces.
                agentSupport: { acceptsProtocols: ['openai-responses'], required: {},
                    credentialSupport: { supportsNoAuth: true, apiKeyTransports: [] }, authIsolation: requirements.authIsolation,
                    materialization: 'spawnEnv', applyPolicy: 'restart_session', supportsFreeformModelIds: true } },
        }) };
}

/** Opens on the account, changes to the Provider and back, as a running Session does. */
async function openAccountProviderAccount(input: Readonly<{
    manifest: typeof CODEX_MANIFEST | typeof CODEBUDDY_MANIFEST;
    teamModel?: true;
    /** What the Agent does with its request and accounts before it starts. */
    prepare: (request: AgentSessionOpenRequest, services: PluginServices) => Promise<unknown>;
}>) {
    const contributions = createExternalContributionFixtures(agentId);
    const agent: ResolvedAgentContribution = { ...contributions.agent,
        // The launch declaration is what the projected catalog keeps of the Agent's registration.
        catalogEntry: { id: agentId, cliSubcommand: agentId, connectedAccountEnvironmentUses: CODEX_KEY_ENVIRONMENT_USES } as unknown as ResolvedCatalogEntry };
    if (input.teamModel) {
        Object.assign(agent, { richDefinition: { ...contributions.agent.richDefinition, definition: {
            ...contributions.agent.richDefinition.definition, providerRequirements: input.manifest.contributes.agents[0]!.providerRequirements,
        } } });
    }
    const opened: unknown[] = [];
    const requests: AgentSessionOpenRequest[] = [];
    const nativeSession: AgentSessionRuntime = { send: async () => ({ status: 'admitted' }), watch: () => ({ dispose() {} }), dispose: async () => undefined };
    const unavailable = createUnavailablePluginServices();
    const selection = { agentTargetKey, providerConnectionId: null, modelId: 'default' };
    const plan = await createNativeAgentRuntimeSessionPlanFixture({
        backend: contributions.backend, agent, lease: createLease(agentId),
        createSessionHostServiceOwners: () => createSessionHostServiceOwners(),
        // The daemon answers for the start's accounts for as long as the Session runs.
        createInvocationServices: async () => ({ ...unavailable, connectedAccounts: { ...unavailable.connectedAccounts,
            getBinding: async purpose => purpose === 'openai-api-key'
                ? { purpose, service: openAi.service, account: openAi, target: { kind: 'account', displayName: 'Work' } } : null,
            materialize: async () => ({ kind: 'environment', env: { [OPENAI_SELECTED_API_KEY_ENV]: accountKey } }),
        } }),
        prepareProviderBindingReplacement: async () => ({ handoff: providerHandoff(input.manifest),
            environmentOverlay: [{ name: 'GATEWAY_KEY', value: 'synthetic-gateway-key', source: 'provider' }],
            additionalRedactionValues: [], cleanup: async () => undefined }),
        prepareTeamCredentialProviderBinding: async ({ resourceId, expectedResourceRevision, modelId }) => ({
            providerBinding: {
                source: { kind: 'team_resource', resourceId, resourceRevision: expectedResourceRevision },
                upstream: { protocol: 'openai-responses', normalizedUrl: 'https://gateway.example/v1', credential: 'apiKey' },
                model: { id: modelId, name: modelId },
                materialization: { v: 1, kind: 'spawnEnv' },
            },
            environmentOverlay: [{ name: 'GATEWAY_KEY', value: 'synthetic-team-key', source: 'provider' }],
            additionalRedactionValues: [], cleanup() {},
        }),
        runtime: { sessions: { open: async (request, context) => {
            requests.push(request);
            opened.push(await input.prepare(request, context.services));
            return nativeSession;
        } } },
        sessionInput: buildPluginSessionBindingInput({
            credentials: { token: 'synthetic', encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) } },
            directory: '/tmp/account-to-provider', backendTarget: { kind: 'backend', backendId: agentId },
            modelSelection: { v: 1, updatedAt: 1, ref: selection },
            resolveLateEnvironment: async () => ({ environmentVariables: { [OPENAI_SELECTED_API_KEY_ENV]: accountKey, KEPT: 'yes' },
                unsetEnvironmentVariables: [], sensitiveEnvironmentVariableNames: [],
                sessionConnectedAccounts: [{ purpose: 'openai-api-key', account: openAi }, { purpose: 'github', account: github }] }),
        }),
    });
    let acceptedTeamBinding: SessionTeamCredentialBindingIntentV1 | null = null;
    const session = createNativeSessionClientTestPort('account-to-provider', {
        getAcceptedTeamCredentialBinding: () => acceptedTeamBinding,
    });
    const created = await plan.config.createSessionRuntime({
        directory: '/tmp/account-to-provider', metadata: {}, machineId: 'machine', session, transcriptSession: {}, messageBuffer: {},
        mcpServers: {}, permissionHandler: {}, getPermissionMode: () => 'default', setThinking: () => undefined, memoryRecallGuidanceEnabled: false,
    } as never);
    let chosen: SessionModelSelection = { v: 1, updatedAt: 1, ref: selection };
    created.operations.setRuntimeReplacementLifecycle?.({ beforeReplacement: async () => undefined,
        readPersonalModelSelection: () => chosen, onSuccessorBound: () => undefined, onSuccessorUsable: async () => undefined });
    try {
        if (input.teamModel) {
            acceptedTeamBinding = {
                v: 1, slot: { kind: 'provider_model' }, resourceId: 'team-route', expectedResourceRevision: 1,
                deliveryMode: 'direct', teamId: 'team', providerModelSelection: { agentTargetKey, modelId: 'gateway-model' },
            };
            chosen = { v: 2, updatedAt: chosen.updatedAt + 1, ref: { source: 'team_resource', resourceId: 'team-route',
                expectedResourceRevision: 1, deliveryMode: 'direct', agentTargetKey, modelId: 'gateway-model', teamId: 'team' } };
            await created.operations.resetOrDisposeRuntime('runtime_recovery', { kind: 'create' });
            acceptedTeamBinding = null;
        }
        const rest = input.teamModel ? [selection] : [{ agentTargetKey, providerConnectionId, modelId: 'gateway-model' }, selection];
        for (const ref of rest) {
            chosen = { v: 1, updatedAt: chosen.updatedAt + 1, ref };
            await created.operations.resetOrDisposeRuntime('runtime_recovery', { kind: 'create' });
        }
    } finally { await created.operations.resetOrDisposeRuntime(); }
    return { requests, opened };
}

const purposes = (request?: AgentSessionOpenRequest) => request?.connectedAccounts?.map(selection => selection.purpose);

it('leaves the OpenAI key account of a running Codex Session out while a Provider is chosen, and brings it back', async () => {
    const { requests, opened } = await openAccountProviderAccount({ manifest: CODEX_MANIFEST,
        prepare: async request => prepareCodexConnectedAccountKeyRequest(request).launchEnvironment?.values });
    expect(requests.map(purposes)).toEqual([['openai-api-key', 'github'], ['github'], ['openai-api-key', 'github']]);
    expect(requests.map(request => request.providerBinding?.connectionId ?? null)).toEqual([null, providerConnectionId, null]);
    expect(requests[1]!.launchEnvironment?.values).toMatchObject({ KEPT: 'yes', GATEWAY_KEY: 'synthetic-gateway-key' });
    expect(opened.map(values => JSON.stringify(values).includes(accountKey))).toEqual([true, false, true]);
});

it('opens Codex with the accepted Team Provider and keeps its other connected accounts', async () => {
    const { requests, opened } = await openAccountProviderAccount({ manifest: CODEX_MANIFEST, teamModel: true,
        prepare: async (request, services) => ({
            values: prepareCodexConnectedAccountKeyRequest(request).launchEnvironment?.values,
            openAi: await services.connectedAccounts.getBinding('openai-api-key'),
        }),
    });
    expect(requests.map(purposes)).toEqual([['openai-api-key', 'github'], ['github'], ['openai-api-key', 'github']]);
    expect(requests[1]!.providerBinding?.source).toMatchObject({ kind: 'team_resource', resourceId: 'team-route' });
    expect(opened[1]).toMatchObject({ values: { KEPT: 'yes', GATEWAY_KEY: 'synthetic-team-key' }, openAi: null });
    expect(opened.map(view => JSON.stringify(view).includes(accountKey))).toEqual([true, false, true]);
});

it('answers a running CodeBuddy without the account its Provider replaces, and with it again afterwards', async () => {
    const { opened } = await openAccountProviderAccount({ manifest: CODEBUDDY_MANIFEST,
        prepare: async (request, services) => {
            const launch = await prepareCodeBuddyConnectedAccount({ modelId: 'model', providerBinding: request.providerBinding }, { services });
            launch?.dispose();
            return launch ? 'account' : 'no account';
        } });
    expect(opened).toEqual(['account', 'no account', 'account']);
});
