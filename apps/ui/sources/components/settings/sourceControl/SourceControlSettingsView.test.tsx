import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactTestInstance } from 'react-test-renderer';
import { PluginProjectionV2Schema, type PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_METHODS, RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { ProviderConnectionV1Schema } from '@happier-dev/protocol/providers/connections/v1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, ProviderConnectionsCatalogV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { withPopoverWebGlobals } from '@/dev/testkit';
import type { LlmTaskRunnerConfigV1 } from '@happier-dev/protocol/llm/tasks/llmTaskRunnerConfigV1';

import { renderSettingsView as renderSettingsScreen } from '@/dev/testkit/harness/settingsViewHarness';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';
import { createPluginUiResourceProjection } from '@/dev/testkit/fixtures/pluginUiResourceProjection';
import type { ImageBackgroundByKind } from '@/sync/domains/settings/registry/local/localSettingDefinitions.files';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

const COMMIT_MESSAGE_RUNNER = { v: 1, modelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-6-luna' } } satisfies LlmTaskRunnerConfigV1;
const HOME_IDENTITY = 'srv_source_control_target';

const { routerPush } = vi.hoisted(() => ({ routerPush: vi.fn() }));
const imageBackgroundState: { value: ImageBackgroundByKind } = { value: {} };

type FilesDiffPresentationStyleValue = 'split' | 'unified' | undefined;

let filesDiffPresentationStyleValue: FilesDiffPresentationStyleValue = 'split';
let filesDiffSyntaxHighlightingModeValue: 'off' | 'simple' | 'advanced' | undefined = 'off';
let scmRemoteConfirmPolicyValue = 'always';
let scmGitRepoPreferredBackendValue: 'git' | 'sapling' = 'git';
let scmGitRepoPreferredBackendQualifiedIdValue: string | null = null;
const searchParamsState = vi.hoisted(() => ({ value: {} as Record<string, string> }));

installSettingsViewCommonModuleMocks({
    router: async () => ({
        useRouter: () => ({ push: routerPush }),
        usePathname: () => '/settings/source-control',
        useLocalSearchParams: () => searchParamsState.value,
    }),
    storage: 'real',
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        const defaultText = createTextModuleMock();
        return createTextModuleMock({
            translate: (key, params) => {
                if (key === 'settingsSourceControl.backends.defaultDiffItemTitle') {
                    return `settingsSourceControl.backends.defaultDiffItemTitle:${String(params?.backendTitle ?? '')}:${String(params?.diffModeTitle ?? '')}`;
                }
                if (key === 'settingsSourceControl.commitMessageGenerator.backendItemTitle') {
                    return `settingsSourceControl.commitMessageGenerator.backendItemTitle:${String(params?.backendId ?? '')}`;
                }
                if (key === 'settingsSourceControl.page.routing.waiting') {
                    return defaultText.t(key, params);
                }
                return key;
            },
        });
    },
});

type SegmentedControlProps = Readonly<{
    tabs: ReadonlyArray<Readonly<{ id: string; label: string }>>;
    activeTabId: string;
    disabled?: boolean;
    onSelectTab: (id: string) => void;
}>;

/** The segmented control a page row carries (`SegmentedChoiceItem` renders it as the row's control). */
function segmentedControl(row: ReactTestInstance | null): SegmentedControlProps {
    const item = row?.props.rightElement ? row : row?.findAll(node => React.isValidElement(node.props.rightElement))[0];
    const control = item?.props.rightElement;
    if (!React.isValidElement<SegmentedControlProps>(control) || !Array.isArray(control.props.tabs)) {
        throw new Error('row has no segmented control');
    }
    return control.props;
}

// Home HTTP and daemon Socket RPC are the boundaries; settings, selection, projection and Actions stay real.
const { createProviderConnectionViewFixture, createProviderConnectionsDescribeFixture, createProviderSettingsAccountHarness, createProviderSettingsHarness, installBundledProviderDeclarationsRpcBoundary, installProviderConnectionsCatalogHttpBoundary, installProviderSettingsRpcBoundary } = await import('@/dev/testkit/harness/providerSettingsHarness');
const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
const { storage } = await import('@/sync/domains/state/storage');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { clearDaemonMergedProjectionCacheForTests, loadDaemonMergedProjectionCacheEntry, readObservedDaemonMergedProjectionCacheEntry } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
const { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } = await import('@/sync/domains/machines/administration/selectionPreferences');
const { standardCleanup } = await import('@/dev/testkit/cleanup/standardCleanup');
const machine = createMachineFixture({ id: 'machine-target', activeAt: Date.now(), presenceProtocolVersion: 1,
    metadata: createMachineMetadataFixture({ displayName: 'Machine Target', host: 'target.local', platform: 'linux' }) });
const rpc = createProviderSettingsHarness({ machines: [machine] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
let projection: PluginProjectionV2 | null = null;
let projectionPending = false;
let projectionFailure = false;
let accountRestored = false;

function viewSettings() {
    return settingsParse({ ...storage.getState().settings,
        'scm.diffSummary.enabled': false, 'scm.diffSummary.prefetch': false, 'scm.diffSummary.runnerV1': null,
        scmCommitStrategy: 'atomic', scmGitRepoPreferredBackend: scmGitRepoPreferredBackendValue,
        scmGitRepoPreferredBackendQualifiedId: scmGitRepoPreferredBackendQualifiedIdValue,
        scmRemoteConfirmPolicy: scmRemoteConfirmPolicyValue, scmPushRejectPolicy: 'prompt_fetch',
        scmDefaultDiffModeByBackend: {}, filesDiffSyntaxHighlightingMode: filesDiffSyntaxHighlightingModeValue,
        filesDiffRendererMode: 'pierre', filesDiffPresentationStyle: filesDiffPresentationStyleValue,
        filesChangedFilesRowDensity: 'comfortable', showLineNumbers: true, showLineNumbersInToolViews: false,
        wrapLinesInDiffs: false, scmCommitMessageGeneratorEnabled: true,
        scmCommitMessageGeneratorRunnerV1: COMMIT_MESSAGE_RUNNER, scmCommitMessageGeneratorInstructions: '',
    });
}

async function restoreViewAccount() {
    if (accountRestored) return;
    await account.restore({ currentAccount: true, serverIdentityId: HOME_IDENTITY, machines: [machine], settings: viewSettings() });
    await account.selectMachine(account.serverId, machine.id, MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.sourceControl);
    accountRestored = true;
}

async function primeRetainedProjection(value: PluginProjectionV2) {
    projection = value;
    await restoreViewAccount();
    await loadDaemonMergedProjectionCacheEntry({ machineId: machine.id, serverId: account.serverId,
        accountLifetime: captureActiveServerAccountScopeLifetime(), sections: 'complete' });
    projectionPending = true;
    publishMachineContributionRegistryProjectionInvalidation({ machineId: machine.id, serverId: account.serverId }, 'authority');
}

async function renderView(element: React.ReactElement) {
    await restoreViewAccount();
    storage.getState().applyLocalSettings({ filesImageBackgroundByKind: imageBackgroundState.value });
    const screen = await renderSettingsScreen(element);
    if (!projectionPending && !projectionFailure && screen.findRowByTitle('settingsSourceControl.page.commitStrategy.title')) await vi.waitFor(() => {
        expect(readObservedDaemonMergedProjectionCacheEntry({ machineId: machine.id, serverId: account.serverId,
            accountLifetime: captureActiveServerAccountScopeLifetime() })?.kind).toBe(projection ? 'ready' : 'unsupported');
    });
    return screen;
}

afterEach(async () => {
    standardCleanup();
    clearDaemonMergedProjectionCacheForTests();
    await account.reset();
});

const [{ ReviewDetailHost }, { ReviewDetailView }] = await Promise.all([
    import('@/components/reviews/detail/ReviewDetailHost'),
    import('@/components/reviews/detail/ReviewDetailView'),
]);
const { SourceControlSettingsView } = await import('./SourceControlSettingsView');
const { Item } = await import('@/components/ui/lists/Item');
const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { AgentInputChipPickerPopover } = await import('@/components/sessions/agentInput/components/AgentInputChipPickerPopover');
const { LLM_TASK_RUNNER_AUTO_OPTION_ID } = await import('@/components/settings/llmTasks/LlmTaskRunnerPicker');

describe('SourceControlSettingsView', () => {
    it('keeps off-Home commit repair from writing the active Account identity', async () => {
        await restoreViewAccount();
        const { GitIdentitySetting } = await import('./GitIdentitySetting');
        const onSaved = vi.fn(async () => {});
        const screen = await renderView(<GitIdentitySetting presentation="commit" serverId="another-home"
            initialValue={{ name: 'Alex Hosting', email: 'alex@hosting.test' }} onSaved={onSaved} />);
        try {
            expect(screen.findByTestId('settings.sourceControl.gitIdentity.save')!.props.disabled).toBe(true);
            expect(storage.getState().settings.scmGitIdentity).toBeNull();
            expect(onSaved).not.toHaveBeenCalled();
        } finally { await screen.unmount(); }
    });
    it('repairs a missing commit identity with hosting prefill through the same Settings Action before continuing', async () => {
        await restoreViewAccount();
        const { GitIdentitySetting } = await import('./GitIdentitySetting');
        const continueCommit = vi.fn(async () => {
            expect(storage.getState().settings.scmGitIdentity).toEqual({ name: 'Alex Hosting', email: 'alex@hosting.test' });
        });
        const screen = await renderView(<GitIdentitySetting presentation="commit"
            initialValue={{ name: 'Alex Hosting', email: 'alex@hosting.test' }} onSaved={continueCommit} />);
        try {
            expect(screen.findByTestId('settings.sourceControl.gitIdentity.name')!.props.value).toBe('Alex Hosting');
            expect(screen.findByTestId('settings.sourceControl.gitIdentity.email')!.props.value).toBe('alex@hosting.test');
            expect(storage.getState().settings.scmGitIdentity).toBeNull();
            await act(async () => screen.findByTestId('settings.sourceControl.gitIdentity.email')!.props.onChangeText(''));
            expect(screen.findByTestId('settings.sourceControl.gitIdentity.save')!.props.disabled).toBe(true);
            await act(async () => screen.findByTestId('settings.sourceControl.gitIdentity.email')!.props.onChangeText('alex@hosting.test'));
            await act(async () => screen.findByTestId('settings.sourceControl.gitIdentity.name')!.props.onChangeText('<invalid>'));
            expect(screen.findByTestId('settings.sourceControl.gitIdentity.save')!.props.disabled).toBe(true);
            await act(async () => screen.findByTestId('settings.sourceControl.gitIdentity.name')!.props.onChangeText('Alex Hosting'));
            await screen.pressByTestIdAsync('settings.sourceControl.gitIdentity.save');
            await vi.waitFor(() => expect(continueCommit).toHaveBeenCalledOnce());
        } finally { await screen.unmount(); }
    });
    it('saves both Git identity fields together and allows clearing the preference', async () => {
        await restoreViewAccount();
        const screen = await renderView(<SourceControlSettingsView />);
        try {
            const name = screen.findByTestId('settings.sourceControl.gitIdentity.name');
            const email = screen.findByTestId('settings.sourceControl.gitIdentity.email');
            expect(name).not.toBeNull();
            expect(email).not.toBeNull();
            // Nothing is typed yet, so there is nothing to save and nothing to cancel.
            expect(screen.findByTestId('settings.sourceControl.gitIdentity.save')!.props.disabled).toBe(true);
            expect(screen.findByTestId('settings.sourceControl.gitIdentity.cancel')!.props.disabled).toBe(true);
            await act(async () => {
                name!.props.onChangeText('Alex Example');
                email!.props.onChangeText('alex@example.test');
            });
            expect(screen.findByTestId('settings.sourceControl.gitIdentity.cancel')!.props.disabled).toBe(false);
            expect(storage.getState().settings.scmGitIdentity).toBeNull();
            await screen.pressByTestIdAsync('settings.sourceControl.gitIdentity.save');
            await vi.waitFor(() => expect(storage.getState().settings.scmGitIdentity).toEqual({
                name: 'Alex Example', email: 'alex@example.test',
            }));
            await act(async () => {
                screen.findByTestId('settings.sourceControl.gitIdentity.name')!.props.onChangeText('');
                screen.findByTestId('settings.sourceControl.gitIdentity.email')!.props.onChangeText('');
            });
            await screen.pressByTestIdAsync('settings.sourceControl.gitIdentity.save');
            await vi.waitFor(() => expect(storage.getState().settings.scmGitIdentity).toBeNull());
        } finally { await screen.unmount(); }
    });
    it('discovers the Review quality preference through the Settings Action', async () => {
        await restoreViewAccount();
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const scope = storage.getState().settingsScope!;
        const result = await createDefaultActionExecutor().execute('settings.list', {
            pageId: 'sourceControl',
        }, { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId });
        expect(result).toMatchObject({ ok: true, result: { items: expect.arrayContaining([
            expect.objectContaining({ anchor: 'sourceControl.reviewQualityAggregation', readable: true, writable: true,
                allowedValues: ['lowest', 'median'] }),
        ]) } });
    });

    it('shows why changing the Review quality preference is refused when the Settings Action is off', async () => {
        const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
        await account.restore({ currentAccount: true, serverIdentityId: HOME_IDENTITY, machines: [machine], settings: {
            ...viewSettings(), reviewQualityAggregation: 'lowest', actionsSettingsV1: ActionsSettingsV1Schema.parse({
                v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } },
            }),
        } });
        accountRestored = true;
        const { Modal } = await import('@/modal');
        const alert = vi.spyOn(Modal, 'alert');
        const screen = await renderView(<SourceControlSettingsView />);
        try {
            await screen.pressByTestIdAsync('settings.sourceControl.reviewQualityAggregation:median');
            await vi.waitFor(() => expect(alert).toHaveBeenCalled());
            expect(storage.getState().settings.reviewQualityAggregation).toBe('lowest');
        } finally {
            await screen.unmount();
            alert.mockRestore();
        }
    });

    it('changes the open Review Host from the lowest score to the median through the mounted Settings control', async () => {
        const artifact: DecryptedArtifact = {
            id: 'quality-review', title: 'Quality Review', isDecrypted: true,
            header: { kind: 'review.v1', v: 1, reviewId: 'quality-review', title: 'Quality Review' },
            body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2,
                reviewerIds: ['a', 'b'], runs: [], reviewerQuality: [
                    { reviewerId: 'a', score: 1, rationale: 'Problems remain' },
                    { reviewerId: 'b', score: 5, rationale: 'Ready' },
                ] }] }),
            access: 'owner', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        };
        await restoreViewAccount();
        const addressedScope = captureActiveServerAccountScopeLifetime()?.scope;
        if (!addressedScope) throw new Error('Expected the mounted Settings Account');
        rpc.intercept(RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_LIST, async () => ({ success: true, results: [], count: 0, bytes: 0 }));
        const screen = await renderView(<>
            <SourceControlSettingsView />
            <ReviewDetailHost artifact={artifact} addressedScope={addressedScope} bodyState="ready" onRetry={() => {}} />
        </>);
        const readQuality = () => screen.tree.findByType(ReviewDetailView).props.quality;
        expect(readQuality()).toMatchObject({ aggregation: 'lowest', score: 1 });
        await screen.pressByTestIdAsync('settings.sourceControl.reviewQualityAggregation:median');
        await vi.waitFor(() => {
            expect(storage.getState().settings.reviewQualityAggregation).toBe('median');
            expect(readQuality()).toMatchObject({ aggregation: 'median', score: 3 });
        });
    });

    it('keeps contributed resource opening available with SCM writes disabled', async () => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY', 'scm.writeOperations');
        try {
            const screen = await renderView(
                <AppShellPluginUiProjectionValueProvider value={{
                    pluginUiProjection: createPluginUiResourceProjection(), pluginBrowserProjection: null,
                    phase: 'current', interactionEnabled: true, machineId: 'machine-1', serverId: 'server-1', platform: 'web',
                    accountLifetime: null, clientExecutableActivation: { status: 'ready' },
                    reloadClientExecutables() {}, reloadConnectedAccountProjection() {},
                }}>
                    <SourceControlSettingsView />
                </AppShellPluginUiProjectionValueProvider>,
            );
            expect(screen.findRowByTitle('sessionGitPullRequest.settings.resourceOpenTitle')).not.toBeNull();
            expect(screen.findRowByTitle('settingsSourceControl.remoteConfirmation.confirmBeforePushing.title')).toBeNull();
        } finally {
            vi.unstubAllEnvs();
        }
    });
    it('keeps the Files editor reachable without exposing SCM-write controls when SCM writes are disabled', async () => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY', 'scm.writeOperations');
        try {
            const screen = await renderView(React.createElement(SourceControlSettingsView));
            expect(screen.findRowByTitle('settingsSourceControl.editorAutoSave')).not.toBeNull();
            expect(screen.findRowByTitle('settingsSourceControl.page.commitStrategy.title')).toBeNull();
            expect(screen.findRowByTitle('settingsAppearance.showLineNumbersInDiffs')).toBeNull();
            expect(screen.findRowByTitle('settingsSourceControl.remoteConfirmation.confirmBeforePushing.title')).toBeNull();
        } finally {
            vi.unstubAllEnvs();
        }
    });
    it('reveals each Files preference from settings search when SCM writes are disabled', async () => {
        const { SOURCE_CONTROL_SETTINGS } = await import('./sourceControlSettings');
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY', 'scm.writeOperations');
        try {
            const { trackAgentEdits, askWithoutSessionTarget, imageBackground } = SOURCE_CONTROL_SETTINGS.settings;
            for (const setting of [trackAgentEdits, askWithoutSessionTarget, imageBackground]) {
                searchParamsState.value = { setting: setting.anchor };
                const screen = await renderView(<SourceControlSettingsView />);
                try {
                    expect(screen.findRowByTitle(setting.titleKey)).not.toBeNull();
                    expect(screen.findAllHostsByTestId(`setting-reveal.${setting.anchor}`)).toHaveLength(1);
                    expect(screen.findRowByTitle('settingsSourceControl.page.commitStrategy.title')).toBeNull();
                    expect(screen.findRowByTitle('settingsAppearance.showLineNumbersInDiffs')).toBeNull();
                } finally {
                    await screen.unmount();
                }
            }
        } finally {
            searchParamsState.value = {};
            vi.unstubAllEnvs();
        }
    });
    it('turns the Walkthrough controls off together while Explain changes is off', async () => {
        const screen = await renderView(React.createElement(SourceControlSettingsView));
        try {
            expect(screen.findByTestId('settings.sourceControl.outputLanguage')!.props.disabled).toBe(true);
            screen.pressRowByTitle('walkthroughSettings.enabled');
            await vi.waitFor(() => expect(storage.getState().settings['scm.diffSummary.enabled']).toEqual(true));
            await vi.waitFor(() => expect(screen.findByTestId('settings.sourceControl.outputLanguage')!.props.disabled).toBeFalsy());
        } finally { await screen.unmount(); }
    });
    it('writes explicit explain preferences but does not offer prefetch without an eligible selected model', async () => {
        const screen = await renderView(React.createElement(SourceControlSettingsView));
        screen.pressRowByTitle('walkthroughSettings.enabled');
        screen.pressRowByTitle('walkthroughSettings.prefetch');
        await vi.waitFor(() => expect(storage.getState().settings['scm.diffSummary.enabled']).toEqual(true));
        expect(storage.getState().settings['scm.diffSummary.prefetch']).toBe(false);
    });
    beforeEach(async () => {
        filesDiffPresentationStyleValue = 'split';
        filesDiffSyntaxHighlightingModeValue = 'off';
        scmGitRepoPreferredBackendValue = 'git';
        scmGitRepoPreferredBackendQualifiedIdValue = null;
        imageBackgroundState.value = {};
        projection = null;
        projectionPending = false;
        projectionFailure = false;
        accountRestored = false;
        rpc.reset();
        rpc.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, async () => {
            if (projectionPending) return new Promise<never>(() => {});
            if (projectionFailure) throw new Error('Projection read failed');
            if (!projection) throw new RpcError('Unsupported projection', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
            return { protocolVersion: 1, projection };
        });
    });

    it('offers and saves editor suggestion providers from the Account settings Home', async () => {
        await restoreViewAccount();
        const settingsScope = storage.getState().settingsScope;
        const contributionKey = 'happier.provider.ollama/ollama';
        const focused = ProviderConnectionV1Schema.parse({ v: 1, id: 'pc_focused',
            source: { kind: 'contribution', contributionKey }, role: 'named',
            displayName: 'Focused Ollama', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 });
        const other = ProviderConnectionV1Schema.parse({ ...focused, id: 'pc_other', displayName: 'Other Ollama' });
        const catalog = (connection: typeof focused) => ProviderConnectionsCatalogV1Schema.parse({
            ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [connection],
        });
        const otherServerId = await account.addHome({ name: 'Other Home', serverUrl: 'https://files-provider-other.test',
            serverIdentityId: 'srv_files_provider_other', accountId: 'other-account', active: false, machines: [machine] });
        installProviderConnectionsCatalogHttpBoundary({ home: account.home, serverId: account.serverId, catalog: catalog(focused) });
        installProviderConnectionsCatalogHttpBoundary({ home: account.home, serverId: otherServerId, catalog: catalog(other) });
        installBundledProviderDeclarationsRpcBoundary(rpc);
        rpc.intercept(RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE, async () => createProviderConnectionsDescribeFixture({
            connections: [createProviderConnectionViewFixture({ connectionId: other.id, contributionKey,
                displayName: other.displayName, providerName: 'Ollama', revision: 1 })],
        }));
        await account.selectMachine(otherServerId, machine.id, MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.sourceControl);

        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { SOURCE_CONTROL_SETTINGS } = await import('./sourceControlSettings');
        const restorePopoverGlobals = withPopoverWebGlobals();
        const screen = await renderSettingsScreen(<SourceControlSettingsView />);
        try {
            const providerMenu = () => screen.findAllByType(DropdownMenu).find(menu =>
                menu.props.itemTrigger?.itemProps?.testID === SOURCE_CONTROL_SETTINGS.settings.aiSuggestionsProvider.anchor)!;
            await act(async () => providerMenu().props.onOpenChange(true));
            await vi.waitFor(() => expect(providerMenu().props.items.map((row: { id: string }) => row.id)).toEqual([focused.id]));
            expect(providerMenu().props.items[0].disabled).toBe(false);
            expect(rpc.state.requests.some(request => request.method === RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE)).toBe(false);
            const previousPolicy = storage.getState().settings.filesEditorAiSuggestionsV1;
            await act(async () => providerMenu().props.onSelect(other.id));
            expect(storage.getState().settings.filesEditorAiSuggestionsV1).toEqual(previousPolicy);
            await act(async () => providerMenu().props.onSelect(focused.id));
            await vi.waitFor(() => expect(storage.getState().settings.filesEditorAiSuggestionsV1.connectionId).toBe(focused.id));
            expect(storage.getState().settingsScope).toEqual(settingsScope);
        } finally {
            await screen.unmount();
            restorePopoverGlobals();
        }
    });

    it('reads the SCM contribution catalog from the Administration-selected exact target', async () => {
        await renderView(React.createElement(SourceControlSettingsView));

        expect(rpc.state.requests).toEqual(expect.arrayContaining([expect.objectContaining({
            machineId: machine.id, serverId: HOME_IDENTITY,
            method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
        })]));
    });

    it('uses the active daemon SCM projection for backend selection, settings, and hosting authentication', async () => {
        routerPush.mockClear();
        projection = PluginProjectionV2Schema.parse({
                    v: 2,
                    generation: 41,
                    // The parsed projection always carries agentsById (schema default).
                    agentsById: {},
                    installedPackagesById: {},
                    actionsById: {},
                    resourcesById: {},
                    settingsById: {},
                    familiesById: {
                        scmBackends: {
                            family: 'scmBackends',
                            entriesById: {
                                'acme.scm/stacked': {
                                    id: 'acme.scm/stacked',
                                    localId: 'stacked',
                                    pluginId: 'acme.scm',
                                    title: 'Acme Stacked SCM',
                                    description: 'Packed stacked-change backend',
                                    capabilities: ['detect', 'status', 'diff', 'commit'],
                                },
                            },
                        },
                        scmHostingProviders: {
                            family: 'scmHostingProviders',
                            entriesById: {
                                'acme.scm/forge-cloud': {
                                    id: 'acme.scm/forge-cloud',
                                    localId: 'forge-cloud',
                                    pluginId: 'acme.scm',
                                    displayName: 'Acme Forge Cloud',
                                    description: 'Authenticate the packed forge provider',
                                    authService: { pluginId: 'acme.scm', localId: 'forge-account' },
                                    capabilities: { pullRequests: { list: true, get: true, create: true } },
                                },
                                'acme.scm/forge-enterprise': {
                                    id: 'acme.scm/forge-enterprise',
                                    localId: 'forge-enterprise',
                                    pluginId: 'acme.scm',
                                    displayName: 'Acme Forge Enterprise',
                                    description: 'Authenticate the packed enterprise forge provider',
                                    authService: { pluginId: 'acme.scm', localId: 'forge-account' },
                                    capabilities: { pullRequests: { list: true, get: true, create: true } },
                                },
                            },
                        },
                        connectedAccounts: {
                            family: 'connectedAccounts',
                            entriesById: {
                                'acme.scm/forge-account': {
                                    id: 'forge-account',
                                    serviceId: 'forge-cloud',
                                    pluginId: 'acme.scm',
                                    provenance: 'external',
                                    sourceKind: 'packed',
                                    title: 'Acme Forge account',
                                    authentication: {
                                        defaultModeId: 'token',
                                        modes: [{ id: 'token', kind: 'manual', outcomeReconciliation: 'none',
                                            fields: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: true }] }],
                                    },
                                    capabilities: ['scmHostingToken'],
                                    availability: { state: 'available', reason: 'resolved' },
                                    diagnostics: [],
                                },
                            },
                        },
                    },
                    diagnostics: [],
                });

        const screen = await renderView(React.createElement(SourceControlSettingsView));

        const routing = segmentedControl(screen.findRowByTitle('settingsSourceControl.page.routing.rowTitle'));
        expect(routing.tabs.map((tab) => tab.label)).toEqual(['Acme Stacked SCM']);

        // A backend with a single diff mode states it rather than offering a one-option choice.
        const defaultDiff = screen.findAllByType(Item).find(node => node.props.testID === 'settings.sourceControl.backend.acme.scm/stacked.defaultDiff');
        expect(defaultDiff?.props.detail).toBe('settingsSourceControl.diffMode.pending');

        expect(screen.findRowByTitle('Acme Forge Enterprise')).toBeTruthy();
        screen.pressRowByTitle('Acme Forge Enterprise');
        expect(routerPush).toHaveBeenCalledWith({
            pathname: '/(app)/settings/connected-services/connect',
            params: { service: 'acme.scm/forge-account', serverIdentityId: HOME_IDENTITY, machineId: machine.id },
        });

    });

    it('keeps a persisted legacy built-in preference selected after daemon projection qualification', async () => {
        projection = PluginProjectionV2Schema.parse({
                    v: 2,
                    generation: 42,
                    // The parsed projection always carries agentsById (schema default).
                    agentsById: {},
                    familiesById: {
                        scmBackends: {
                            family: 'scmBackends',
                            entriesById: {
                                'happier.scm.backend.git/git': {
                                    id: 'happier.scm.backend.git/git',
                                    localId: 'git',
                                    pluginId: 'happier.scm.backend.git',
                                    title: 'Git',
                                },
                            },
                        },
                        scmHostingProviders: {
                            family: 'scmHostingProviders',
                            entriesById: {},
                        },
                    },
                });

        const screen = await renderView(React.createElement(SourceControlSettingsView));
        const routing = segmentedControl(screen.findRowByTitle('settingsSourceControl.page.routing.rowTitle'));

        expect(routing.tabs.map((tab) => tab.label)).toEqual(['Git']);
        expect(routing.activeTabId).toBe('happier.scm.backend.git/git');
    });

    it('offers the projected built-in backend beside the qualified selection', async () => {
        scmGitRepoPreferredBackendQualifiedIdValue = 'acme.scm/stacked';
        projection = PluginProjectionV2Schema.parse({
                    v: 2,
                    generation: 43,
                    // The parsed projection always carries agentsById (schema default).
                    agentsById: {},
                    familiesById: {
                        scmBackends: {
                            family: 'scmBackends',
                            entriesById: {
                                'acme.scm/stacked': {
                                    id: 'acme.scm/stacked',
                                    localId: 'stacked',
                                    pluginId: 'acme.scm',
                                    title: 'Acme Stacked SCM',
                                },
                                'happier.scm.backend.git/git': {
                                    id: 'happier.scm.backend.git/git',
                                    localId: 'git',
                                    pluginId: 'happier.scm.backend.git',
                                    title: 'Git',
                                },
                            },
                        },
                        scmHostingProviders: {
                            family: 'scmHostingProviders',
                            entriesById: {},
                        },
                    },
                });

        const screen = await renderView(React.createElement(SourceControlSettingsView));
        const routing = segmentedControl(screen.findRowByTitle('settingsSourceControl.page.routing.rowTitle'));

        expect(routing.activeTabId).toBe('acme.scm/stacked');
        expect(routing.tabs.map((tab) => tab.id)).toContain('happier.scm.backend.git/git');
    });

    it.each(['loading', 'failed'] as const)('retains projected SCM metadata without claiming offline while the authoritative daemon projection is %s', async (phase) => {
        scmGitRepoPreferredBackendQualifiedIdValue = 'acme.scm/stale';
        await primeRetainedProjection(PluginProjectionV2Schema.parse({
                    v: 2,
                    generation: 40,
                    // The parsed projection always carries agentsById (schema default).
                    agentsById: {},
                    familiesById: {
                        scmBackends: {
                            family: 'scmBackends',
                            entriesById: {
                                'acme.scm/stale': {
                                    id: 'acme.scm/stale',
                                    localId: 'stale',
                                    pluginId: 'acme.scm',
                                    title: 'Acme Stale SCM',
                                },
                            },
                        },
                        scmHostingProviders: {
                            family: 'scmHostingProviders',
                            entriesById: {},
                        },
                    },
                }));

        if (phase === 'failed') {
            projectionPending = false;
            projectionFailure = true;
        }

        const screen = await renderView(React.createElement(SourceControlSettingsView));
        if (phase === 'failed') await vi.waitFor(() => {
            expect(readObservedDaemonMergedProjectionCacheEntry({ machineId: machine.id, serverId: account.serverId,
                accountLifetime: captureActiveServerAccountScopeLifetime() })?.kind).toBe('error');
        });

        const retainedRow = screen.findAllByType(Item).find(node => node.props.title === 'settingsSourceControl.page.routing.rowTitle') ?? null;
        const retained = segmentedControl(retainedRow);
        expect(retained.tabs.map((tab) => tab.label)).toEqual(['Acme Stale SCM']);
        expect(retained.disabled).toBe(true);
        expect(retainedRow?.props.disabled).toBe(true);
        expect(retainedRow?.props.subtitle).toBe('common.unavailable');
    });

    it('says what the backend choice waits for instead of rendering an empty section', async () => {
        projectionPending = true;

        const screen = await renderView(React.createElement(SourceControlSettingsView));

        expect(screen.findRowByTitle('settingsSourceControl.page.routing.rowTitle')).toBeNull();
        const scopeState = screen.findAllByType(Item).find(node => node.props.testID === 'settings.sourceControl.routing.scopeState');
        expect(scopeState?.props.title).toBe('settingsSourceControl.page.routing.waiting(machine=Machine Target)');
        expect(scopeState?.props.subtitle).toBe('settingsSourceControl.page.routing.waitingDescription');
    });

    it('renders commit strategy options and updates setting when selected', async () => {
        filesDiffPresentationStyleValue = 'split';
        const screen = await renderView(React.createElement(SourceControlSettingsView));

        const strategy = segmentedControl(screen.findRowByTitle('settingsSourceControl.page.commitStrategy.title'));
        expect(strategy.tabs.map((tab) => tab.id)).toEqual(['atomic', 'git_staging']);
        expect(strategy.activeTabId).toBe('atomic');
        const routing = segmentedControl(screen.findRowByTitle('settingsSourceControl.page.routing.rowTitle'));
        expect(routing.tabs.map((tab) => tab.label)).toEqual(['settingsSourceControl.page.routing.git', 'settingsSourceControl.page.routing.sapling']);
        expect(screen.findRowByTitle('settingsSourceControl.remoteConfirmation.confirmBeforePulling.title')).toBeTruthy();
        act(() => strategy.onSelectTab('git_staging'));
        await vi.waitFor(() => expect(storage.getState().settings['scmCommitStrategy']).toEqual('git_staging'));
    });

    it('defaults diff presentation style to unified when the setting is missing', async () => {
        filesDiffPresentationStyleValue = undefined;
        const screen = await renderView(React.createElement(SourceControlSettingsView));
        const layout = segmentedControl(screen.findRowByTitle('settingsSourceControl.page.files.layout'));

        expect(layout.tabs.map((tab) => tab.id)).toEqual(['unified', 'split']);
        expect(layout.activeTabId).toBe('unified');
    });

    it('marks one default-diff row when search opens it, however many backends show one', async () => {
        searchParamsState.value = { setting: 'sourceControl.backendDefaultDiff' };
        try {
            const screen = await renderView(React.createElement(SourceControlSettingsView));
            // Git and Sapling both render the row; only one carries the anchor.
            expect(screen.findAllByType(Item).find(node => node.props.testID === 'settings.sourceControl.backend.git.defaultDiff')).toBeTruthy();
            expect(screen.findAllByType(Item).find(node => node.props.testID === 'settings.sourceControl.backend.sapling.defaultDiff')).toBeTruthy();
            expect(screen.findAllByTestId('setting-reveal.sourceControl.backendDefaultDiff').filter((node) => typeof node.type === 'string')).toHaveLength(1);
        } finally {
            searchParamsState.value = {};
        }
    });

    it('only renders backend-supported default diff modes', async () => {
        const screen = await renderView(React.createElement(SourceControlSettingsView));
        const git = await vi.waitFor(() => segmentedControl(screen.findAllByType(Item).find(node => node.props.testID === 'settings.sourceControl.backend.git.defaultDiff') ?? null));
        expect(git.tabs.map((tab) => tab.id)).toContain('included');
        // When no snapshot/capabilities are available yet, Sapling conservatively only advertises "pending".
        const sapling = screen.findAllByType(Item).find(node => node.props.testID === 'settings.sourceControl.backend.sapling.defaultDiff');
        expect(sapling?.props.rightElement).toBeFalsy();
        expect(sapling?.props.detail).toBe('settingsSourceControl.diffMode.pending');
    });

    it('shows the canonical highlighting default when the stored mode is unset', async () => {
        filesDiffSyntaxHighlightingModeValue = undefined;
        const screen = await renderView(React.createElement(SourceControlSettingsView));
        const control = segmentedControl(screen.findRowByTitle('settingsSourceControl.page.files.highlighting'));
        expect(control.activeTabId).toBe('advanced');
    });

    it('allows updating diff syntax highlighting mode', async () => {

        const screen = await renderView(React.createElement(SourceControlSettingsView));
        const control = segmentedControl(screen.findRowByTitle('settingsSourceControl.page.files.highlighting'));
        expect(control.tabs.map((tab) => tab.id)).toContain('simple');
        act(() => control.onSelectTab('simple'));

        await vi.waitFor(() => expect(storage.getState().settings['filesDiffSyntaxHighlightingMode']).toEqual('simple'));
    });

    it('allows updating files diff renderer mode', async () => {

        const screen = await renderView(React.createElement(SourceControlSettingsView));
        const control = segmentedControl(screen.findRowByTitle('settingsSourceControl.page.files.renderer'));
        expect(control.tabs.map((tab) => tab.id)).toContain('happier');
        act(() => control.onSelectTab('happier'));

        await vi.waitFor(() => expect(storage.getState().settings['filesDiffRendererMode']).toEqual('happier'));
    });

    it('allows updating diff presentation style', async () => {

        const screen = await renderView(React.createElement(SourceControlSettingsView));
        const control = segmentedControl(screen.findRowByTitle('settingsSourceControl.page.files.layout'));
        expect(control.tabs.map((tab) => tab.id)).toContain('unified');
        act(() => control.onSelectTab('unified'));

        await vi.waitFor(() => expect(storage.getState().settings['filesDiffPresentationStyle']).toEqual('unified'));
    });

    it('allows updating changed files row density', async () => {

        const screen = await renderView(React.createElement(SourceControlSettingsView));
        const control = segmentedControl(screen.findRowByTitle('settingsSourceControl.page.files.density'));
        expect(control.tabs.map((tab) => tab.id)).toContain('compact');
        act(() => control.onSelectTab('compact'));

        await vi.waitFor(() => expect(storage.getState().settings['filesChangedFilesRowDensity']).toEqual('compact'));
    });

    it('sets the preview background for images and SVGs together, and says when they differ', async () => {
        imageBackgroundState.value = {};
        const screen = await renderView(React.createElement(SourceControlSettingsView));
        const control = segmentedControl(screen.findRowByTitle('settingsAppearance.themeProfiles.groups.background'));
        expect(control.tabs.map((tab) => tab.id)).toEqual(['checkerboard', 'light', 'dark']);
        expect(control.activeTabId).toBe('checkerboard');
        act(() => control.onSelectTab('dark'));
        await vi.waitFor(() => expect(storage.getState().localSettings.filesImageBackgroundByKind).toEqual({ image: 'dark', svg: 'dark' }));

        // One kind changed from a file's ⋯ › Background: the row names both instead of picking one.
        imageBackgroundState.value = { image: 'light', svg: 'dark' };
        const mixed = await renderView(React.createElement(SourceControlSettingsView));
        expect(JSON.stringify(mixed.findRowByTitle('settingsAppearance.themeProfiles.groups.background')?.props.subtitle))
            .toContain('settingsSourceControl.page.files.imageBackgroundMixed');
    });

    it('renders code view toggles and updates their settings', async () => {

        const screen = await renderView(React.createElement(SourceControlSettingsView));

        expect(screen.findRowByTitle('settingsAppearance.showLineNumbersInDiffs')).toBeTruthy();
        expect(screen.findRowByTitle('settingsAppearance.showLineNumbersInToolViews')).toBeTruthy();
        expect(screen.findRowByTitle('settingsAppearance.wrapLinesInDiffs')).toBeTruthy();

        screen.pressRowByTitle('settingsAppearance.showLineNumbersInDiffs');
        screen.pressRowByTitle('settingsAppearance.showLineNumbersInToolViews');
        screen.pressRowByTitle('settingsAppearance.wrapLinesInDiffs');

        await vi.waitFor(() => expect(storage.getState().settings['showLineNumbers']).toEqual(false));
        await vi.waitFor(() => expect(storage.getState().settings['showLineNumbersInToolViews']).toEqual(true));
        await vi.waitFor(() => expect(storage.getState().settings['wrapLinesInDiffs']).toEqual(true));
    });

    it('renders commit message generator settings and allows disabling', async () => {

        const screen = await renderView(React.createElement(SourceControlSettingsView));
        expect(screen.findRowByTitle('settingsSourceControl.commitMessageGenerator.title')).toBeTruthy();
        screen.pressRowByTitle('settingsSourceControl.commitMessageGenerator.title');

        await vi.waitFor(() => expect(storage.getState().settings['scmCommitMessageGeneratorEnabled']).toEqual(false));
    });

    it('opens Background tasks for the commit runner and still edits the walkthrough runner locally', async () => {
        const screen = await renderView(<SourceControlSettingsView />);
        screen.pressRowByTitle('settingsBackgroundTasks.commitMessageRunner');
        expect(routerPush).toHaveBeenLastCalledWith('/settings/background-tasks?setting=sourceControl.commitMessageAgent');
        expect(storage.getState().settings.scmCommitMessageGeneratorRunnerV1).toEqual(COMMIT_MESSAGE_RUNNER);
        const summaryPicker = screen.findAll(node => node.props?.task === 'scm_diff_summary' && typeof node.props?.onChange === 'function')[0]!
            .findAll(node => node.type === AgentInputChipPickerPopover)[0]!;
        await act(async () => { summaryPicker.props.onSelect(LLM_TASK_RUNNER_AUTO_OPTION_ID); });
        await vi.waitFor(() => expect(storage.getState().settings['scm.diffSummary.runnerV1'])
            .toEqual({ v: 1, mode: 'auto', permissionMode: 'read_only' }));
        // No Agent-only dropdown or free-text field remains for the commit-message runner.
        expect(screen.findAll((node) => node.props?.itemTrigger?.itemProps?.testID === 'settings.sourceControl.commitMessageAgent')).toHaveLength(0);
    });

    it('opts dictation into the Background Tasks default without enabling it by default', async () => {
        const { BackgroundTasksSettingsView } = await import('../llmTasks/BackgroundTasksSettingsView');
        const screen = await renderView(<BackgroundTasksSettingsView />);
        expect(storage.getState().settings.voiceCleanupRunnerV1).toBeNull();
        await act(async () => { screen.pressRowByTitle('settingsBackgroundTasks.voiceCleanupRunner'); });
        await act(async () => { screen.pressRowByTitle('settingsBackgroundTasks.useDefault'); });
        await vi.waitFor(() => expect(storage.getState().settings.voiceCleanupRunnerV1).toBe('inherit'));
        await act(async () => { screen.pressRowByTitle('settingsBackgroundTasks.turnOff'); });
        await vi.waitFor(() => expect(storage.getState().settings.voiceCleanupRunnerV1).toBeNull());
    });

    it('turns commit messages off and on again where their runner is chosen', async () => {
        const { BackgroundTasksSettingsView } = await import('../llmTasks/BackgroundTasksSettingsView');
        const { BACKGROUND_TASKS_SETTINGS } = await import('../llmTasks/backgroundTasksSettings');
        const screen = await renderView(<BackgroundTasksSettingsView />);
        const row = `background-tasks-${BACKGROUND_TASKS_SETTINGS.settings.commitMessageRunner.anchor}`;
        const shownRunner = () => screen.findAll(node => node.props?.testID === row && node.props.detail !== undefined)[0]?.props.detail;
        await act(async () => { screen.pressRowByTitle('settingsBackgroundTasks.commitMessageRunner'); });
        await act(async () => { screen.pressRowByTitle('settingsBackgroundTasks.turnOff'); });
        await vi.waitFor(() => expect(storage.getState().settings.scmCommitMessageGeneratorEnabled).toBe(false));
        expect(shownRunner()).toBe('settingsBackgroundTasks.off');
        expect(screen.findRowByTitle('settingsBackgroundTasks.turnOff')).toBeFalsy();
        await act(async () => { screen.pressRowByTitle('settingsBackgroundTasks.useDefault'); });
        await vi.waitFor(() => expect(storage.getState().settings).toMatchObject({
            scmCommitMessageGeneratorEnabled: true, scmCommitMessageGeneratorRunnerV1: null }));
        expect(shownRunner()).toBe('settingsBackgroundTasks.useDefault');
    });

    it('draws an opened runner as a labelled row of its group, not a bare select', async () => {
        const { BackgroundTasksSettingsView } = await import('../llmTasks/BackgroundTasksSettingsView');
        const screen = await renderView(<BackgroundTasksSettingsView />);
        const runnerRows = () => screen.findAll((node) => /^background-tasks-session_title-.+-row$/.test(String(node.props?.testID ?? '')));
        expect(runnerRows()).toHaveLength(0);
        await act(async () => { screen.pressRowByTitle('settingsBackgroundTasks.defaultRunner'); });
        expect(runnerRows().length).toBeGreaterThan(0);
    });

    it('announces a runner row as expanded only while its choices are open', async () => {
        const { BackgroundTasksSettingsView } = await import('../llmTasks/BackgroundTasksSettingsView');
        const { BACKGROUND_TASKS_SETTINGS } = await import('../llmTasks/backgroundTasksSettings');
        const screen = await renderView(<BackgroundTasksSettingsView />);
        const header = () => screen.findByTestId(`background-tasks-${BACKGROUND_TASKS_SETTINGS.settings.defaultRunner.anchor}`);
        expect(header()?.props.accessibilityState?.expanded).toBe(false);
        await act(async () => { screen.pressRowByTitle('settingsBackgroundTasks.defaultRunner'); });
        expect(header()?.props.accessibilityState?.expanded).toBe(true);
    });

    it('lists the session title generator directly above the Session titles runner', async () => {
        const { BackgroundTasksSettingsView } = await import('../llmTasks/BackgroundTasksSettingsView');
        const { BACKGROUND_TASKS_SETTINGS } = await import('../llmTasks/backgroundTasksSettings');
        const screen = await renderView(<BackgroundTasksSettingsView />);
        const refs = BACKGROUND_TASKS_SETTINGS.settings;
        const rowIds = [
            'background-tasks-session-title-generator',
            ...[refs.sessionTitleRunner, refs.commitMessageRunner, refs.voiceCleanupRunner, refs.memoryRunner].map((ref) => `background-tasks-${ref.anchor}`),
        ];
        const order = screen.findAll((node) => rowIds.includes(String(node.props?.testID ?? '')))
            .map((node) => String(node.props.testID));
        const seen = [...new Set(order)];
        expect(seen[seen.indexOf('background-tasks-session-title-generator') + 1]).toBe(`background-tasks-${refs.sessionTitleRunner.anchor}`);
    });
});
