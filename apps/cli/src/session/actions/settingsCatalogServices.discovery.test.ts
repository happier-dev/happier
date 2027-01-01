import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { AccountSettingsV2UpdateRequestSchema, ExecutionRunStartRequestSchema,
    type AccountSettingsStoredContentEnvelope, type SessionModelRef } from '@happier-dev/protocol';
import { executeScmDiffSummaryAction } from '@/scm/actions/executeScmDiffSummaryAction';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { resolveExecutionRunIntentProfile } from '@/agent/executionRuns/profiles/intentRegistry';
import type { ExecutionRunProfileStartParams } from '@/agent/executionRuns/profiles/ExecutionRunIntentProfile';
import { refreshActiveAccountSettingsFromServer } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { reloadConfiguration } from '@/configuration';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { readFileSync, rmSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { createTempDirSync, removeTempDirSync } from '@/testkit/fs/tempDir';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { writeTextFileSync } from '@/testkit/fs/fileHelpers';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { accountSettingsParse, isBackendTargetDisabledByAccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import { SCM_DIFF_SUMMARY_SETTING_KEYS, ScmDiffSummaryModelCatalogObservationV1Schema, resolveScmDiffSummaryDefaultModelProfile } from '@happier-dev/protocol/actions/settings/scmDiffSummarySettings';
import type { ScmDiffSummaryModelSelector } from '@happier-dev/protocol/scm/diffSummary';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resetAgentModelsProbeCacheForTests } from '@/capabilities/probes/agentModelsProbe';
import { getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot, clearActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, isCustomAcpAgentContributionIdentityV1, listAgentExecutionTargetsV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, emptyConnectedAccountCatalogRecordV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { NO_TEAM_CAPABILITIES_V1, resolveTeamAdmissionProjectionV1, TeamsPageV1Schema } from '@happier-dev/protocol/teams';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceCatalogEntryV1Schema,
    TeamCredentialResourceDiscoverInputV1Schema, TeamCredentialResourceDiscoveryPageV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { ProviderBrokerApplicationBindingV1Schema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { DaemonProviderModelProjectionRequestV1Schema, DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';

// This fixture activates the real native plugins. Load their source modules
// during collection so Vite's cold compilation is outside runtime admission.
import '@happier-dev/plugins-codex';
import '@happier-dev/plugins-claude';
import { withSessionLaunchCredentialReadiness } from '@/session/services/sessionLaunchCredentialReadiness';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import '@happier-dev/plugins-custom-acp';
import '@happier-dev/plugins-cliproxyapi';

const contributorModelId = 'meta/muse-spark-1.3-contributor';
const codexTargetKey = 'agent:happier.agent.codex/codex';
const contributorBinding = { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
    source: 'connected' as const, selection: 'profile' as const, profileId: 'contributor-profile',
} } };

async function createNativeCatalog() {
        const home = createTempDirSync('summary-native-discovery-');
        const modelFile = join(home, 'models.json');
        const signInFile = join(home, 'signed-in');
        const ownProviderFile = join(home, 'own-provider');
        const modelReadsFile = join(home, 'model-reads');
        writeTextFileSync(signInFile, 'yes');
        writeTextFileSync(modelReadsFile, '0');
        writeTextFileSync(modelFile, JSON.stringify([{ id: 'initial-model', displayName: 'Initial model', isDefault: true }]));
        const script = writeAcpTestAgentScript({ dir: home, fileName: 'native-catalog.cjs', source: `
            if (process.argv[2] === 'login') process.exit(require('node:fs').readFileSync(${JSON.stringify(signInFile)}, 'utf8') === 'yes' ? 0 : 1);
            if (process.argv[2] === '--version') { console.log('codex-cli 1.0.0'); process.exit(0); }
            let buffer = '';
            process.stdin.on('data', chunk => {
                buffer += chunk.toString(); const lines = buffer.split('\\n'); buffer = lines.pop() || '';
                for (const line of lines) {
                    if (!line.trim()) continue;
                    const request = JSON.parse(line);
                    if (request.id === undefined) continue;
                    if (request.method === 'model/list') {
                        const fs = require('node:fs');
                        fs.writeFileSync(${JSON.stringify(modelReadsFile)}, String(Number(fs.readFileSync(${JSON.stringify(modelReadsFile)}, 'utf8')) + 1));
                    }
                    const result = request.method === 'model/list'
                        ? { data: JSON.parse(require('node:fs').readFileSync(${JSON.stringify(modelFile)}, 'utf8')) }
                        : request.method === 'collaborationMode/list' ? { data: [] }
                        : request.method === 'account/read' ? { requiresOpenaiAuth: !require('node:fs').existsSync(${JSON.stringify(ownProviderFile)}) } : {};
                    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
                }
            });
        ` });
        const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
        const executable = writeExecutableShimSync({ dir: home, fileName: process.platform === 'win32' ? 'codex.cmd' : 'codex',
            contents: process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
                : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n` });
        for (const key of ['HOME', 'USERPROFILE', 'HAPPIER_HOME_DIR']) vi.stubEnv(key, home);
        reloadConfiguration();
        vi.stubEnv('HAPPIER_CODEX_PATH', executable);
        const claudeExecutable = writeExecutableShimSync({ dir: home, fileName: process.platform === 'win32' ? 'claude.cmd' : 'claude',
            contents: process.platform === 'win32'
                ? '@echo off\r\nif defined ANTHROPIC_API_KEY (echo {"loggedIn":true}& exit /b 0)\r\necho {"loggedIn":false}\r\nexit /b 1\r\n'
                : '#!/bin/sh\nif [ -n "$ANTHROPIC_API_KEY" ]; then printf \'{"loggedIn":true}\'; exit 0; fi\nprintf \'{"loggedIn":false}\'\nexit 1\n' });
        vi.stubEnv('HAPPIER_CLAUDE_PATH', claudeExecutable);
        vi.stubEnv('CLAUDE_CONFIG_DIR', home);
        for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']) vi.stubEnv(key, undefined);
        vi.stubEnv('PATH', `${home}${delimiter}${process.env.PATH ?? ''}`);
        const previous = getActiveAccountSettingsSnapshot();
        let purposeAvailable = true;
        let teamMember = false;
        let teamModelSupportsStructuredOutput = true;
        let personalAvailable = true;
        let contributorAvailable = false;
        let boundModelReads = 0;
        let admitted: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
        const dispose = async () => {
            await admitted?.dispose();
            resetAgentModelsProbeCacheForTests();
            vi.restoreAllMocks();
            if (previous) setActiveAccountSettingsSnapshot(previous); else clearActiveAccountSettingsSnapshot();
            vi.unstubAllEnvs(); reloadConfiguration(); removeTempDirSync(home);
        };
        try {
            admitted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: ['happier.agent.codex', 'happier.agent.claude', 'happier.agent.custom-acp', 'happier.provider.cliproxyapi'],
                // Account persistence is the real external boundary; an empty
                // record lets native plugin Settings resolve without live credentials.
                accountSettingsRecordAdapter: { bindOperation: async () => ({
                    readRecord: async () => ({ status: 'absent' }), writeRecord: async () => ({ status: 'unavailable' }),
                }) },
            } });
            resetAgentModelsProbeCacheForTests();
            expect([...readCurrentContributionRegistry().agentDefinitionsById.values()].some(entry => isCustomAcpAgentContributionIdentityV1(entry.identity)),
                JSON.stringify({ agents: [...readCurrentContributionRegistry().agentDefinitionsById.values()].map(entry => ({ id: entry.id, identity: entry.identity })),
                    diagnostics: admitted.registry.pluginDiagnosticsByPluginId['happier.agent.custom-acp'] })).toBe(true);
            const configuredTargetKey = buildBackendTargetKeyV2(listAgentExecutionTargetsV1(CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, ['missing-configured-agent'])[0]!);
            const rawSettings = { backendEnabledByTargetKey: { ...Object.fromEntries(
                [...readCurrentContributionRegistry().agentDefinitionsById.values()].flatMap(entry => entry.identity
                    ? listAgentExecutionTargetsV1(entry.identity).map(target => [buildBackendTargetKeyV2(target), entry.id === 'codex' || entry.id === 'claude']) : [])),
                [configuredTargetKey]: true } };
            const settings = accountSettingsParse(rawSettings);
            expect(isBackendTargetDisabledByAccountSettings(settings, configuredTargetKey)).toBe(false);
            const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'native-summary-account', tokenEpoch: 0 })).toString('base64url')}.signature`,
                encryption: null, credentialProvenance: 'stored_session' as const };
            const acpCatalog = { status: 'ready' as const, revision: 1, record: AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
                id: 'missing-configured-agent', name: 'missing-configured-agent', title: 'Missing Agent',
                launch: { kind: 'command' as const, command: join(home, 'absent-agent'), args: [] }, env: {},
                capabilities: { supportsLoadSession: false, supportsModes: 'unknown' as const, supportsModels: 'yes' as const,
                    supportsConfigOptions: 'unknown' as const, promptImageSupport: 'no' as const }, createdAt: 1, updatedAt: 1,
            }] }) };
            setActiveAccountSettingsSnapshot({ source: 'network', settings, rawSettings, settingsVersion: 1,
                scopeKey: resolveAccountSettingsScopeKey(credentials), loadedAtMs: 1, settingsSecretsReadKeys: [], acpCatalog });
            let content: AccountSettingsStoredContentEnvelope = { t: 'plain', v: rawSettings };
            let version = 1;
            vi.spyOn(axios, 'post').mockImplementation(async (url, raw) => {
                if (new URL(String(url)).pathname !== '/v2/account/settings') throw new Error('Unexpected Settings write');
                const request = AccountSettingsV2UpdateRequestSchema.parse(raw);
                expect(request.expectedVersion).toBe(version);
                if (!request.content) throw new Error('Expected Settings content');
                content = request.content;
                return { status: 200, data: { success: true, version: ++version } };
            });
            // Exercise the actual CLI factory: it creates invocation Account custody
            // from bootstrap, rather than a test-created operation context.
            vi.spyOn(axios, 'get').mockImplementation(async url => {
                const path = new URL(String(url)).pathname;
                if (path === '/v2/account/settings') return { status: 200, data: { version, content } };
                if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
                    settingsVersion: version, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
                if (path === '/v1/account/profile') return { status: 200, data: AccountProfileSchema.parse({ id: 'native-summary-account',
                    connectedAccountsV4: [
                        ...(personalAvailable ? ['claude-one', 'claude-two'].map(accountId => ({
                            service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId,
                        })) : []),
                        ...(contributorAvailable ? [{ service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'contributor-profile' }] : []),
                    ].map(ref => ({
                        ref,
                        status: 'connected', authenticationModeId: 'oauth', configurationReady: true,
                        configurationRevision: null, kind: 'oauth', revisionSemantics: 'revisioned', credentialRevision: 'csr_' + 'a'.repeat(22),
                    })),
                }) };
                if (path === ACP_CATALOG_ROWS_ROUTE_V1) return { status: 200, data: { status: 'present', revision: 1,
                    content: { t: 'plain', v: acpCatalog.record } } };
                if (path === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`) {
                    if (!purposeAvailable) throw new Error('Fixture Account metadata is unavailable');
                    return { status: 200, data: { status: 'present', revision: 1,
                        content: { t: 'plain', v: emptyConnectedAccountCatalogRecordV1('purposes') } } };
                }
                if (path.startsWith('/v1/account/entity-rows/')) return { status: 200, data: { status: 'absent' } };
                return { status: 404, data: {} };
            });
            const teamsRead = bindHomeDomainActionHttpRequestV1('teams.list', { v: 1, scope: 'member', archived: 'active' });
            const resourcesRead = bindHomeDomainActionHttpRequestV1('teams.credentials.entitled.list', { teamId: 'team' });
            vi.spyOn(axios, 'request').mockImplementation(async request => {
                const path = new URL(String(request.url)).pathname;
                if (path === '/v2/account/settings') {
                    return request.method?.toLowerCase() === 'post'
                        ? axios.post(String(request.url), request.data) : axios.get(String(request.url));
                }
                if (path === teamsRead.path.split('?')[0]) return { status: 200, data: TeamsPageV1Schema.parse({ items: teamMember ? [{
                    id: 'team', name: 'Team', description: null, logo: null, archivedAt: null, recovery: null,
                    policy: { v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed',
                        defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only', authenticationPolicy: null },
                    viewerRole: 'member', capabilities: NO_TEAM_CAPABILITIES_V1,
                    admission: resolveTeamAdmissionProjectionV1(), counts: null,
                }] : [], nextCursor: null }) };
                if (path === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1) {
                    const data = TeamCredentialResourceDiscoverInputV1Schema.parse(request.data);
                    expect(data).toMatchObject({ teamIds: [], includeAccountShares: true, executionMachineId: 'native-model-machine' });
                    return { status: 200, data: TeamCredentialResourceDiscoveryPageV1Schema.parse({
                        resources: [], nextCursor: null, failures: [],
                    }) };
                }
                if (path === resourcesRead.path.split('?')[0]) {
                    const data: unknown = request.data;
                    if (!data || typeof data !== 'object' || !('application' in data) || !('executionMachineId' in data)) throw new Error('Missing credential request body');
                    const application = ProviderBrokerApplicationBindingV1Schema.parse(data.application);
                    expect(data.executionMachineId).toBe('native-model-machine');
                    const resources = teamMember && application.agentTargetKey === 'agent:happier.agent.codex/codex'
                        && application.protocol === 'openai-responses' ? [TeamCredentialResourceCatalogEntryV1Schema.parse({
                            id: 'team-resource', teamId: 'team', resourceRevision: 7,
                            displayName: projectPrivateLabelForRecipientV1({
                                stored: sealPrivateLabelV1({ mode: 'plain', value: 'Shared model',
                                    binding: { entity: 'team_credential_resource', field: 'displayName', id: 'team-resource' } }),
                                recipientAccountId: 'native-summary-account',
                            }),
                            readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
                            directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', connectedServiceSelections: [],
                            sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } },
                            providerModels: [{ selection: { kind: 'team_credential_provider_model', resourceId: 'team-resource',
                                teamId: 'team', expectedResourceRevision: 7, deliveryMode: 'brokered', agentTargetKey: application.agentTargetKey, modelId: 'gpt-5.6-luna' },
                                descriptor: { id: 'gpt-5.6-luna', name: 'Luna',
                                    capabilities: { reasoningControls: 'supported' },
                                    ...(teamModelSupportsStructuredOutput ? {
                                        apiCapabilities: { openaiResponses: { structuredOutput: 'supported' } },
                                    } : {}),
                                    modelOptions: [{ id: PROVIDER_REASONING_EFFORT_OPTION_ID, type: 'select', name: 'Effort',
                                        options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }], currentValue: 'high' }] },
                                sourceRevision: 'source-7', availability: 'available', application,
                                sourceFacts: { endpoint: { id: application.endpointTemplateId, protocol: application.protocol,
                                    capabilities: { streaming: 'supported', toolRoundTrips: 'supported',
                                        statefulResponses: 'supported', reasoningControls: 'supported' } } },
                            }],
                        })] : [];
                    return { status: 200, data: { resources, nextCursor: null } };
                }
                throw new Error(`Unexpected fixture Action request: ${path}`);
            });
            const executor = createCliActionExecutorFromCredentials({ credentials,
                pluginActionExecutionOwner: 'current_process',
                machineActionDirectTargetTransport: { machineId: 'native-model-machine', invoke: async (method, raw) => {
                    if (method !== RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION) throw new Error('Unexpected fixture Machine request');
                    const request = DaemonProviderModelProjectionRequestV1Schema.parse(raw);
                    expect(request).toMatchObject({ machineId: 'native-model-machine', agentTargetKey: codexTargetKey, connectedServices: contributorBinding });
                    boundModelReads++;
                    return DaemonProviderModelProjectionResponseV1Schema.parse({ status: 'success', agentTargetKey: codexTargetKey,
                        groups: [{ connectionId: 'contributor-profile', catalogObserved: true, providerName: 'Fixture', connectionName: 'Contributor',
                            connectionRole: 'named', connectionDisplayNameMode: 'automatic', connectionRevision: 1, modelLoadAction: 'descriptor_absent',
                            authorization: { authorized: true }, manualModelPolicy: 'catalog-only', supportsFreeformModelIds: false,
                            suppressedConnectedServiceIds: [], rows: [{
                                ref: { agentTargetKey: codexTargetKey, providerConnectionId: null, modelId: contributorModelId },
                                descriptor: { id: contributorModelId, name: 'Contributor', capabilities: { structuredOutput: 'supported' } },
                                sources: { manual: false, static: false, probe: true }, confidence: 'probe', endpointHealth: 'not_checked',
                                compatibility: { confirmed: true, compatibilityFingerprint: `compatibility:v1:${'a'.repeat(64)}`,
                                    result: { status: 'verified', selectedProtocol: 'openai-responses', evidence: {
                                        sourceUrls: ['https://example.test'], verifiedAt: '2026-10-20',
                                    } } },
                                catalog: { stale: false }, loadState: 'unknown', visibility: 'visible',
                            }],
                        }],
                    });
                } } });
            const observe = async (discoveryTargetKey?: string, modelSelector?: ScmDiffSummaryModelSelector) => {
                const result = await executor.execute('agents.models.list', { purpose: 'scm_diff_summary', machineId: 'native-model-machine',
                    ...(discoveryTargetKey ? { discoveryTargetKey } : {}), ...(modelSelector ? { modelSelector } : {}) }, { surface: 'cli', authority: 'present_user' });
                expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
                if (!result.ok || !result.result || typeof result.result !== 'object' || !('scmDiffSummaryCatalog' in result.result)) throw new Error('Missing native catalog');
                return ScmDiffSummaryModelCatalogObservationV1Schema.parse(result.result.scmDiffSummaryCatalog);
            };
            return { executor, credentials, observe, configuredTargetKey, readSettingsContent: () => content,
                setNativeSignIn: (signedIn: boolean) => writeTextFileSync(signInFile, signedIn ? 'yes' : 'no'),
                setOwnModelProvider: (own: boolean) => own ? writeTextFileSync(ownProviderFile, 'yes') : rmSync(ownProviderFile, { force: true }),
                setTeamMember: (member: boolean) => { teamMember = member; },
                setTeamModelStructuredOutput: (supported: boolean) => { teamModelSupportsStructuredOutput = supported; },
                setPersonalAvailable: (available: boolean) => { personalAvailable = available; },
                setContributorAvailable: (available: boolean) => { contributorAvailable = available; },
                boundModelReads: () => boundModelReads,
                modelReads: () => Number(readFileSync(modelReadsFile, 'utf8')),
                writeModels: (modelId: string | null) => writeTextFileSync(modelFile,
                    JSON.stringify(modelId === null ? [] : [{ id: modelId, displayName: modelId, isDefault: true }])),
                disablePurposeMetadata: () => { purposeAvailable = false; }, dispose };
        } catch (error) {
            await dispose();
            throw error;
        }
}

describe('Summary native model discovery', () => {
    let catalog: Awaited<ReturnType<typeof createNativeCatalog>>;
    beforeAll(async () => { catalog = await createNativeCatalog(); });
    afterAll(async () => { await catalog?.dispose(); });

    it('offers dynamic explicit Codex models without native sign-in or an Account default, through the picker catalog', async () => {
            const targetKey = 'agent:happier.agent.codex/codex';
            catalog.setNativeSignIn(false);
            try {
                const observed = await catalog.observe();
                expect(observed.profiles).toEqual(expect.arrayContaining([expect.objectContaining({
                    modelSelector: { backendTargetKey: targetKey, modelId: 'initial-model' }, structuredOutput: 'supported',
                })]));
                expect(observed.automaticProfiles.some(profile => profile.modelSelector?.backendTargetKey === targetKey)).toBe(false);
                expect(observed.unavailableTargets).toContainEqual({ backendTargetKey: targetKey, reason: 'native_sign_in_required' });
                const reads = catalog.modelReads();
                expect(reads).toBe(1);
                expect((await catalog.observe()).profiles).toEqual(observed.profiles);
                expect(catalog.modelReads()).toBe(reads);
            } finally { catalog.setNativeSignIn(true); }
    });

    it('offers Codex automatically when its own model provider needs no sign-in', async () => {
            catalog.setNativeSignIn(false);
            catalog.setOwnModelProvider(true);
            try {
                const observed = await catalog.observe();
                expect(observed.unavailableTargets?.some(target => target.backendTargetKey === codexTargetKey)).toBeFalsy();
                expect(observed.automaticProfiles).toContainEqual(expect.objectContaining({
                    modelSelector: { backendTargetKey: codexTargetKey, modelId: 'initial-model' },
                }));
                // The owner's own set-up is not for another person's launch.
                const readAs = (actorAccountId: string) => withSessionLaunchCredentialReadiness({
                    agentIds: ['codex'], operationContext: createInvocationSavedSecretOperationContextV1({
                        machineAdmission: { actorAccountId, custodianAccountId: 'owner', role: 'use' },
                        credentials: { token: 'launch-token', encryption: null }, snapshot: null,
                        serverHttpBaseUrl: 'http://home.test', isCurrent: async () => true,
                    }),
                }, readiness => readiness.readAgent('codex', codexTargetKey));
                expect(await readAs('owner')).toEqual({ kind: 'inherited' });
                expect(await readAs('guest')).toMatchObject({ kind: 'unavailable' });
            } finally { catalog.setOwnModelProvider(false); catalog.setNativeSignIn(true); }
    });

    it('gives another person their own connected account, never the sign-in of the computer\'s owner', async () => {
            const readAs = (actorAccountId: string) => withSessionLaunchCredentialReadiness({
                agentIds: ['codex', 'claude'], credentials: catalog.credentials,
                operationContext: createInvocationSavedSecretOperationContextV1({
                    machineAdmission: { actorAccountId, custodianAccountId: 'owner', role: 'use' },
                    credentials: catalog.credentials, snapshot: getActiveAccountSettingsSnapshot(), serverHttpBaseUrl: 'http://home.test', isCurrent: async () => true,
                }),
            }, readiness => readiness.readAgent('codex', codexTargetKey));
            // The owner is signed in to Codex on this computer.
            expect(await readAs('owner')).toEqual({ kind: 'inherited' });
            expect(await readAs('guest')).toEqual({ kind: 'unavailable', reason: 'connected_default_unavailable' });
            catalog.setContributorAvailable(true);
            try {
                expect(await readAs('guest')).toEqual({ kind: 'personal', connectedServices: contributorBinding });
            } finally { catalog.setContributorAvailable(false); }
    });

    it('offers a runnable Claude model with a personal connection and no purpose default', async () => {
            const { executor, observe } = catalog;
            const connections = await executor.execute('sessions.spawn.connected_services.list', { agentId: 'claude', includeUnavailable: false },
                { surface: 'cli', authority: 'present_user' });
            expect(connections).toMatchObject({ ok: true, result: { profileOptionsByServiceId: {
                'happier.agent.claude/claude-subscription': [
                    expect.objectContaining({ profileId: 'claude-one', status: 'connected' }),
                    expect.objectContaining({ profileId: 'claude-two', status: 'connected' }),
                ],
            } } });
            if (connections.ok) expect(connections.result).not.toHaveProperty('defaultBindings');
            const initial = await observe();
            const claudeTargetKey = 'agent:happier.agent.claude/claude';
            expect(initial.unavailableTargets?.some(target => target.backendTargetKey === claudeTargetKey)).toBeFalsy();
            expect(initial.discoveryTargetKeys).toContain(claudeTargetKey);
            const explicitClaude = initial.profiles.find(profile => profile.modelSelector?.backendTargetKey === claudeTargetKey
                && profile.structuredOutput === 'supported');
            expect(explicitClaude).toBeDefined();
            expect(initial.automaticProfiles).toContainEqual(expect.objectContaining({ modelSelector: expect.objectContaining({
                backendTargetKey: claudeTargetKey,
                connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.claude/claude-subscription': {
                    source: 'connected', selection: 'profile', profileId: 'claude-one',
                } } },
            }) }));
    });

    it.each(['discovery', 'selection'] as const)('keeps explicit Claude %s independent from automatic ranking', async mode => {
            const { observe } = catalog;
            const targetKey = 'agent:happier.agent.claude/claude';
            const initial = await observe();
            const explicit = initial.profiles.find(profile => profile.modelSelector?.backendTargetKey === targetKey
                && profile.structuredOutput === 'supported');
            expect(explicit).toBeDefined();
            const result = mode === 'discovery' ? await observe(targetKey)
                : await observe(undefined, { backendTargetKey: targetKey, modelId: explicit!.modelSelector!.modelId! });
            expect(result.profiles).toContainEqual(explicit);
            expect(result.automaticProfiles).toEqual(initial.automaticProfiles);
    });

    it('chooses the Contributor model through one probe with the automatically selected personal profile', async () => {
        const { executor } = catalog;
        const machineId = 'native-model-machine';
        const context = { surface: 'cli', authority: 'present_user' } as const;
        catalog.setNativeSignIn(false);
        catalog.setPersonalAvailable(false);
        catalog.setContributorAvailable(true);
        catalog.writeModels(null);
        resetAgentModelsProbeCacheForTests();
        try {
            const explicit = await executor.execute('agents.models.list', { machineId, agentId: 'codex', backendTargetKey: codexTargetKey,
                probe: { connectedServices: contributorBinding } }, context);
            expect(explicit).toMatchObject({ ok: true, result: { items: [expect.objectContaining({ id: contributorModelId })] } });
            const boundReads = catalog.boundModelReads();
            const nativeReads = catalog.modelReads();
            const automatic = await executor.execute('agents.models.list', { machineId, purpose: 'llm_task_runner', task: 'deploy_suggestion' }, context);
            expect(automatic).toMatchObject({ ok: true, result: { llmTaskRunner: { ok: true, source: 'auto', runner: {
                modelSelection: { providerConnectionId: null, agentTargetKey: codexTargetKey, modelId: contributorModelId },
                connectedServices: contributorBinding,
            } } } });
            expect(catalog.boundModelReads() - boundReads).toBe(1);
            expect(catalog.modelReads()).toBe(nativeReads);
        } finally {
            catalog.setNativeSignIn(true);
            catalog.setPersonalAvailable(true);
            catalog.setContributorAvailable(false);
            catalog.writeModels('initial-model');
            resetAgentModelsProbeCacheForTests();
        }
    });

    it('returns a brokered runner only while the requesting Account is entitled to the Team model', async () => {
        const { executor, observe, setNativeSignIn, setPersonalAvailable, setTeamMember, setTeamModelStructuredOutput } = catalog;
        const resolve = () => executor.execute('agents.models.list', { purpose: 'llm_task_runner', task: 'deploy_suggestion',
            machineId: 'native-model-machine' }, { surface: 'cli', authority: 'present_user' });
        setNativeSignIn(false);
        setPersonalAvailable(false);
        try {
            expect(await resolve()).toMatchObject({ ok: true, result: { llmTaskRunner: { ok: false, reason: 'no_ready_agent' } } });
            setTeamMember(true);
            const auto = await resolve();
            expect(auto).toMatchObject({ ok: true, result: { llmTaskRunner: { ok: true, source: 'auto', runner: {
                modelSelection: { source: 'team_resource', teamId: 'team', resourceId: 'team-resource',
                    expectedResourceRevision: 7, deliveryMode: 'brokered', modelId: 'gpt-5.6-luna' },
            } } } });
            expect(auto).not.toHaveProperty('result.llmTaskRunner.runner.sessionConfigOptionOverrides');
            const readTeamModel = async () => (await observe()).automaticProfiles?.find(profile =>
                profile.modelSelector?.modelSelection && 'source' in profile.modelSelector.modelSelection && profile.modelSelector.modelSelection.source === 'team_resource');
            expect(await readTeamModel()).toMatchObject({ structuredOutput: 'supported' });
            setTeamModelStructuredOutput(false);
            expect(await readTeamModel()).toMatchObject({ structuredOutput: 'unknown' });
            setTeamMember(false);
            expect(await resolve()).toMatchObject({ ok: true, result: { llmTaskRunner: { ok: false, reason: 'no_ready_agent' } } });
        } finally {
            setNativeSignIn(true);
            setPersonalAvailable(true);
            setTeamMember(false);
            setTeamModelStructuredOutput(true);
        }
    });

    it('saves an explicit Team summary model and uses it alongside a signed-in native model with the same id', async ({ onTestFinished }) => {
        const { executor, credentials, observe, setNativeSignIn, setTeamMember, writeModels, readSettingsContent } = catalog;
        const modelId = 'gpt-5.6-luna';
        const anchor = 'sourceControl.summaryModel';
        const context = { surface: 'cli', authority: 'present_user', presentUserConfirmation: { actionId: 'settings.set' } } as const;
        const save = async (modelSelection: SessionModelRef) => {
            expect(await executor.execute('settings.set', { anchor, value: { v: 1, modelSelection } }, context))
                .toMatchObject({ ok: true, result: { value: { v: 1, modelSelection } } });
            expect(readSettingsContent()).toMatchObject({ t: 'plain', v: {
                [SCM_DIFF_SUMMARY_SETTING_KEYS.runner]: { v: 1, modelSelection },
            } });
            await refreshActiveAccountSettingsFromServer({ credentials });
        };
        const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'summary-runner-' });
        const cwd = repository.rootPath;
        onTestFinished(() => removeTempDirSync(cwd));
        writeTextFileSync(join(cwd, repository.trackedPath), 'Local change\n');
        const profile = resolveExecutionRunIntentProfile('scm_diff_summary');
        const summarize = async () => {
            let admitted: ReturnType<typeof ExecutionRunStartRequestSchema.parse> | undefined;
            const output = await runWithScmAccountScope('native-summary-account', () => executeScmDiffSummaryAction({
                credentials, machineId: 'native-model-machine', backendTarget: null,
                request: { cwd, source: { kind: 'workingTree' }, cachePolicy: { mode: 'bypass' } },
                // The Machine transport supplies model text. The host profile prepares and publishes the summary.
                executeCanonicalAction: async (_actionId, input) => {
                    const request = ExecutionRunStartRequestSchema.parse(input);
                    admitted = request;
                    const runId = request.teamCredentialModel ? 'team-summary' : 'native-summary';
                    const prepared = await profile.prepareStartParams!({ request, cwd, sessionId: null });
                    const start: ExecutionRunProfileStartParams = {
                        sessionId: null, runId, callId: 'summary-call', sidechainId: 'summary-sidechain',
                        intent: 'scm_diff_summary', backendId: 'codex', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                        instructions: typeof prepared?.instructions === 'string' ? prepared.instructions : '', intentInput: prepared?.intentInput,
                        permissionMode: 'no_tools', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', startedAtMs: 1,
                    };
                    const begun = await profile.onStarted!({ start, rawText: '', finishedAtMs: 1 });
                    const summaryMarkdown = request.teamCredentialModel ? 'Team summary' : 'Native summary';
                    await profile.onTurnComplete!({ start, turnId: 'summary-turn', finishedAtMs: 2,
                        previousStructuredMeta: begun?.structuredMeta, rawText: JSON.stringify({ summaryMarkdown }) });
                    return { ok: true, result: { runId, callId: start.callId, sidechainId: start.sidechainId } };
                },
            }));
            return { admitted, output };
        };
        setNativeSignIn(false);
        setTeamMember(true);
        writeModels(modelId);
        resetAgentModelsProbeCacheForTests();
        try {
            await updateMachineRegistration(current => ({ ...current, machineId: 'native-model-machine',
                accountId: 'native-summary-account', confirmedByServer: true }));
            const offered = (await observe()).automaticProfiles.find(row => row.modelSelector?.modelSelection &&
                'source' in row.modelSelector.modelSelection && row.modelSelector.modelSelection.source === 'team_resource');
            const team = offered?.modelSelector?.modelSelection;
            if (!team) throw new Error('Expected the entitled Team model from CLI discovery');
            setNativeSignIn(true);
            expect((await observe()).automaticProfiles).toContainEqual(expect.objectContaining({
                modelSelector: { backendTargetKey: codexTargetKey, modelId },
            }));
            await save(team);
            const selectedCatalog = await observe(undefined, { backendTargetKey: codexTargetKey, modelId, modelSelection: team });
            expect(selectedCatalog.profiles).toEqual(expect.arrayContaining([
                expect.objectContaining({ modelSelector: expect.objectContaining({ modelSelection: team }) }),
                expect.objectContaining({ modelSelector: { backendTargetKey: codexTargetKey, modelId } }),
            ]));
            const first = await summarize();
            expect(first).toMatchObject({
                admitted: { modelId, teamCredentialModel: { modelId, teamId: 'team', resourceId: 'team-resource', expectedResourceRevision: 7 } },
                output: { success: true, outputs: { summary: { state: 'complete', value: { summaryMarkdown: 'Team summary' } } } },
            });
            const native = { agentTargetKey: codexTargetKey, providerConnectionId: null, modelId };
            await save(native);
            const second = await summarize();
            expect(second).toMatchObject({
                admitted: { modelId, modelSelection: native },
                output: { success: true, outputs: { summary: { state: 'complete', value: { summaryMarkdown: 'Native summary' } } } },
            });
            expect(second.admitted?.teamCredentialModel).toBeUndefined();
        } finally {
            await executor.execute('settings.set', { anchor, value: null }, context);
            await refreshActiveAccountSettingsFromServer({ credentials });
            setNativeSignIn(true);
            setTeamMember(false);
            writeModels('initial-model');
            resetAgentModelsProbeCacheForTests();
        }
    });

    it('refreshes a native model through the public Action without changing Auto', async () => {
            const { observe, configuredTargetKey, writeModels } = catalog;
            const initial = await observe();
            expect(initial).toMatchObject({ probeFailures: [{ backendTargetKey: configuredTargetKey,
                spawnFailure: { reason: 'other', errno: 'ENOENT' } }] });
            expect(JSON.stringify(initial)).not.toContain('absent-agent');
            expect(initial.profiles).toEqual(expect.arrayContaining([expect.objectContaining({ modelSelector: {
                backendTargetKey: 'agent:happier.agent.codex/codex', modelId: 'initial-model' }, structuredOutput: 'supported' })]));
            writeModels('discovered-model');
            expect((await observe()).profiles).toEqual(initial.profiles);
            const discovered = await observe('agent:happier.agent.codex/codex');
            expect(discovered.profiles).toEqual(expect.arrayContaining([expect.objectContaining({ modelSelector: {
                backendTargetKey: 'agent:happier.agent.codex/codex', modelId: 'discovered-model' }, structuredOutput: 'supported' })]));
            expect(discovered.automaticProfiles).toEqual(initial.automaticProfiles);
    });

    it('keeps automatic admission at the native sign-in and Account metadata owners', async () => {
            const { observe, disablePurposeMetadata } = catalog;
            const claudeTargetKey = 'agent:happier.agent.claude/claude';
            // Authentication changes at the native boundary make the same real
            // catalog executable; authored cost evidence survives the strict DTO.
            vi.stubEnv('ANTHROPIC_API_KEY', 'fixture-api-key');
            const signedIn = await observe();
            expect(signedIn).not.toHaveProperty('unavailableTargets');
            expect(resolveScmDiffSummaryDefaultModelProfile(signedIn.automaticProfiles)).toMatchObject({
                costTier: 'low', structuredOutput: 'supported', modelSelector: { backendTargetKey: claudeTargetKey },
            });
            disablePurposeMetadata();
            const metadataUnavailable = await observe();
            expect(metadataUnavailable).toMatchObject({ unavailableReason: 'account_metadata_unavailable',
                unavailableTargets: expect.arrayContaining([{ backendTargetKey: claudeTargetKey, reason: 'account_metadata_unavailable' }]),
            });
    });
});

