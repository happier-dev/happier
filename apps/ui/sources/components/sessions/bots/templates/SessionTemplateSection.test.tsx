import { COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1 } from '@happier-dev/protocol/registries';
import { createCommunityIndexUpdatesFixtureResponse } from '@/dev/testkit/fixtures/communityIndexUpdates';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import * as React from 'react';
import 'fake-indexeddb/auto';
import { Pressable } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createSessionAccessFixture, createSessionFixture, createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { WorkSectionPlacementProvider, WorkSectionSetupDisclosureProvider } from '@/components/sessions/work/WorkSection';
import { BotTemplateSourceWorkflowNeeds, SessionTemplateSection } from './SessionTemplateSection';
import { BotTemplateFinishSetup, type BotFinishSetupState } from './BotTemplateFinishSetup';
import { setSessionCapabilitySelectionItemV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import { MachineSetupObservationV1Schema } from '@happier-dev/protocol/machines/setup/machineSetupObservationV1';
import { SessionMcpSelectionV1Schema } from '@happier-dev/protocol/mcp/servers/sessionSelectionV1';
import { createPlainArtifactHomeFixture, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { act, renderHook } from '@/dev/testkit';
import { useRegistryItem } from '@/registries/useRegistryItem';
import { storage } from '@/sync/domains/state/storage';
import { BotTemplateRecipientInfo } from './BotTemplateRecipientInfo';
import { BOT_TEMPLATE_ARTIFACT_KIND_V1, BotTemplateSourceWorkflowV1Schema } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { createPlainPromptLibraryCatalogHomeFixture, createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { createRegistryPluginCatalogFixture } from '@/dev/testkit/fixtures/registryPluginCatalog';
import { deriveMarketplaceSourceId } from '@happier-dev/protocol/marketplace';
import { BotTemplateReleaseV1Schema } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { createAnsweredMachineFixture, createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { adoptHomeProfile } from '@/sync/domains/server/serverProfiles';
import { AppShellPluginUiProjectionValueProvider, type AppShellPluginUiProjectionValue } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { resolveFreshMachineAdministrationExecutionTarget } from '@/sync/domains/machines/administration/executionTarget';
import { router } from 'expo-router';
import { buildBotTemplateRecipientRoute } from './botTemplateRecipientDestination';
import { listBundledBotTemplates } from '@happier-dev/plugins-bot-templates/catalog';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

/** The open items as pressable rows, whichever place shows them. */
const openRows = ({ open }: BotFinishSetupState) => open.map(item => item.kind === 'request' || item.kind === 'approval' || (item.kind === 'software' && item.status !== 'open') ? null
    : <Pressable key={`${item.kind}:${item.key}`} testID={`open:${item.kind}:${item.key}`} onPress={item.open} />);

describe('Template Info slot', () => {
    it.each([false, true])('opens an instantiated bundled copy in Info (update available: %s)', async update => {
        const home = await createPlainArtifactHomeFixture('https://bundled-template-info.test', { currentAccount: true });
        try {
            const bundled = listBundledBotTemplates()[0]!;
            const acceptedVersion = update ? '0.9.0' : bundled.source.registryItem.version;
            const original = createSessionFixture();
            const session = createSessionFixture({ ...original, metadata: { ...original.metadata!, bot: { kind: 'bot' },
                work: { templateInstance: { v: 1, source: { ...bundled.source,
                    registryItem: { ...bundled.source.registryItem, version: acceptedVersion } }, acceptedVersion,
                    acceptedBase: { serverId: home.home.id, artifactId: 'accepted-bundled-template' },
                    installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } }, installedPreset: { id: 'template-preset', revision: 1 }, skillIds: {}, mcpServerIds: {}, follow: true } } } });
            const screen = await renderScreen(<SessionTemplateSection session={session} serverId={home.home.id} />);
            await screen.pressByTestIdAsync('bot-template-recipient-row');
            expect(screen.findByTestId('bot-template-source')).not.toBeNull();
            expect(screen.findByTestId('bot-template-review-updates') !== null).toBe(update);
            await screen.unmount();
        } finally { await home.dispose(); }
    });
    it('reopens the open items for a blank Bot from the exact Session owner', async () => {
        const home = await createPlainArtifactHomeFixture('https://blank-bot-setup.test', { currentAccount: true });
        const before = storage.getState();
        try {
            const original = createSessionFixture({ id: 'plain-bot', serverId: home.home.id });
            const bot = createSessionFixture({
                ...original, metadata: { ...original.metadata!, bot: { kind: 'bot' } }, active: true,
                agentStateVersion: 1, pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0, pendingRequestObservedAt: 2,
                agentState: { requests: {
                    'choose-file': { tool: 'AskUserQuestion', kind: 'user_action', deferred: true, createdAt: 1, arguments: { questions: [{
                        question: 'Which file should I use?', header: 'Source file', multiSelect: false,
                        options: [{ label: 'project.md', description: '' }, { label: 'work.md', description: '' }],
                    }] } },
                    'approval': { tool: 'Bash', createdAt: 2, arguments: { command: 'git status' } },
                } },
            });
            storage.getState().applySessions([bot]);
            const observed: string[][] = [];
            const view = (session: typeof bot, openedRequestId?: string, readOnly = false) => (
                <AppPaneProvider>
                    <AppSessionTranscriptSourceProvider sessionId={session.id} serverId={home.home.id} readOnly={readOnly}>
                        <BotTemplateFinishSetup session={session} serverId={home.home.id} renderSetup={({ open }) => {
                            observed.push(open.flatMap(item => item.kind === 'request' ? [item.request.id] : []));
                            const item = open.find(row => row.kind === 'request' && row.request.id === openedRequestId);
                            return item?.kind === 'request' ? item.renderCard() : null;
                        }} />
                    </AppSessionTranscriptSourceProvider>
                </AppPaneProvider>
            );
            const first = await renderScreen(view(bot, 'approval'));
            expect(observed.at(-1)).toEqual(['approval', 'choose-file']);
            expect(first.findByTestId('permission-prompt-card')).not.toBeNull();
            await first.unmount();

            // The permission settled in another view while the conversation was closed.
            const changed = createSessionFixture({ ...bot, seq: 2, agentStateVersion: 2, pendingPermissionRequestCount: 0,
                agentState: { requests: { 'choose-file': bot.agentState!.requests!['choose-file']! } } });
            storage.getState().applySessions([changed]);
            await import('@/components/tools/shell/views/ToolInlineBody');
            const readOnly = await renderScreen(view(bot, 'choose-file', true));
            await act(async () => { await vi.dynamicImportSettled(); });
            expect(observed.at(-1)).toEqual(['choose-file']);
            await vi.waitFor(() => expect(readOnly.findByTestId('ask-user-question')).not.toBeNull());
            expect(readOnly.findByTestId('ask-user-question.submit')).toBeNull();
            await readOnly.unmount();

            const reopened = await renderScreen(view(bot, 'choose-file'));
            await act(async () => { await vi.dynamicImportSettled(); });
            await vi.waitFor(() => expect(reopened.getTextContent()).toContain('project.md'));
            expect(reopened.findByTestId('ask-user-question.submit')).not.toBeNull();
            await reopened.unmount();

            storage.getState().applySessions([createSessionFixture({ ...changed, seq: 3, agentStateVersion: 3,
                pendingUserActionRequestCount: 0, agentState: { requests: {} } })]);
            const settled = await renderScreen(view(bot));
            expect(observed.at(-1)).toEqual([]);
            await settled.unmount();
        } finally {
            storage.setState(before);
            await home.dispose();
        }
    });
    it('offers the Spec drafter automation setup even when the template needs no connections', async () => {
        const home = await createPlainArtifactHomeFixture('https://spec-drafter-setup.test', { currentAccount: true });
        try {
            const { source } = listBundledBotTemplates().find(entry => entry.identity.name === 'Spec drafter')!;
            const { readBundledBotTemplate } = await import('@happier-dev/plugins-bot-templates/catalog');
            const { release } = readBundledBotTemplate(source)!;
            const acceptedBase = { serverId: home.home.id, artifactId: 'accepted-spec-drafter' };
            home.boundary.replaceStoredRow(createPlainArtifactHttpFixture({ id: acceptedBase.artifactId, isDecrypted: true,
                title: 'Spec drafter', header: { v: 1, kind: BOT_TEMPLATE_ARTIFACT_KIND_V1, state: 'released',
                    title: 'Spec drafter', description: '', version: release.version, changelog: '' }, headerVersion: 1, bodyVersion: 1,
                body: JSON.stringify({ v: 1, state: 'released', release }), seq: 1, createdAt: 1, updatedAt: 1 }, 'artifact-account'));
            const original = createSessionFixture();
            const session = createSessionFixture({ ...original, metadata: { ...original.metadata!, bot: { kind: 'bot' },
                work: { templateInstance: { v: 1, source, acceptedVersion: release.version,
                    acceptedBase, installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } }, installedPreset: { id: 'template-preset', revision: 1 }, skillIds: {}, mcpServerIds: {}, follow: true } } } });
            const openAutomations = vi.fn();
            const screen = await renderScreen(<BotTemplateFinishSetup session={session} serverId={home.home.id}
                onOpenAutomations={openAutomations} renderSetup={openRows} />);
            const starter = `open:starterAutomation:${release.content.pausedWorkflows!.find(row => row.kind !== 'sourceBound')!.key}`;
            await vi.waitFor(() => expect(screen.findByTestId(starter)).not.toBeNull());
            await screen.pressByTestIdAsync(starter);
            expect(openAutomations).toHaveBeenCalledOnce();
            await screen.unmount();
        } finally { await home.dispose(); }
    });
    it.each(['observation', 'plan'] as const)('lists missing software reported by the computer via %s', async via => {
        const serverUrl = `https://template-missing-software-${via}.test`;
        const identity = `srv_template_software_${via}`;
        await adoptHomeProfile({ descriptor: { serverUrl, homeServerIdentityId: identity, displayName: 'Garden' },
            source: 'manual', suggestedName: 'Garden' });
        const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: identity } } });
        const { MachineSetupPlanInputV1Schema, MachineSetupPlanResultV1Schema } = await import('@happier-dev/protocol/machines/managed/actionsV1');
        const git = { pluginId: 'com.example.tools', recipeId: 'git', revision: '1' };
        const jq = { pluginId: 'com.example.tools', recipeId: 'jq', revision: '1' };
        const need = (key: string, recipe: typeof git) => ({ key, name: key, recipe, requirement: 'required' as const, purpose: `Use ${key}`, skipConsequence: `No ${key}` });
        const step = (manager: string, name: string, present: boolean) => ({ stepId: name, status: present ? 'satisfied' as const : 'drifted' as const,
            packages: [{ manager, name, present, ...(present ? { version: '2.47.1' } : {}) }] });
        const machine = createAnsweredMachineFixture({ id: 'garden-machine', activeAt: Date.now(),
            ...(via === 'plan' ? {} : { daemonState: { setup: MachineSetupObservationV1Schema.parse({
                version: 1, desiredRevision: 0, status: 'drifted', recipes: [
                    { ref: git, status: 'satisfied', steps: [step('apt', 'git', true)] },
                    { ref: jq, status: 'drifted', steps: [step('apt', 'jq', false)] },
                ],
            }) } }),
        });
        const machineRow = createPlainMachineRowFixture({ id: machine.id, accountId: 'artifact-account', machine });
        const home = await createPlainArtifactHomeFixture(serverUrl, { currentAccount: true, serverFeatures: features,
            handleRequest: async (path, init) => {
                if (path === '/v1/machines/garden-machine') return Response.json({ machine: machineRow });
                if (path === '/v1/machines') return Response.json([machineRow]);
                if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => id === machine.id ? machineRow : null);
                if (path !== '/v1/actions/machines.setup.plan') return null;
                const envelope = ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(String(init?.body)));
                const input = MachineSetupPlanInputV1Schema.parse(envelope.input);
                expect(input.machineId).toBe(machine.id);
                expect(input.homeId).toBe(identity);
                const sources = input.sources ?? [];
                const recipePlans = sources.flatMap((source, sourceIndex) => {
                    if (source.kind !== 'direct') return [];
                    return (source.setup.items ?? []).flatMap((item, itemIndex) => {
                        if (item.kind !== 'softwareRecipe') return [];
                        const { recipeId } = item.selection.ref;
                        return [{ sourceIndex, itemIndex, plan: { v: 1,
                            basis: { kind: 'setup', machineId: machine.id, desiredRevision: 0, selection: item.selection },
                            steps: [{ id: recipeId, kind: 'package', manager: 'apt', packages: [{ name: recipeId }] }],
                            planDigest: 'a'.repeat(64),
                            nativeFacts: [{ stepId: recipeId, status: recipeId === 'jq' ? 'drifted' : 'satisfied', facts: {} }],
                        } }];
                    });
                });
                const result = MachineSetupPlanResultV1Schema.parse({ desiredRevision: 0, exclusions: [], support: [],
                    sources, recipePlans });
                return Response.json({ v: 1, actionId: 'machines.setup.plan', requestId: envelope.requestId,
                    execution: { ok: true, result } });
            },
        });
        const account = await captureLazyActionAccountContext(home.home.id);
        try {
            const scope = { serverId: account.serverId, accountId: account.accountId };
            await storage.getState().activateSettingsScope(scope);
            storage.getState().applySettingsForScope(scope, storage.getState().settings, 1);
            storage.setState({ profileScope: scope });
            storage.getState().applyMachines([Object.assign(machine, { access: machineRow.access })], true,
                { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
            expect(resolveFreshMachineAdministrationExecutionTarget({ serverIdentityId: identity, machineId: machine.id },
                { accountScope: scope })).not.toBeNull();
            const acceptedBase = { serverId: home.home.id, artifactId: 'accepted-software' };
            const release = BotTemplateReleaseV1Schema.parse({ v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '', content: {
                v: 1, identity: { name: 'Garden', description: '' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION,
                    id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
                role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Care for herbs'), runsAs: { kind: 'session' as const },
                    workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
                memoryRules: [], needs: { software: [need('git', git), need('jq', jq)], mcpServers: [], connectedAccounts: [] },
            } });
            home.boundary.replaceStoredRow(createPlainArtifactHttpFixture({ id: acceptedBase.artifactId, isDecrypted: true,
                title: 'Garden', header: { v: 1, kind: BOT_TEMPLATE_ARTIFACT_KIND_V1, state: 'released', title: 'Garden',
                    description: '', version: '1.0.0', changelog: '' }, headerVersion: 1, bodyVersion: 1,
                body: JSON.stringify({ v: 1, state: 'released', release }), seq: 1, createdAt: 1, updatedAt: 1 }, 'artifact-account'));
            const original = createSessionFixture();
            const session = createSessionFixture({ ...original, metadata: { ...original.metadata!, machineId: 'garden-machine', bot: { kind: 'bot' },
                work: { templateInstance: { v: 1, source: { kind: 'artifact', ...acceptedBase }, acceptedVersion: '1.0.0', acceptedBase,
                    installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } }, installedPreset: { id: 'template-preset', revision: 1 },
                    skillIds: {}, mcpServerIds: {}, follow: true } } } });
            const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
                <BotTemplateFinishSetup session={session} serverId={scope.serverId} renderSetup={openRows} />
            </InjectedAuthProvider>);
            await waitForHomeGovernance(() => expect(screen.findByTestId('open:software:jq'),
                JSON.stringify({ text: screen.getTextContent(), paths: home.requests.map(request => request.path) })).not.toBeNull());
            expect(screen.findByTestId('open:software:git')).toBeNull();
            expect(home.requests.filter(request => request.path === '/v1/actions/machines.setup.plan'))
                .toHaveLength(via === 'plan' ? 1 : 0);
            await screen.unmount();
        } finally { account.dispose(); await home.dispose(); }
    });
    it.each([true, false])('tracks applied MCP from Connections with a template binding: %s', async boundByTemplate => {
        const home = await createPlainArtifactHomeFixture(`https://template-finish-setup-${boundByTemplate}.test`, { currentAccount: true });
        try {
            const acceptedBase = { serverId: home.home.id, artifactId: 'accepted' };
            const release = BotTemplateReleaseV1Schema.parse({ v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '', content: {
                v: 1, identity: { name: 'Garden', description: '' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Care for herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
                memoryRules: [], needs: { software: [], mcpServers: [{
                    key: 'tools', name: 'Test tools', requirement: 'required', purpose: 'Read CI results', skipConsequence: 'Use the logs',
                    definition: { name: 'test-tools', transport: 'stdio', env: {}, inputs: [],
                        stdio: { command: { kind: 'literal', value: 'check-results' }, args: [] } },
                }], connectedAccounts: [{
                    key: 'github', name: 'GitHub', requirement: 'optional', purpose: 'Read PRs', skipConsequence: 'PRs can be shared manually',
                    serviceId: 'github',
                }] },
            } });
            home.boundary.replaceStoredRow(createPlainArtifactHttpFixture({ id: acceptedBase.artifactId, isDecrypted: true,
                title: 'Garden', header: { v: 1, kind: BOT_TEMPLATE_ARTIFACT_KIND_V1, state: 'released', title: 'Garden',
                    description: '', version: '1.0.0', changelog: '' }, headerVersion: 1, bodyVersion: 1,
                body: JSON.stringify({ v: 1, state: 'released', release }), seq: 1, createdAt: 1, updatedAt: 1 }, 'artifact-account'));
            const original = createSessionFixture();
            const session = createSessionFixture({ ...original, metadata: { ...original.metadata!, bot: { kind: 'bot' },
                work: { templateInstance: { v: 1, source: { kind: 'artifact', ...acceptedBase }, acceptedVersion: '1.0.0',
                    acceptedBase, installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } }, installedPreset: { id: 'template-preset', revision: 1 }, skillIds: {}, mcpServerIds: boundByTemplate ? { tools: 'session-tools' } : {}, follow: false } } } });
            const view = (value: typeof session) => <BotTemplateFinishSetup session={value} serverId={home.home.id} renderSetup={openRows} />;
            const screen = await renderScreen(view(session));
            await vi.waitFor(() => expect(screen.findByTestId('open:account:github')).not.toBeNull());
            expect(screen.findByTestId('open:mcp:tools')).not.toBeNull();
            const { readBuiltInLegacyConnectedAccountServiceKeyIngress } = await import('@happier-dev/protocol/connect/connected-service-bindings');
            const qualified = readBuiltInLegacyConnectedAccountServiceKeyIngress('github')!;
            const connected = { ...session, metadata: { ...session.metadata!, connectedServices: { v: 2 as const, bindingsByServiceId: {
                [qualified]: { source: 'connected' as const, selection: 'profile' as const, profileId: 'work' },
            } } } };
            await screen.update(view(connected));
            expect(screen.findByTestId('open:account:github')).toBeNull();
            const { applyAcknowledgedMcpServerCatalog } = await import('@/sync/store/settings/mcpServerCatalogSnapshot');
            const { bindBotTemplateMcpDefinitionV1 } = await import('@happier-dev/protocol/mcp/servers/portableMcpDefinitionV1');
            const { emptyMcpServerCatalogV1 } = await import('@happier-dev/protocol/mcp/servers/serverCatalogV1');
            const entry = bindBotTemplateMcpDefinitionV1({ definition: release.content.needs.mcpServers[0]!.definition,
                inputs: {}, id: 'session-tools', nowMs: 1 });
            if (!entry.stdio) throw new Error('Expected the stdio fixture');
            const other = { ...entry, id: 'other-tools',
                stdio: boundByTemplate ? entry.stdio : { ...entry.stdio, args: ['--different-index'] } };
            const catalogScope = { serverId: home.home.id, accountId: 'artifact-account' };
            await act(async () => applyAcknowledgedMcpServerCatalog(catalogScope, { ...emptyMcpServerCatalogV1(), servers: [other] }, 1, true));
            const unrelated = setSessionCapabilitySelectionItemV1({}, 'mcp_server', other.id, 'on').mcp!;
            await screen.update(view({ ...connected, metadata: { ...connected.metadata, mcpSelectionV1: unrelated } }));
            expect(screen.findByTestId('open:mcp:tools')).not.toBeNull();
            if (!boundByTemplate) {
                await act(async () => applyAcknowledgedMcpServerCatalog(catalogScope, { ...emptyMcpServerCatalogV1(), servers: [entry] }, 2, true));
            }
            const desired = setSessionCapabilitySelectionItemV1({}, 'mcp_server', 'session-tools', 'on').mcp!;
            await screen.update(view({ ...connected, metadata: { ...connected.metadata, mcpSelectionV1: desired,
                mcpSelectionRestartRequiredV1: { v: 1, appliedSelection: SessionMcpSelectionV1Schema.parse({}) } } }));
            expect(screen.findByTestId('open:mcp:tools')).not.toBeNull();
            await screen.update(view({ ...connected, metadata: { ...connected.metadata, mcpSelectionV1: desired } }));
            await vi.waitFor(() => expect(screen.findByTestId('open:mcp:tools')).toBeNull());
            await screen.update(view({ ...session, metadata: { ...session.metadata!, mcpSelectionV1: desired } }));
            expect(screen.findByTestId('open:account:github')).not.toBeNull();
            await screen.unmount();
        } finally { await home.dispose(); }
    });
    it('opens the shipped template through the preview Action without a Machine or a marketplace read', async () => {
        const home = await createPlainArtifactHomeFixture('https://bundled-template.test', { currentAccount: true });
        const { source } = listBundledBotTemplates().find(entry => entry.identity.name === 'PR reviewer')!;
        try {
            const { createUiBotTemplateAction } = await import('@/sync/ops/actions/botTemplateActionDeps');
            const { createActionExecutor } = await import('@happier-dev/protocol');
            const account = await captureLazyActionAccountContext(home.home.id);
            try {
                const execute = createUiBotTemplateAction(account, () => {});
                const executor = createActionExecutor({ botTemplateAction: args => execute(args) });
                const context = { surface: 'ui', authority: 'present_user', serverId: home.home.id } as const;
                expect(await executor.execute('template.preview', { source }, context)).toMatchObject({
                    ok: true, result: { source, release: { content: { identity: { name: 'PR reviewer' },
                        workedExample: { request: expect.any(String), reply: expect.any(String) } } } },
                });
                expect(await executor.execute('template.preview', { source: { ...source, contributionId: 'private-file' } }, context))
                    .toMatchObject({ ok: false, errorCode: 'source_unavailable' });
            } finally { account.dispose(); }
        } finally { await home.dispose(); }
    });

    it('opens the ordinary Automations editor with a paused draft for the linked PR', async () => {
        const home = await createPlainArtifactHomeFixture('https://template-pr-prefill.test', { currentAccount: true });
        const account = await captureLazyActionAccountContext(home.home.id);
        try {
            const workflow = BotTemplateSourceWorkflowV1Schema.parse({
                kind: 'sourceBound', key: 'fix-ci', title: 'Fix failing CI',
                source: { name: 'pull request', trigger: { kind: 'ciFailed' } },
                definition: { version: 1, blocks: [{ kind: 'action', id: 'notify', actionId: 'notifications.notify_me',
                    input: { message: { kind: 'literal', value: 'Look at the failed check' } } }] },
            });
            const subject = { kind: 'session' as const, serverId: 'template-pr-home', sessionId: 'copied-bot' };
            const link = { repository: 'example/widgets', number: 7 };
            const screen = await renderScreen(<BotTemplateSourceWorkflowNeeds subject={subject} workflows={[workflow]}
                accountLifetime={account.accountLifetime} pullRequestLinks={[{ ...link, provider: 'github', url: 'https://github.com/example/widgets/pull/7' }]} />);
            await screen.pressByTestIdAsync('bot-template-session-automation:fix-ci');
            const entry = vi.mocked(router.push).mock.calls.at(-1)?.[0];
            expect(entry).toMatchObject({ pathname: '/workflows/[id]', params: { id: 'new', serverId: home.home.id } });
            if (typeof entry !== 'object' || entry === null || !('params' in entry)) throw new Error('Expected the editor draft route');
            const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
            expect(readWorkflowDefinitionDraftSeed(String(entry.params?.definitionDraftSeedId), account.accountLifetime.scope)).toMatchObject({
                definition: workflow.definition, lifetimeSession: { sessionId: subject.sessionId },
                trigger: { kind: 'ciFailed', enabled: false, pullRequest: link },
            });
            await screen.unmount();
        } finally { account.dispose(); await home.dispose(); }
    });

    it('opens a paused template draft for the declared Channel event before there is a source binding', async () => {
        const home = await createPlainArtifactHomeFixture('https://template-event-prefill.test', { currentAccount: true });
        const account = await captureLazyActionAccountContext(home.home.id);
        try {
            const eventRef = { pluginId: 'happier.channel.telegram', localId: 'automation/chat-message-v1' };
            const workflow = BotTemplateSourceWorkflowV1Schema.parse({
                kind: 'sourceBound', key: 'support', title: 'Handle incoming support',
                source: { name: 'Telegram message', trigger: { kind: 'pluginEvent', eventRef } },
                definition: { version: 1, blocks: [{ kind: 'action', id: 'notify', actionId: 'notifications.notify_me',
                    input: { message: { kind: 'literal', value: 'Review the support request' } } }] },
            });
            const subject = { kind: 'session' as const, serverId: 'template-event-home', sessionId: 'copied-bot' };
            const screen = await renderScreen(<BotTemplateSourceWorkflowNeeds subject={subject} workflows={[workflow]}
                accountLifetime={account.accountLifetime} pullRequestLinks={undefined} />);
            await screen.pressByTestIdAsync('bot-template-session-automation:support');
            const entry = vi.mocked(router.push).mock.calls.at(-1)?.[0];
            expect(entry).toMatchObject({ pathname: '/workflows/[id]', params: { id: 'new', serverId: home.home.id } });
            if (typeof entry !== 'object' || entry === null || !('params' in entry)) throw new Error('Expected the editor draft route');
            const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
            const seed = readWorkflowDefinitionDraftSeed(String(entry.params?.definitionDraftSeedId), account.accountLifetime.scope);
            expect(seed).toMatchObject({ definition: workflow.definition, lifetimeSession: { sessionId: subject.sessionId },
                incompleteTriggers: { pending: [{ enabled: false, when: { kind: 'pluginEvent', value: null, eventRef } }], edits: {} } });
            expect(seed?.trigger).toBeUndefined();
            await screen.unmount();
        } finally { account.dispose(); await home.dispose(); }
    });

    it('opens the bundled PR reviewer with its pull request action filter', async () => {
        const home = await createPlainArtifactHomeFixture('https://template-pr-reviewer.test', { currentAccount: true });
        const account = await captureLazyActionAccountContext(home.home.id);
        try {
            const reviewer = listBundledBotTemplates().find(entry => entry.identity.name === 'PR reviewer')!;
            const workflows = (reviewer.content.pausedWorkflows ?? []).filter(workflow => workflow.kind === 'sourceBound');
            const subject = { kind: 'session' as const, serverId: home.home.id, sessionId: 'reviewer' };
            const screen = await renderScreen(<BotTemplateSourceWorkflowNeeds subject={subject} workflows={workflows}
                accountLifetime={account.accountLifetime} pullRequestLinks={undefined} />);
            await screen.pressByTestIdAsync('bot-template-session-automation:pr-reviewer');
            const entry = vi.mocked(router.push).mock.calls.at(-1)?.[0];
            if (typeof entry !== 'object' || entry === null || !('params' in entry)) throw new Error('Expected the editor draft route');
            const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
            const seed = readWorkflowDefinitionDraftSeed(String(entry.params?.definitionDraftSeedId), account.accountLifetime.scope);
            expect(seed?.incompleteTriggers?.pending[0]?.eventSeed?.initialFilter).toEqual({
                v: 1, all: [{ field: '/pullRequest/action', op: 'in', values: ['opened', 'reopened'] }],
            });
            await screen.unmount();
        } finally { account.dispose(); await home.dispose(); }
    });

    it.each([
        { version: '1.0.0', policy: 'allowed', offered: false, reads: 1 },
        { version: '1.1.0', policy: 'allowed', offered: false, reads: 1 },
        { version: '1.2.0', policy: 'allowed', offered: true, reads: 1 },
        { version: '1.2.0', policy: 'pinned', offered: false, reads: 0 },
    ] as const)('uses the addressed BT2 release for $version with $policy policy and exact skipped-version suppression', async ({ version, policy, offered, reads }) => {
        const serverUrl = `https://template-plugin-${version}-${policy}.test`;
        const sourceUrl = `${serverUrl}/catalog.json`;
        const sourceId = deriveMarketplaceSourceId(sourceUrl);
        const catalog = createRegistryPluginCatalogFixture({ sourceUrl, entries: [{ pluginId: 'garden.bot', title: 'Garden',
            version: '9.1.0', botTemplates: [{ id: 'gardener', path: './templates/garden.json' }] }] });
        catalog.entries[0]!.updatePolicy = policy;
        const identity = `srv_plugin_${version.replaceAll('.', '_')}_${policy}`;
        const machine = createMachineFixture({ id: 'garden-carrier', activeAt: Date.now() });
        const machineRow = createPlainMachineRowFixture({ id: machine.id, accountId: 'artifact-account', machine });
        const release = BotTemplateReleaseV1Schema.parse({ v: 1, version, releasedAtMs: 1, changelog: '', content: {
            v: 1, identity: { name: 'Garden', description: '' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Care for herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
            memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] },
        } });
        const previewSources: unknown[] = [];
        await adoptHomeProfile({ descriptor: { serverUrl, homeServerIdentityId: identity, displayName: 'Garden' },
            source: 'manual', suggestedName: 'Garden' });
        const catalogBoundary = createPromptLibraryCatalogBoundary({ records: [{
            key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [{ id: sourceId, title: 'Garden catalog',
                format: 'happier-catalog', kinds: ['plugin'], url: sourceUrl, enabled: true, addedAt: 1 }] },
        }] });
        const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: identity } } });
        const home = await createPlainArtifactHomeFixture(serverUrl, { currentAccount: true, serverFeatures: features,
            handleRequest: async (path, init) => {
            const catalogResponse = await catalogBoundary.handle(path, init);
            if (catalogResponse) return catalogResponse;
            if (path === '/v1/features/authenticated') return Response.json(features);
            if (path === '/catalog.json') return Response.json(catalog);
            if (path === '/v1/machines') return Response.json([machineRow]);
            if (path === '/v1/machines/garden-carrier') return Response.json({ machine: machineRow });
            if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => id === machine.id ? machineRow : null);
            if (path !== '/v1/actions/template.preview') return null;
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(String(init?.body)));
            if (!envelope.input || typeof envelope.input !== 'object' || !('source' in envelope.input)) throw new Error('Expected exact template source');
            previewSources.push(envelope.input.source);
            return Response.json({ v: 1, actionId: 'template.preview', requestId: envelope.requestId,
                execution: { ok: true, result: { source: envelope.input.source, release } } });
        } });
        const account = await captureLazyActionAccountContext(home.home.id);
        try {
            const scope = { serverId: account.serverId, accountId: account.accountId };
            await storage.getState().activateSettingsScope(scope);
            storage.getState().applySettingsForScope(scope, storage.getState().settings, 1);
            // This admitted focused fixture must publish both Account projections on the adopted Home.
            storage.setState({ profileScope: scope });
            storage.getState().applyMachines([{ ...machine, access: machineRow.access }], true, { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
            expect(resolveFreshMachineAdministrationExecutionTarget({ serverIdentityId: identity, machineId: machine.id },
                { accountScope: scope })).not.toBeNull();
            const source = { kind: 'plugin' as const, registryItem: { sourceId, itemId: 'garden.bot', version: '9.0.0' }, contributionId: 'gardener' };
            const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
            const tree = (installedVersion: string) => {
                const shell: AppShellPluginUiProjectionValue = { pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION,
                    installedPackagesById: { 'garden.bot': { id: 'garden.bot', displayName: 'Garden', version: installedVersion,
                        enabled: true, source: { kind: 'registryPackage', locator: 'descriptive-installation' } } } },
                    pluginBrowserProjection: null, phase: 'current', interactionEnabled: true, machineId: machine.id,
                    serverId: account.serverId, platform: 'web', accountLifetime: captureActiveServerAccountScopeLifetime(),
                    reloadConnectedAccountProjection() {}, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables() {} };
                const original = createSessionFixture();
                const session = createSessionFixture({ ...original, id: 'recipient', metadata: { ...original.metadata!, bot: { kind: 'bot' }, work: { templateInstance: { v: 1, source,
                    acceptedVersion: '1.0.0', skippedVersion: '1.1.0', acceptedBase: { serverId: home.home.id, artifactId: 'base' },
                    installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } }, installedPreset: { id: 'template-preset', revision: 1 }, skillIds: {}, mcpServerIds: {}, follow: true } } } });
                return <InjectedAuthProvider credentials={credentials}><AppShellPluginUiProjectionValueProvider value={shell}>
                    <SessionTemplateSection session={session} serverId={account.serverId} />
                </AppShellPluginUiProjectionValueProvider></InjectedAuthProvider>;
            };
            const screen = await renderScreen(tree('9.1.0'));
            if (!offered) await screen.pressByTestIdAsync('bot-template-recipient-row');
            try {
                if (reads) await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Garden'));
                await waitForHomeGovernance(() => offered
                    ? expect(screen.getTextContent()).toContain(version)
                    : expect(screen.findByTestId('bot-template-review-updates')).toBeNull());
            } catch (error) {
                console.error('Plugin follow boundary', { requests: home.requests.map(request => request.path), previewSources,
                    settingsScope: storage.getState().settingsScope, lifetime: captureActiveServerAccountScopeLifetime()?.scope });
                throw error;
            }
            expect(previewSources).toHaveLength(reads);
            if (reads) expect(previewSources[0]).toEqual({ ...source, registryItem: { ...source.registryItem, version: '9.1.0' } });
            if (offered) {
                catalog.entries[0]!.distribution.version = '9.2.0';
                await screen.update(tree('9.2.0'));
                await waitForHomeGovernance(() => expect(previewSources).toHaveLength(2));
                expect(previewSources[1]).toEqual({ ...source, registryItem: { ...source.registryItem, version: '9.2.0' } });
            }
            expect(home.requests.some(request => request.path.startsWith('/v1/artifacts/'))).toBe(false);
            await screen.unmount();
        } finally { account.dispose(); await home.dispose(); }
    });
    it('keeps an unchanged addressed plugin package cold without comparing its version to the template version', async () => {
        const serverUrl = 'https://template-follow-plugin.test';
        const sourceUrl = `${serverUrl}/catalog.json`;
        const sourceId = deriveMarketplaceSourceId(sourceUrl);
        const catalog = createRegistryPluginCatalogFixture({ sourceUrl, entries: [{ pluginId: 'garden.bot', title: 'Garden',
            version: '9.0.0', botTemplates: [{ id: 'gardener', path: './templates/garden.json' }] }] });
        const home = await createPlainPromptLibraryCatalogHomeFixture(serverUrl, {
            key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [{ id: sourceId, title: 'Garden catalog',
                format: 'happier-catalog', kinds: ['plugin'], url: sourceUrl, enabled: true, addedAt: 1 }] },
        }, 'updated', { handleRequest: async path => path === '/catalog.json' ? Response.json(catalog) : null });
        try {
            const source = { kind: 'plugin' as const, registryItem: { sourceId, itemId: 'garden.bot', version: '9.0.0' }, contributionId: 'gardener' };
            const screen = await renderScreen(<BotTemplateRecipientInfo instance={{ v: 1, source, acceptedVersion: '1.0.0',
                acceptedBase: { serverId: home.home.id, artifactId: 'base' }, installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } }, installedPreset: { id: 'template-preset', revision: 1 }, skillIds: {}, mcpServerIds: {}, follow: true }}
                serverId={home.home.id} sessionRef={{ serverId: home.home.id, sessionId: 'recipient' }} />);
            await vi.waitFor(() => expect(screen.findByTestId('bot-template-review-updates')).toBeNull());
            expect(home.requests.some(request => request.path === '/catalog.json')).toBe(true);
            expect(home.requests.some(request => request.path.startsWith('/v1/actions/template.preview'))).toBe(false);
            expect(home.requests.some(request => request.path.startsWith('/v1/artifacts/'))).toBe(false);
            await screen.unmount();
        } finally { await home.dispose(); }
    });
    it('opens only the addressed release header when the source is absent from pushed rows', async () => {
        const home = await createPlainArtifactHomeFixture('https://template-follow-cold.test', { currentAccount: true });
        try {
            const source = { kind: 'artifact' as const, serverId: home.home.id, artifactId: 'cold-source' };
            home.boundary.replaceStoredRow(createPlainArtifactHttpFixture({ id: source.artifactId, isDecrypted: true,
                title: 'Garden', header: { v: 1, kind: BOT_TEMPLATE_ARTIFACT_KIND_V1, state: 'released', title: 'Garden',
                    description: '', version: '1.0.0', changelog: '' }, headerVersion: 1, bodyVersion: 1,
                body: 'Content must stay unread', seq: 1, createdAt: 1, updatedAt: 1 }, 'artifact-account'));
            const screen = await renderScreen(<BotTemplateRecipientInfo instance={{ v: 1, source, acceptedVersion: '1.0.0',
                acceptedBase: { serverId: home.home.id, artifactId: 'base' }, installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } }, installedPreset: { id: 'template-preset', revision: 1 }, skillIds: {}, mcpServerIds: {}, follow: true }}
                serverId={home.home.id} sessionRef={{ serverId: home.home.id, sessionId: 'recipient' }} />);
            await vi.waitFor(() => expect(screen.findByTestId('bot-template-review-updates')).toBeNull());
            const reads = home.requests.filter(request => request.path.startsWith('/v1/artifacts/'));
            expect(reads.length).toBeGreaterThan(0);
            expect(reads.every(request => request.projection === 'headers')).toBe(true);
            await screen.unmount();
        } finally { await home.dispose(); }
    });
    it('uses Community lineage for a legacy Store copy even when its frozen header matches the accepted version', async () => {
        const home = await createPlainArtifactHomeFixture('https://template-follow-store-copy.test', { currentAccount: true });
        try {
            const source = { kind: 'artifact' as const, serverId: home.home.id, artifactId: 'store-copy' };
            await act(async () => { storage.getState().updateArtifact({ id: source.artifactId, sourceServerId: home.home.id,
                isDecrypted: true, title: 'Garden', header: { v: 1, kind: BOT_TEMPLATE_ARTIFACT_KIND_V1, state: 'released', title: 'Garden',
                    description: '', version: '1.0.0', changelog: '', storeCopy: { lineage: {
                        source: { sourceId: 'community', itemId: 'garden-bot', version: '1.0.0' }, baseContentHash: 'a'.repeat(64),
                    } } }, headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }); });
            const sessionRef = { serverId: home.home.id, sessionId: 'recipient' };
            const screen = await renderScreen(<BotTemplateRecipientInfo instance={{ v: 1, source, acceptedVersion: '1.0.0',
                acceptedBase: { serverId: home.home.id, artifactId: 'base' }, installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } }, installedPreset: { id: 'template-preset', revision: 1 }, skillIds: {}, mcpServerIds: {}, follow: true }}
                serverId={home.home.id} sessionRef={sessionRef} />);
            expect(screen.findByTestId('bot-template-review-updates')).not.toBeNull();
            await screen.pressByTestIdAsync('bot-template-review-updates');
            expect(router.push).toHaveBeenCalledWith(buildBotTemplateRecipientRoute({ kind: 'registry', registryItem: {
                sourceId: 'community', itemId: 'garden-bot', version: '1.0.0',
            } }, home.home.id, sessionRef));
            await screen.unmount();
        } finally { await home.dispose(); }
    });
    it.each([true, false])('checks copied Bot freshness through source metadata and preserves nested release offers (Community: %s)', async community => {
        const serverUrl = 'https://template-follow-store-source.test';
        const sourceUrl = `${serverUrl}${community ? '/v1/community-index/catalog.json' : '/templates.json'}`;
        const sourceId = deriveMarketplaceSourceId(sourceUrl);
        const pointer = { sourceId, itemId: 'garden-bot', version: '9' };
        const release = BotTemplateReleaseV1Schema.parse({ v: 1, version: '2.0.0', releasedAtMs: 1, changelog: '', content: {
            v: 1, identity: { name: 'Garden', description: '' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden', instructions: roleInstructionsFromTextV1('Care for herbs'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
            memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] },
        } });
        const { BotTemplateArtifactV1Schema, projectBotTemplateArtifactHeaderV1 } = await import('@happier-dev/protocol/bots/templates/botTemplateV1');
        const artifact = BotTemplateArtifactV1Schema.parse({ v: 1, state: 'released', release });
        const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources',
            value: { v: 2, disabledSourceIds: [], sources: [{ id: sourceId, title: 'Garden catalog', format: 'happier-catalog',
                kinds: ['botTemplate'], url: sourceUrl, enabled: true, addedAt: 1 }] } }] });
        const restrictionReason = 'The published instructions were reported';
        let failure: 'restricted' | 'unreachable' | undefined;
        let latestVersion = '9';
        const reads: string[] = [];
        const home = await createPlainArtifactHomeFixture(serverUrl, { currentAccount: true, handleRequest: async (path, init) => {
            const catalogResponse = await catalog.handle(path, init);
            if (catalogResponse) return catalogResponse;
            const listing = '/v1/community-index/listings/garden-bot';
            const checking = community && path === COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1 && init?.method === 'POST';
            if (!checking && path !== new URL(sourceUrl).pathname && !path.startsWith(listing)) return null;
            reads.push(path);
            if (failure === 'unreachable') return new Response(null, { status: 503 });
            if (checking) {
                return createCommunityIndexUpdatesFixtureResponse(JSON.parse(String(init.body)), slug =>
                    slug !== pointer.itemId ? undefined : failure === 'restricted'
                        ? { slug, status: 'restricted', reason: restrictionReason }
                        : { slug, status: 'live', kind: 'botTemplate', version: latestVersion });
            }
            if (failure === 'restricted') return Response.json({ status: 'restricted', reason: restrictionReason }, { status: 403 });
            const summary = { ...pointer, kind: 'botTemplate', title: 'Garden', version: latestVersion };
            const payload = { kind: 'botTemplate', version: latestVersion, artifactKind: BOT_TEMPLATE_ARTIFACT_KIND_V1,
                header: projectBotTemplateArtifactHeaderV1(artifact), body: JSON.stringify(artifact) };
            if (!community && path === '/templates.json') return Response.json({ v: 1, kind: 'happier-catalog', items: [{ summary, payload }] });
            if (path === listing) return Response.json({ status: 'live', summary, markdownDescription: '',
                galleryKeys: [], cover: null, creatorAccountId: null, versions: [] });
            return Response.json({ fetchedAt: 1, summary, payload });
        } });
        try {
            await home.hydrateAccountSettings();
            const source = { kind: 'registry' as const, registryItem: pointer };
            const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
            let availableVersion: string | null = null;
            const instance = { v: 2 as const, source, acceptedVersion: '1.0.0',
                acceptedBase: { serverId: home.home.id, artifactId: 'base' },
                installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } },
                installedPreset: { id: 'template-preset', revision: 1 }, skillIds: {}, mcpServerIds: {}, follow: true };
            const recipient = (overrides = {}) => <InjectedAuthProvider credentials={credentials}><BotTemplateRecipientInfo instance={{ ...instance, ...overrides }}
                serverId={home.home.id} sessionRef={{ serverId: home.home.id, sessionId: 'recipient' }}
                renderTemplate={facts => { availableVersion = facts.availableVersion; return facts.details; }} /></InjectedAuthProvider>;
            // This Info surface has no refresh control. Exercise the exposed Registry hook's
            // explicit refresh API; navigation alone deliberately retains healthy catalog reads.
            const refreshLegacyCatalog = async () => {
                if (community) return;
                const read = await renderHook(() => useRegistryItem({ kind: 'botTemplate', sourceId, itemId: pointer.itemId }), {
                    wrapper: ({ children }) => <InjectedAuthProvider credentials={credentials}>{children}</InjectedAuthProvider>,
                });
                try {
                    await waitForHomeGovernance(() => expect(read.getCurrent().loading).toBe(false));
                    await act(async () => { await read.getCurrent().refresh(); });
                } finally { await read.unmount(); }
            };
            const unchanged = await renderScreen(recipient());
            await waitForHomeGovernance(() => expect(reads.length).toBeGreaterThan(0));
            await waitForHomeGovernance(() => expect(unchanged.findByTestId('bot-template-review-updates')).toBeNull());
            if (community) expect(reads).toEqual([COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1]);
            else expect(reads).toEqual(['/templates.json']);
            expect(availableVersion).toBeNull();
            expect(home.requests.some(request => request.path.startsWith('/v1/artifacts/'))).toBe(false);
            await unchanged.unmount();

            reads.length = 0;
            latestVersion = '10';
            await refreshLegacyCatalog();
            const changed = await renderScreen(recipient());
            await waitForHomeGovernance(() => expect(availableVersion).toBe('2.0.0'));
            if (community) expect(reads).toEqual([COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1, '/v1/community-index/listings/garden-bot/versions/10']);
            else expect(reads).toEqual(['/templates.json']);
            await changed.unmount();
            const skipped = await renderScreen(recipient({ skippedVersion: '2.0.0' }));
            await waitForHomeGovernance(() => expect(skipped.findByTestId('bot-template-review-updates')).toBeNull());
            expect(skipped.findByTestId('bot-template-review-updates')).toBeNull();
            await skipped.unmount();
            const stopped = await renderScreen(recipient({ follow: false }));
            expect(stopped.findByTestId('bot-template-review-updates')).toBeNull();
            await stopped.unmount();
            for (const nextFailure of ['restricted', 'unreachable'] as const) {
                failure = nextFailure;
                await refreshLegacyCatalog();
                const reopened = await renderScreen(recipient());
                await waitForHomeGovernance(() => expect(reopened.getTextContent()).toContain(nextFailure === 'restricted'
                    ? community ? restrictionReason : 'promptLibrary.registriesStatus.authFailed' : 'unreachable'));
                expect(availableVersion).toBeNull();
                if (community && nextFailure === 'restricted') expect(reopened.findByTestId('bot-template-review-updates')).toBeNull();
                await reopened.unmount();
            }
        } finally { await home.dispose(); }
    });
    it('consumes pushed release headers and suppresses only the accepted or specifically skipped offer', async () => {
        const home = await createPlainArtifactHomeFixture('https://template-follow-header.test', { currentAccount: true });
        try {
            const source = { kind: 'artifact' as const, serverId: home.home.id, artifactId: 'follow-source' };
            const instance = { v: 1 as const, source, acceptedVersion: '1.0.0', skippedVersion: '1.1.0',
                acceptedBase: { serverId: home.home.id, artifactId: 'base' }, installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } }, installedPreset: { id: 'template-preset', revision: 1 }, skillIds: {}, mcpServerIds: {}, follow: true };
            const header = (version: string) => ({ id: source.artifactId, sourceServerId: home.home.id, isDecrypted: true as const,
                title: 'Garden', header: { v: 1, kind: BOT_TEMPLATE_ARTIFACT_KIND_V1, state: 'released', title: 'Garden', description: '', version, changelog: '' },
                headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
            await act(async () => { storage.getState().updateArtifact(header('1.0.0')); });
            const original = createSessionFixture();
            const session = createSessionFixture({ ...original, metadata: { ...original.metadata!, bot: { kind: 'bot' },
                work: { templateInstance: instance } } });
            const screen = await renderScreen(<SessionTemplateSection session={session} serverId={home.home.id} />);
            expect(screen.findByTestId('bot-template-review-updates')).toBeNull();
            await act(async () => { storage.getState().updateArtifact(header('1.1.0')); });
            expect(screen.findByTestId('bot-template-review-updates')).toBeNull();
            await act(async () => { storage.getState().updateArtifact(header('1.2.0')); });
            expect(screen.findByTestId('bot-template-review-updates')).not.toBeNull();
            expect(screen.getTextContent()).toContain('1.2.0');
            expect(screen.getTextContent()).toContain('Garden');
            expect(screen.findByTestId('bot-template-accepted-preview')).toBeNull();
            await screen.pressByTestIdAsync('bot-template-review-updates');
            expect(router.push).toHaveBeenCalledWith(buildBotTemplateRecipientRoute(source, home.home.id,
                { serverId: home.home.id, sessionId: session.id }));
            expect(home.requests.filter(request => request.path.startsWith('/v1/artifacts/'))).toEqual([]);
            await screen.unmount();
        } finally { await home.dispose(); }
    });
    it('stops following from Info without loading the unavailable source or a comparison', async () => {
        const original = createSessionFixture();
        const instance = { v: 1 as const, source: { kind: 'artifact' as const, serverId: 'unavailable-home', artifactId: 'missing-source' },
            acceptedVersion: '1.2.0', acceptedBase: { serverId: 'unavailable-home', artifactId: 'accepted' },
            installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } }, installedPreset: { id: 'template-preset', revision: 1 }, skillIds: {}, mcpServerIds: {}, follow: true };
        const session = createSessionFixture({ ...original, metadata: { ...original.metadata!, bot: { kind: 'bot' },
            work: { templateInstance: instance } } });
        const metadata = createSessionMetadataHttpBoundary(() => ({ [session.id]: session }));
        metadata.replaceSession(session.id, SessionCurrentProjectionRecordV1Schema.parse(createPlainSessionCurrentProjectionRecordFixture({
            id: session.id, metadata: session.metadata!, metadataVersion: session.metadataVersion,
        })));
        const serverUrl = 'https://template-info-stop.test';
        const boundaryErrors: string[] = [];
        const transport = createSessionReadBatchFetchBoundary(async (input, init) => {
            try { return metadata.handle(input, init); }
            catch (error) { boundaryErrors.push(error instanceof Error ? error.stack ?? error.message : String(error)); throw error; }
        });
        const home = await createPlainArtifactHomeFixture(serverUrl, { currentAccount: true,
            handleRequest: (path, init) => transport(new URL(path, serverUrl).href, init) });
        try {
            const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
                <WorkSectionPlacementProvider value="setup">
                    <WorkSectionSetupDisclosureProvider value={{ isExpanded: () => true, setExpanded: () => {} }}>
                        <SessionTemplateSection session={session} serverId={home.home.id} />
                    </WorkSectionSetupDisclosureProvider>
                </WorkSectionPlacementProvider>
            </InjectedAuthProvider>);
            await screen.pressByTestIdAsync('bot-template-recipient-row');
            expect(screen.findByTestId('bot-template-info-stop-following')).not.toBeNull();
            await vi.waitFor(() => expect(screen.findByTestId('bot-template-info-stop-following')?.props['aria-disabled']).not.toBe(true));
            await screen.pressByTestIdAsync('bot-template-info-stop-following');
            await vi.waitFor(() => expect(screen.getTextContent(), JSON.stringify({ boundaryErrors, requests: home.requests.map(r => r.path), codes: screen.findAll(node =>
                typeof node.props.diagnosticCode === 'string').map(node => node.props.diagnosticCode) }))
                .toContain('botTemplateRecipient.independentCopy'));
            expect(screen.findByTestId('bot-template-review-updates')).toBeNull();
            expect(metadata.writes).toContain(session.id);
            expect(home.requests.filter(request => request.path.startsWith('/v1/artifacts/'))).toEqual([]);
            await screen.unmount();
        } finally { await home.dispose(); }
    });
    it('shows an ordinary Plain independent copy without claiming an encryption restriction', async () => {
        const home = await createPlainArtifactHomeFixture('https://template-independent-info.test', { currentAccount: true });
        try {
            const original = createSessionFixture();
            const session = createSessionFixture({ ...original, metadata: { ...original.metadata!, bot: { kind: 'bot' },
                work: { templateInstance: { v: 1, source: { kind: 'artifact', serverId: home.home.id, artifactId: 'source' },
                    acceptedVersion: '1.2.0', acceptedBase: { serverId: home.home.id, artifactId: 'accepted' },
                    installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } }, installedPreset: { id: 'template-preset', revision: 1 }, skillIds: {}, mcpServerIds: {}, follow: false } } } });
            const credentials = await TokenStorage.getCredentialsForServerUrl(home.home.serverUrl);
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
                <WorkSectionPlacementProvider value="setup">
                    <WorkSectionSetupDisclosureProvider value={{ isExpanded: () => true, setExpanded: () => {} }}>
                        <SessionTemplateSection session={session} serverId={home.home.id} />
                    </WorkSectionSetupDisclosureProvider>
                </WorkSectionPlacementProvider>
            </InjectedAuthProvider>);
            await screen.pressByTestIdAsync('bot-template-recipient-row');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('botTemplateRecipient.independentCopy'));
            expect(screen.getTextContent()).toContain('botTemplateRecipient.independentCopy');
            expect(screen.findByTestId('bot-template-review-updates')).toBeNull();
            await screen.unmount();
        } finally { await home.dispose(); }
    });
    // REAL-USER-PASS F9: the row named the template's current (truncated) name instead of whose template it is.
    it("names the author's template and the copy's version in the Template row", async () => {
        const home = await createPlainArtifactHomeFixture('https://template-follow-author.test', { currentAccount: true });
        try {
            const source = { kind: 'artifact' as const, serverId: home.home.id, artifactId: 'author-source' };
            await act(async () => { storage.getState().updateArtifact({ id: source.artifactId, sourceServerId: home.home.id, isDecrypted: true as const,
                ownerDisplayName: 'Leeroy Brun', title: 'Coffee Companion R15 Moss', header: { v: 1, kind: BOT_TEMPLATE_ARTIFACT_KIND_V1,
                    state: 'released', title: 'Coffee Companion R15 Moss', description: '', version: '1.0.0', changelog: '' },
                headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }); });
            const original = createSessionFixture();
            const session = createSessionFixture({ ...original, metadata: { ...original.metadata!, bot: { kind: 'bot' },
                work: { templateInstance: { v: 1, source, acceptedVersion: '1.0.0', acceptedBase: { serverId: home.home.id, artifactId: 'base' },
                    installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } }, installedPreset: { id: 'template-preset', revision: 1 }, skillIds: {}, mcpServerIds: {}, follow: true } } } });
            const screen = await renderScreen(<SessionTemplateSection session={session} serverId={home.home.id} />);
            expect(screen.getTextContent()).toContain('botTemplates.authorsTemplate(author=Leeroy Brun)');
            expect(screen.getTextContent()).toContain('v1.0.0');
            expect(screen.getTextContent()).not.toContain('Coffee Companion R15 Moss');
            await screen.unmount();
        } finally { await home.dispose(); }
    });
    it('offers update review for a following copy in Info', async () => {
        const original = createSessionFixture();
        const session = createSessionFixture({ ...original, metadata: { ...original.metadata!, bot: { kind: 'bot' },
            work: { templateInstance: { v: 1, source: { kind: 'artifact', serverId: 'source-home', artifactId: 'source' },
                acceptedVersion: '1.2.0', acceptedBase: { serverId: 'home', artifactId: 'accepted' }, installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } }, installedPreset: { id: 'template-preset', revision: 1 }, skillIds: {}, mcpServerIds: {}, follow: true } } } });
        const screen = await renderScreen(<WorkSectionPlacementProvider value="setup">
            <WorkSectionSetupDisclosureProvider value={{ isExpanded: () => true, setExpanded: () => {} }}>
                <SessionTemplateSection session={session} serverId="home" />
            </WorkSectionSetupDisclosureProvider>
        </WorkSectionPlacementProvider>);
        await screen.pressByTestIdAsync('bot-template-recipient-row');
        expect(screen.findByTestId('bot-template-review-updates')).not.toBeNull();
        await screen.unmount();
    });
    it('does not offer a drafting turn to a view-only participant or a regular Session', async () => {
        const session = createSessionFixture({ access: createSessionAccessFixture('view'),
            metadata: { path: '/garden', host: 'home', bot: { kind: 'bot' } } });
        const screen = await renderScreen(<SessionTemplateSection session={session} serverId="home" />);
        expect(screen.findByTestId('session-template-section')).toBeNull();
        await screen.update(<SessionTemplateSection session={createSessionFixture()} serverId="home" />);
        expect(screen.findByTestId('session-template-section')).toBeNull();
    });
    it('keeps the author door beside accepted provenance in one disclosure for a copied Bot', async () => {
        const original = createSessionFixture();
        const session = createSessionFixture({ ...original, metadata: { ...original.metadata!, bot: { kind: 'bot' },
            work: { templateInstance: { v: 1, source: { kind: 'artifact', serverId: 'home', artifactId: 'source' },
                acceptedVersion: '1.2.0', acceptedBase: { serverId: 'home', artifactId: 'accepted' }, installedRole: { id: 'template-role', revision: { headerVersion: 1, bodyVersion: 1 } }, installedPreset: { id: 'template-preset', revision: 1 }, skillIds: {}, mcpServerIds: {}, follow: false } } } });
        const screen = await renderScreen(<WorkSectionPlacementProvider value="setup">
            <WorkSectionSetupDisclosureProvider value={{ isExpanded: () => true, setExpanded: () => {} }}>
                <SessionTemplateSection session={session} serverId="home" />
            </WorkSectionSetupDisclosureProvider>
        </WorkSectionPlacementProvider>);
        expect(screen.findByTestId('bot-template-accepted-preview')).toBeNull();
        expect(screen.findByTestId('bot-template-author-door')).toBeNull();
        await screen.pressByTestIdAsync('bot-template-recipient-row');
        expect(screen.getTextContent()).toContain('1.2.0');
        expect(screen.getTextContent()).toContain('botTemplateRecipient.independentCopy');
        expect(screen.findByTestId('bot-template-author-door')).not.toBeNull();
        expect(screen.findByTestId('bot-template-accepted-preview')).not.toBeNull();
        await screen.unmount();
    });
});
