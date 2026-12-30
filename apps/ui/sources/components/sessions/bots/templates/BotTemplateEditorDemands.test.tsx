import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import * as React from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { buildDeferredDaemonProjectionSections, DaemonContributionRegistryProjectionDescribeRequestSchema, DaemonContributionRegistryProjectionDescribeResponseSchema, PluginProjectedMachineRecipeEntryV1Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { BotTemplateDraftV1Schema } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { rememberLastUsedBackendSelection } from '@/sync/domains/state/newSessionTargetUiState';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('@/components/ui/popover', async (importOriginal) => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal);
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Only the network SDK is replaced; actual Account/Machine admission and catalog demand stay real.
const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { getActiveServerSnapshot, setActiveServer } = await import('@/sync/domains/server/serverRuntime');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
    await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { useMountedActionExecution } = await import('@/components/approvals/useMountedActionExecution');
const { AgentInputChipPickerPopover } = await import('@/components/sessions/agentInput/components/AgentInputChipPickerPopover');
const { resetAcpCatalogEngineForTests } = await import('@/sync/engine/settings/acpCatalogEngine');
const { resetAcpCatalogSnapshotsForTests } = await import('@/sync/store/settings/acpCatalogSnapshot');
const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
const { BotTemplateNeedsSection } = await import('./BotTemplateNeedsSection');
const { BotTemplateAgentSection } = await import('./BotTemplateAgentSection');
const { createBotTemplateEditorBuffer } = await import('./botTemplateEditorBuffer');

afterEach(async () => {
    standardCleanup();
    clearDaemonMergedProjectionCacheForTests();
    resetAcpCatalogEngineForTests();
    resetAcpCatalogSnapshotsForTests();
    await serverScopedRpcSocketPool.stopAll();
    serverScopedRpcSocketPool.resetForTests();
    resetScopedMachineTransportCacheForTests();
});
afterAll(async () => { await network.dispose(); });

describe('template editor catalog demand', () => {
    it('asks the source Machine for software only when Add opens and offers the Home’s configured Agents', async ({ onTestFinished }) => {
        const previousState = storage.getState();
        const previousApplied = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        const activeServerId = getActiveServerSnapshot().serverId;
        onTestFinished(async () => {
            await setActiveServer({ serverId: activeServerId, scope: 'device' });
            storage.setState(previousState, true);
            publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
        });
        network.resetRequests();
        storage.setState(storage.getInitialState(), true);
        const home = await network.addHome('https://template-editor-demand.test', 'author', {
            serverIdentityId: 'srv_template_editor_demand',
        });
        const scope = { serverId: home.id, accountId: home.accountId };
        const target = { kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'external-reviewer' } as const;
        const targetKey = resolveBackendTargetKeyV2(target);
        const accountCatalog = AcpCatalogRowReadResponseV1Schema.parse({
            status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [{
                id: target.definitionId, name: 'external-reviewer', title: 'External reviewer',
                description: 'Configured on this Home', launch: { kind: 'command', command: 'review-agent', args: [] },
                env: {}, defaultMode: 'default', defaultModel: 'default', createdAt: 1, updatedAt: 1,
                capabilities: { supportsLoadSession: false, supportsModes: 'unknown', supportsModels: 'unknown',
                    supportsConfigOptions: 'unknown', promptImageSupport: 'unknown' },
            }] } },
        });
        network.setHttpResponder(async input => new URL(String(input)).pathname === ACP_CATALOG_ROWS_ROUTE_V1
            ? Response.json(accountCatalog) : null);
        const describe = RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE;
        const recipe = PluginProjectedMachineRecipeEntryV1Schema.parse({
            id: 'com.example.tools/git', pluginId: 'com.example.tools', pluginVersion: '1.0.0',
            definition: { id: 'git', revision: '1', title: { key: 'software.git.title', fallback: 'Git command line' }, software: true,
                inputSchema: { type: 'object', properties: {}, additionalProperties: false },
                steps: [{ id: 'git', kind: 'package', manager: 'apt', packages: [{ name: 'git' }] }] },
        });
        const daemonProjection = buildDeferredDaemonProjectionSections(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
            protocolVersion: 1, projectionDigest: 'a'.repeat(64),
            projection: { v: 2, generation: 1, agentsById: {},
                familiesById: { machineRecipes: { family: 'machineRecipes', entriesById: { [recipe.id]: recipe } } } },
        }));
        network.setRpcAckResponder(async request => {
            if (request.method !== describe) return { ok: false, error: 'Unexpected fixture RPC' };
            const payload = DaemonContributionRegistryProjectionDescribeRequestSchema.parse(request.payload);
            const { sectionDemand, sectionRead } = payload.selection === undefined ? payload : {};
            return { ok: true, result: sectionRead
                ? daemonProjection.read(sectionRead.digest, sectionRead.offset, sectionRead.includeDigests)
                : daemonProjection.describe(sectionDemand) };
        });
        // This is an already admitted editor, independent of the cold Sync bootstrap.
        await setActiveServer({ serverId: home.id, scope: 'device' });
        storage.setState({ settingsScope: scope, profileScope: scope, settings: {
            ...storage.getState().settings, backendEnabledByTargetKey: { [targetKey]: true },
        } });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        rememberLastUsedBackendSelection(scope, { lastUsedAgent: null, lastUsedBackendTarget: null });
        const machine = createMachineFixture({ id: 'machine-1', active: true, activeAt: Date.now() });
        await publishMachineInventoryForTest(scope, [machine]);
        const session = createSessionFixture({ id: 'source', serverId: home.id });
        storage.getState().applySessions([session]);
        clearDaemonMergedProjectionCacheForTests();
        const draft = BotTemplateDraftV1Schema.parse({ v: 1, state: 'draft', sourceSessionRef: { serverId: home.id, sessionId: session.id },
            releaseArtifactId: '32c55218-6b01-40ef-8237-e53dc6de68d3',
            content: { v: 1, identity: { name: 'Review', description: '' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Review', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Release captain', instructions: roleInstructionsFromTextV1(''), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true, engine: { agentTargetKey: 'agent:happier.agent.codex/codex' } }, skills: [] }, memoryRules: [],

                needs: { software: [], connectedAccounts: [], mcpServers: [] } }, candidates: { memoryRules: [], skills: [] } });
        const buffer = createBotTemplateEditorBuffer({ draft, revision: { headerVersion: 1, bodyVersion: 1 } });
        const save = async () => ({ ok: true as const, revision: { headerVersion: 2, bodyVersion: 2 } });
        function MountedTemplateControls() {
            const { execute } = useMountedActionExecution(scope);
            return <>
                <BotTemplateNeedsSection buffer={buffer} save={save} scope={scope} />
                <BotTemplateAgentSection buffer={buffer} save={save} execute={execute} />
            </>;
        }
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.serverUrl);
        expect(credentials?.token === home.token).toBe(true);
        const screen = await renderScreen(
            <InjectedAuthProvider credentials={credentials}>
                <ListPresentationProvider value="page"><MountedTemplateControls /></ListPresentationProvider>
            </InjectedAuthProvider>,
        );
        const reads = () => network.requests.filter(request => request.method === describe);
        const recipeDigest = daemonProjection.manifest.sections['familiesById.machineRecipes'];
        expect(recipeDigest).toBeDefined();
        const softwareReads = () => reads().filter(request => {
            const payload = DaemonContributionRegistryProjectionDescribeRequestSchema.parse(request.payload);
            if (payload.selection !== undefined) return false;
            const { sectionDemand, sectionRead } = payload;
            return sectionDemand?.includes('familiesById.machineRecipes') || (sectionRead && sectionRead.digest === recipeDigest);
        });
        const pickers = () => screen.tree.root.findAllByType(AgentInputChipPickerPopover);
        expect(pickers()).toHaveLength(0);
        expect(softwareReads()).toEqual([]);
        expect(screen.getTextContent()).toContain('Release captain');
        expect(screen.getTextContent()).toContain('Codex');

        await screen.pressByTestIdAsync('bot-template-need-add');
        await vi.waitFor(() => expect(screen.tree.root.findAllByType(DropdownMenu)
            .flatMap(menu => menu.props.items ?? [])).toContainEqual(
                expect.objectContaining({ id: recipe.id, title: 'Git command line' }),
            ));
        expect(softwareReads().map(request => ({
            serverUrl: request.serverUrl, authenticated: request.token === home.token, targetId: request.targetId,
        }))).toEqual([{ serverUrl: home.serverUrl, authenticated: true, targetId: machine.id }]);
        await screen.pressByTestIdAsync('bot-template-need-add');

        await screen.pressByTestIdAsync('bot-template-agent-trigger');
        await vi.waitFor(() => expect(pickers()[0]?.props.options).toEqual(expect.arrayContaining([
            expect.objectContaining({ label: 'External reviewer' }),
        ])));
        expect(network.httpRequests.some(request => request.url === `${home.serverUrl}${ACP_CATALOG_ROWS_ROUTE_V1}`
            && request.token === `Bearer ${home.token}` && request.method === 'GET')).toBe(true);
        expect(softwareReads()).toHaveLength(1);
        await screen.unmount();
    });
});
