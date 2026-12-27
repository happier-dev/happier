import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { AccountSettingsSchema, DEFAULT_PROVIDER_SETTINGS_V1, ProviderSettingsV1Schema } from '@happier-dev/protocol';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { selectProviderConnectionForActionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import type { AgentConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';

import { createAcpExecutionRunRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { createPublicAcpExecutionRunConversation } from '@/agent/acp/runtime/publicSession/createPublicAcpSession';
import { prepareExecutionRunProviderLaunch } from '@/agent/runtime/bridges/executionRun/runtime/providerLaunch';
import { prepareExecutionRunRuntimeProviderLaunch } from '@/agent/runtime/bridges/executionRun/runtime/providerPreparation';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import type { PluginExecSpawnRequest } from "@happier-dev/plugin-sdk/exec";
import { createStableRunnerPluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { readLeasedAgentProviderBindingAdapter } from '@/plugins/runtime/providerBindings/adapter';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { resolveProviderConnectionForMachine } from '@/providers/registry/resolve';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createClaudeAgentRuntime } from '../../../../../packages/plugins/claude/src/agent/runtime/factory';
import { createCodeBuddyAgentRuntime } from '../../../../../packages/plugins/codebuddy/src/agent/runtime/factory';
import { createGeminiAgentRuntime } from '../../../../../packages/plugins/gemini/src/agent/runtime/factory';
import { createKiloAgentRuntime } from '../../../../../packages/plugins/kilo/src/agent/runtime/factory';
import { createOpenCodeAgentRuntime } from '../../../../../packages/plugins/opencode/src/agent/runtime/nativeRuntime';
import { createCopilotAgentRuntime } from '../../../../../packages/plugins/copilot/src/agent/runtime/factory';
import { withSelectedProvider } from '@/daemon/providers/lentProvider';
import { createExecutionRunNativeOperationOwner } from './executionRunNativeOperation';

const openAiCredential = { protocol: 'openai-chat', name: 'authorization', format: 'bearer' } as const;

const providers = [
    { agentId: 'claude', factory: createClaudeAgentRuntime, credentialKey: 'ANTHROPIC_AUTH_TOKEN',
        credential: { protocol: 'anthropic', name: 'authorization', format: 'bearer' } },
    { agentId: 'codebuddy', factory: createCodeBuddyAgentRuntime, credentialKey: 'ACC_PRODUCT_CONFIG_V3', credential: openAiCredential },
    { agentId: 'copilot', factory: createCopilotAgentRuntime, credentialKey: 'COPILOT_PROVIDER_BEARER_TOKEN', credential: openAiCredential },
    { agentId: 'gemini', factory: createGeminiAgentRuntime, credentialKey: 'GEMINI_API_KEY',
        credential: { protocol: 'gemini', name: 'x-goog-api-key', format: 'raw' } },
    { agentId: 'kilo', factory: createKiloAgentRuntime, credentialKey: 'HAPPIER_KILO_PROVIDER_API_KEY', credential: openAiCredential },
    { agentId: 'opencode', factory: createOpenCodeAgentRuntime, credentialKey: 'HAPPIER_OPENCODE_PROVIDER_API_KEY', credential: openAiCredential },
] as const;

it.each(providers.flatMap(provider => (['detached', 'session_owned'] as const).map(scope => ({ ...provider, scope }))))(
    'admits $agentId with its own Provider in a $scope Run', async ({ agentId, factory, credential, credentialKey, scope }) => {
        const pluginId = `happier.agent.${agentId}`;
        const agentTargetKey = `agent:${pluginId}/${agentId}`;
        const providerPluginId = 'test.run-environment';
        const contributionKey = `${providerPluginId}/models`;
        const connectionId = 'pc_run_environment';
        const baseUrl = 'http://127.0.0.1:39141/v1';
        const modelId = 'selected-model';
        const machineId = 'fixture-machine';
        const runId = 'own-provider-run';
        const keyRef = formatSharedSavedSecretRefV1('synthetic-provider-key');
        const selectedKey = 'fixture-selected-key';
        const signal = new AbortController().signal;
        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            plugins: [{ manifest: createPluginManifestV2Fixture({ id: providerPluginId, contributes: { providers: [{
                v: 1, id: 'models', name: 'Test models', kind: 'local',
                endpointTemplates: [{ id: 'chat', protocol: credential.protocol, localUrlCandidates: [baseUrl],
                    capabilities: { streaming: 'supported', toolRoundTrips: 'supported', reasoningControls: 'supported', statefulResponses: 'supported' } }],
                credential: { kind: 'apiKey', slotId: 'apiKey', required: true,
                    transports: [{ id: 'auth', protocols: [credential.protocol], uses: ['runtime'],
                        destination: { kind: 'httpHeader', name: credential.name, format: credential.format } }] },
                catalog: { source: 'static', manualModelPolicy: 'catalog-only', staticModels: [{ id: modelId, name: 'Selected model' }] },
                compatibilityOverrides: [{ agentTargetKey, protocol: credential.protocol, status: 'verified', reason: 'Fixture Provider',
                    evidence: { sourceUrls: ['https://example.test/contract'], verifiedAt: '2026-10-09', testIds: ['own-provider-run'] } }],
            }] } }), files: { 'daemon.mjs': 'export function activate() {}' } }],
            runtimeOptions: { pluginIds: [pluginId, providerPluginId] },
        });
        try {
            await fixture.registry.activateContributionsOnDemand([{ pluginId, localId: agentId, family: 'agents' }]);
            const adapter = readLeasedAgentProviderBindingAdapter({ lease: fixture.lease, agentId });
            if (!adapter) throw new Error('Missing admitted Agent Provider contribution');
            const settings = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
                connections: [{ v: 1, id: connectionId, source: { kind: 'contribution', contributionKey },
                    role: 'default', displayName: 'Test models', displayNameMode: 'automatic', revision: 1, createdAt: 1, updatedAt: 1 }],
                secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: keyRef } } },
            });
            const resolved = resolveProviderConnectionForMachine({ connectionId, machineId, providerSettings: settings,
                registry: fixture.registry.contributes, dnsEvidenceByEndpointUrl: new Map() });
            if (resolved.status !== 'resolved') throw new Error(`Fixture Provider did not resolve: ${JSON.stringify(resolved)}`);
            const granted = ProviderSettingsV1Schema.parse({ ...settings, machineGrants: [{ v: 1, connectionId, machineId, confirmedAt: 1,
                endpointSetFingerprint: resolved.record.endpointSetFingerprint,
                connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint }] });
            const accountId = 'run-requester';
            const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`, encryption: null };
            const snapshot: ActiveAccountSettingsSnapshot = {
                source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
                scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token),
                providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(granted).catalog },
            };
            const selected = selectProviderConnectionForActionV1({ snapshot: snapshot.providerConnectionsCatalog!, connectionId, machineId });
            if (!selected.ok) throw new Error('Expected the requester-selected connection');
            const broughtProvider = { ...selected.selectedProviderConnection, credentials: [{ ref: keyRef, value: selectedKey }] };
            const operation = createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
                serverHttpBaseUrl: 'http://127.0.0.1:39142', isCurrent: async () => true });
            const prepare = { agentId, runId, machineId, happyHomeDir: fixture.happyHomeDir,
                runtimeRegistryLease: fixture.lease, signal, backendTarget: { kind: 'builtInAgent' as const, agentId },
                selection: { agentTargetKey, providerConnectionId: connectionId, modelId } };
            const launch = await prepareExecutionRunRuntimeProviderLaunch({ ...prepare, scope,
                resolveProvidersFeatureEnabled: () => true,
                resolveAccountSettingsSnapshot: Object.assign(async () => snapshot, { readOperationContext: () => operation }),
                broughtProvider,
                ...(scope === 'session_owned' ? { providerLaunch: { prepareLaunch: () => prepareExecutionRunProviderLaunch({
                    ...prepare, featureEnabled: true, accountSettingsSnapshot: snapshot,
                    savedSecretOperationContext: withSelectedProvider(operation, broughtProvider),
                }) } } : {}),
            });
            const owner = createExecutionRunNativeOperationOwner({ ingress: { signal },
                agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
                resolveRequesterIdentity: async () => ({ kind: 'isolated', separationRequired: false, accountAutomation: true,
                    requester: { serverId: 'home', accountId, machineId, installationId: 'installation' } }),
                providerEnvironmentKeys: adapter.support.authIsolation.ownedEnvKeys,
                ...(scope === 'session_owned' ? { sessionAccountId: accountId } : {}),
                providerLaunch: { agentId, read: async () => ({ ...launch, providerAccountId: accountId }) },
                machine: { readMemberFolderOwner: async () => { throw new Error('Unexpected member folder lookup'); },
                    prepareNativeOperation: async () => { throw new Error('Unexpected OS preparation'); } },
            });
            const placed = new Error('Stop before starting the native Agent process');
            const home = join(fixture.happyHomeDir, 'empty-home');
            let authorization: Promise<void> | undefined;
            function authorizeNativeLaunch(nativeLaunch: Pick<PluginExecSpawnRequest, 'env' | 'hostPolicyEnvKeys' | 'requiredFiles'>): Promise<never> {
                authorization = (async () => {
                    expect(nativeLaunch.env?.[credentialKey]).toContain(selectedKey);
                    if (agentId === 'copilot') {
                        const path = nativeLaunch.env?.COPILOT_PROVIDERS_CONFIG;
                        expect(launch.environment.COPILOT_PROVIDERS_CONFIG).toBeUndefined();
                        if (!path) throw new Error('Expected the private Copilot registry path');
                        expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ providers: [], models: [] });
                    }
                    const native = await owner.prepareNativeOperation(fixture.happyHomeDir, signal, runId, nativeLaunch);
                    expect(native?.workingDirectory).toBe(fixture.happyHomeDir);
                    if (agentId === 'copilot') expect(nativeLaunch.requiredFiles).toContain(nativeLaunch.env?.COPILOT_PROVIDERS_CONFIG);
                })();
                return authorization.then(() => { throw placed; });
            }
            const exec = createStableRunnerPluginExecService({ signal, isOccurrenceCurrent: () => true,
                inheritedEnvironment: { HOME: home, USERPROFILE: home },
                agentCli: { checkReadiness: async () => ({ launchable: [] }) },
                resolveSystemTool: async ({ toolId }) => ({
                    result: { executable: { kind: 'systemTool', id: toolId }, executablePath: process.execPath },
                    resolutionId: toolId,
                    launch: { command: process.execPath },
                }),
                resolveExecutable: async () => ({ command: process.execPath }),
                async authorizeLaunch(request, options) {
                    if (!options?.agentNativeLaunch) throw new Error('Expected a native Agent launch');
                    return await authorizeNativeLaunch(request);
                },
                authorizeResolvedAgentNativeLaunch: authorizeNativeLaunch,
            });
            const runtime = await factory({ plugin: { id: pluginId, version: '0.0.0' }, agent: { id: agentId }, signal });
            const unavailable = createUnavailablePluginServices();
            const warnings: string[] = [];
            const services = {
                ...unavailable,
                exec,
                logger: { debug() {}, info() {}, warn(message: string) { warnings.push(message); }, error() {}, diagnostic() {} },
                settings: { ...unavailable.settings, forScope: scope => ({
                    ...unavailable.settings.forScope(scope),
                    get: async () => null,
                    snapshot: async () => ({ scope, revision: '1', values: {} }),
                }) } satisfies typeof unavailable.settings,
                connectedAccounts: { ...unavailable.connectedAccounts, getBinding: async () => null },
            };
            const context = createAcpExecutionRunRuntimeContextFixture({ pluginId, agentId, executionRunId: runId,
                directory: fixture.happyHomeDir, signal, services, protocols: { acp: {
                    async open() { throw new Error('Expected a Run conversation'); },
                    openExecutionRunConversationV1: (request, options) => createPublicAcpExecutionRunConversation(request, options, {
                        pluginId, agentId, signal, isCurrent: () => true, exec, executionRunId: runId,
                        systemTools: { resolve: async ({ toolId }) => ({ toolId, launch: { kind: 'binary', executablePath: process.execPath } }) },
                        interactions: { async request() { throw new Error('Unexpected interaction'); } },
                        media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
                        models: { bind() { throw new Error('Expected to stop before starting the process'); } },
                        modes: { bind() { throw new Error('Expected to stop before starting the process'); } },
                    }),
                } },
            });
            try {
                const at = { updatedAtMs: 1 };
                const open: AgentConversationOpener | undefined = runtime.sessions?.open;
                if (!open) throw new Error('Expected a real Agent conversation opener');
                const input = { text: 'Complete the task.' };
                const opened = open({ kind: 'create', runId, cwd: fixture.happyHomeDir, input,
                    profile: { pluginId, localId: agentId }, providerBinding: launch.providerBinding,
                    launchEnvironment: { values: { ...launch.environment, HOME: home, USERPROFILE: home }, unset: launch.unsetEnvKeys },
                    configuration: { model: { ...at, value: modelId }, mode: { ...at, value: null },
                        permissionIntent: { ...at, value: 'default' },
                        options: agentId === 'opencode' ? { opencodeBackendMode: { ...at, value: 'acp' } } : {} },
                }, context.context);
                if (agentId === 'claude') {
                    const conversation = await opened;
                    try {
                        const submission = await conversation.send({ input, inputIds: ['input'], delivery: { kind: 'newTurn', turnId: 'turn' } });
                        expect(authorization, JSON.stringify({ submission, warnings })).toBeDefined();
                    } finally {
                        await conversation.dispose();
                    }
                } else {
                    await expect(opened).rejects.toBe(placed);
                }
                expect(authorization).toBeDefined();
                await authorization;
            } finally {
                await context.dispose();
                await owner.disposeNativeOperation();
                await launch.cleanupOnExit?.();
            }
        } finally { await fixture.dispose(); }
    }, 60_000,
);
