import * as React from 'react';
import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { AgentModelsProbeObservationSchema, type CapabilitiesInvokeRequest } from '@happier-dev/protocol/capabilities';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness,
    installBundledProviderDeclarationsRpcBoundary, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installConnectedAccountDescriptorProjection } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { AgentInputContentPopover } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { SelectionList, type SelectionListOption, type SelectionListProps } from '@/components/ui/selectionList';
import { t } from '@/text';
import { getAgentStaticModels } from '@happier-dev/agents';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';

// Home HTTP, daemon delivery and native UI are the only substituted boundaries.
const rpc = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
const { ExecutionRunAgentModelPicker } = await import('./ExecutionRunAgentModelPicker');
const { ExecutionRunEngineRunnerPicker } = await import('./ExecutionRunEngineRunnerPicker');
const { resolveExecutionRunLauncherBackendChoices } = await import('./resolveExecutionRunLauncherBackendChoices');
const { ModalProvider } = await import('@/modal');
const { SessionModelPicker } = await import('@/components/sessions/modelPicker/SessionModelPicker');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');

afterEach(async () => { standardCleanup(); await account.reset(); rpc.reset(); });

it.each([
    { agent: 'cursor', service: 'cursor-account', untrusted: false },
    { agent: 'droid', service: 'factory-cloud', untrusted: false },
    { agent: 'cursor', service: 'cursor-account', untrusted: true },
] as const)('uses the Review folder and account for $agent (untrusted: $untrusted)', async ({ agent, service, untrusted }) => {
    const cwd = untrusted ? '/workspace/untrusted' : '/workspace/reviewed';
    const machineId = 'c0329a49-e01b-467a-a6d2-8e61c220132c';
    const pluginId = `happier.agent.${agent}`;
    const serviceIdentity = { pluginId, localId: service };
    const connectedServices = { v: 2, bindingsByServiceId: {
        [`${pluginId}/${service}`]: { source: 'connected', selection: 'profile', profileId: 'review-account' },
    } };
    rpc.state.machines.push(createMachineFixture({ id: machineId, activeAt: Date.now() }));
    installBundledProviderDeclarationsRpcBoundary(rpc);
    const profile = AccountProfileSchema.parse({ id: 'account-a', connectedAccountsV4: [{
        revisionSemantics: 'legacy_unfenced', ref: { service: serviceIdentity, accountId: 'review-account' },
        status: 'connected', authenticationModeId: null, configurationReady: true, configurationRevision: null,
        credentialRevision: null, kind: 'token', expiresAt: null, lastUsedAt: null, displayName: 'Pinned Review account', providerIdentity: {},
    }] });
    const { serverId } = await account.restore({ waivedActions: ['agents.models.list', 'providers.models.refresh'],
        httpAnswers: { '/v1/account/profile': { body: profile } } });
    const expected = { id: `cli.${agent}`, method: 'probeModels', params: { cwd, connectedServices } };
    rpc.intercept(RPC_METHODS.CAPABILITIES_INVOKE, ({ payload }) => {
        const request = payload as CapabilitiesInvokeRequest;
        if (request.params?.cwd !== cwd || !request.params.connectedServices) {
            return { ok: false, error: { message: 'Catalog unavailable' } };
        }
        return { ok: true, result: AgentModelsProbeObservationSchema.parse({ agentId: agent,
            source: untrusted ? 'unavailable' : 'dynamic', supportsFreeform: false,
            availableModels: untrusted ? [] : [{ id: 'vendor-review-model', name: 'Vendor review model' }],
            ...(untrusted ? { refreshError: true, failureCause: {
                code: 'cursor_workspace_trust_required', phase: 'client_start', failureReason: 'unclassified_provider_error', retryable: false,
            } } : {}),
        }) };
    });
    const choice = resolveExecutionRunLauncherBackendChoices({ intent: 'review', enabledAgentIds: [agent], executionRunsBackends: {},
        reviewEngines: [{ engineId: agent, value: `agent:${pluginId}/${agent}`, label: agent, enabled: true,
            available: true, capabilities: { structuredNarration: false } }] })[0]!;
    const token = account.home.findByServerUrl('https://provider-settings-account.test')!.token!;
    const screen = await renderScreen(<InjectedAuthProvider credentials={{ token }}><ModalProvider>
        <ExecutionRunAgentModelPicker choice={choice} sessionId={null} serverId={serverId} machineId={machineId}
            cwd={cwd} providerProtocols={[]} actionInput={{ connectedServices }}
            selected={untrusted ? null : { agentTargetKey: buildBackendTargetKeyV2(choice.backendTarget), providerConnectionId: null, modelId: 'vendor-review-model' }}
            inheritedTeamCredentialModel={null}
            selectBackend={() => undefined} setActionInput={() => undefined} />
    </ModalProvider></InjectedAuthProvider>);
    await waitForHomeGovernance(() => {
        expect(rpc.state.requests.find(request => request.method === RPC_METHODS.CAPABILITIES_INVOKE)?.payload).toMatchObject(expected);
        expect(screen.getTextContent()).toContain(untrusted
            ? t('session.startFailure.cause.cursor_workspace_trust_required')
            : 'Vendor review model');
    });
    if (agent === 'droid') {
        const band = screen.findByTestId('model-picker-runs-through:value');
        expect(band?.props.children).toContain('Pinned Review account');
    }
});

it('keeps an engine runner account editable without a standalone reviewer installation', async () => {
    const machineId = 'engine-only-machine';
    rpc.state.machines.push(createMachineFixture({ id: machineId, activeAt: Date.now() }));
    installBundledProviderDeclarationsRpcBoundary(rpc);
    const { serverId } = await account.restore({ waivedActions: ['providers.models.refresh'] });
    const runnerAgentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const choices = resolveExecutionRunLauncherBackendChoices({ intent: 'review', enabledAgentIds: ['codex'], executionRunsBackends: {},
        reviewEngines: [{ engineId: 'deepsec', value: 'agent:happier.review.deepsec/deepsec', label: 'DeepSec', enabled: true,
            available: true, runnerAgents: [{ agentTarget: runnerAgentTarget, providerProtocols: ['openai-responses'] }],
            capabilities: { structuredNarration: false } }] });
    const token = account.home.findByServerUrl('https://provider-settings-account.test')?.token;
    if (!token) throw new Error('Expected synthetic Account credentials');
    const screen = await renderScreen(<InjectedAuthProvider credentials={{ token }}><ModalProvider>
        <ExecutionRunEngineRunnerPicker engine={choices[0]!} sessionId={null} serverId={serverId} machineId={machineId}
            actionInput={{ runnerAgentTarget }} selected={null} setActionInput={() => undefined} />
    </ModalProvider></InjectedAuthProvider>);
    expect(screen.findByTestId('execution-run-native-account')).not.toBeNull();
    await screen.unmount();
});

it('authors a native runner account through the same controlled account picker as an Agent reviewer', async () => {
    const machineId = '6a37defb-c9fd-46bd-8b59-5a341cf630a9';
    rpc.state.machines.push(createMachineFixture({ id: machineId, activeAt: Date.now() }));
    installBundledProviderDeclarationsRpcBoundary(rpc);
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const profile = AccountProfileSchema.parse({ id: 'account-a', connectedAccountsV4: [{
        revisionSemantics: 'legacy_unfenced', ref: { service, accountId: 'work' },
        status: 'connected', authenticationModeId: null, configurationReady: true, configurationRevision: null,
        credentialRevision: null, kind: 'oauth', expiresAt: null, lastUsedAt: null, providerIdentity: {},
    }] });
    const { serverId } = await account.restore({ waivedActions: ['providers.models.refresh'],
        httpAnswers: { '/v1/account/profile': { body: profile } } });
    installConnectedAccountDescriptorProjection({ scopeKey: 'execution-account', status: 'ready', descriptors: [{
        id: service.localId, serviceId: service.localId, pluginId: service.pluginId, provenance: 'first_party', sourceKind: 'bundled', title: 'Codex',
        authentication: { defaultModeId: 'oauth', modes: [{ id: 'oauth', kind: 'oauthAuthorizationCode',
            callbackUrl: 'http://127.0.0.1:4000/auth/callback', scopes: ['openid'], pkce: 'required', outcomeReconciliation: 'none' }] },
        capabilities: [], availability: { state: 'available', reason: 'resolved' }, diagnostics: [],
    }], conflicts: [], errorReason: null });
    const choice = resolveExecutionRunLauncherBackendChoices({ intent: 'review', enabledAgentIds: ['codex'], executionRunsBackends: {},
        reviewEngines: [{ engineId: 'codex', value: 'agent:happier.agent.codex/codex', label: 'Codex', enabled: true,
            available: true, capabilities: { structuredNarration: false } }] })[0];
    if (!choice) throw new Error('Expected the canonical Codex reviewer choice');
    let current: Record<string, unknown> = {};
    function Host() {
        const [input, setInput] = React.useState<Record<string, unknown>>({ connectedServices: null });
        current = input;
        return <ExecutionRunAgentModelPicker choice={choice} sessionId={null} serverId={serverId} machineId={machineId}
            providerProtocols={[]} actionInput={input} selected={null} inheritedTeamCredentialModel={null}
            selectBackend={() => undefined} setActionInput={setInput} />;
    }
    const token = account.home.findByServerUrl('https://provider-settings-account.test')?.token;
    if (!token) throw new Error('Expected the admitted synthetic Account credentials');
    const screen = await renderScreen(<InjectedAuthProvider credentials={{ token }}><ModalProvider><Host /></ModalProvider></InjectedAuthProvider>);
    expect(screen.findByTestId('execution-run-native-account')).not.toBeNull();
    const restricted = await renderScreen(<InjectedAuthProvider credentials={{ token }}><ModalProvider>
        <ExecutionRunAgentModelPicker choice={choice} sessionId={null} serverId={serverId} machineId={machineId}
            connectedAccountPurposes={[]} providerProtocols={[]} actionInput={{}} selected={null}
            inheritedTeamCredentialModel={null} selectBackend={() => undefined} setActionInput={() => undefined} />
    </ModalProvider></InjectedAuthProvider>);
    expect(restricted.findByTestId('execution-run-native-account')).toBeNull();
    await restricted.unmount();
    const renderPickerContent = () => {
        const content = screen.findAllByType(AgentInputContentPopover)[0]?.props.content;
        if (typeof content !== 'function') throw new Error('Expected native account content');
        return <InjectedAuthProvider credentials={{ token }}>{content({ maxHeight: 420, requestClose() {} })}</InjectedAuthProvider>;
    };
    const picker = await renderScreen(renderPickerContent());
    const readOptions = (content = picker) => {
        const rootStep: SelectionListProps['rootStep'] = content.findByType(SelectionList).props.rootStep;
        return rootStep.sections.flatMap(section => section.kind === 'static' ? section.options : []);
    };
    const isNative = (option: SelectionListOption) => option.label === t('connectedServices.authModal.nativeAuthTitle');
    try {
        const nativeId = `route-source:native:${encodeURIComponent(choice.targetKey)}`;
        expect(readOptions().filter(isNative)).toEqual([expect.objectContaining({ id: nativeId, selected: true })]);
        const work = readOptions().find(option => option.id.endsWith(':profile:work'));
        const selectWork = work?.onSelect;
        if (!selectWork) throw new Error('Expected the enrolled Work account');
        await act(async () => { await selectWork(); });
        expect(current.connectedServices).toMatchObject({ v: 2, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' },
        } });
        expect(current.modelSelection).toBeUndefined();

        await picker.update(renderPickerContent());
        const nativeOptions = readOptions().filter(isNative);
        expect(nativeOptions).toEqual([expect.objectContaining({ selected: false })]);
        const selectOwnSignIn = nativeOptions[0]?.onSelect;
        if (!selectOwnSignIn) throw new Error('Expected native sign-in to be selectable');
        await act(async () => { await selectOwnSignIn(); });
        expect(current.connectedServices).toMatchObject({ v: 2, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': { source: 'native' },
        } });

    } finally { await picker.unmount(); }
    const reopened = await renderScreen(renderPickerContent());
    try {
        expect(readOptions(reopened).filter(isNative)).toEqual([expect.objectContaining({ selected: true })]);
    } finally { await reopened.unmount(); }
});


it('lists CodeRabbit accounts for the Review Home and addresses Connect to the same Account', async () => {
    const service = { pluginId: 'happier.review.coderabbit', localId: 'coderabbit-account' };
    const profile = (id: string, accountId: string, displayName: string) => AccountProfileSchema.parse({ id, connectedAccountsV4: [{
        revisionSemantics: 'revisioned', ref: { service, accountId },
        status: 'connected', authenticationModeId: 'native-login', configurationReady: true, configurationRevision: null,
        credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', kind: 'oauth', expiresAt: null, lastUsedAt: null, displayName, providerIdentity: {},
    }] });
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const features = (serverIdentityId: string) => createRootLayoutFeaturesResponse({
        features: { connectedServices: { enabled: true }, providers: { enabled: true } },
        capabilities: { serverIdentity: { serverIdentityId }, connectedServices: { credentialDelete: { revisionGuard: false }, qualifiedAccounts: { protocolVersion: 4 } } },
    });
    await account.restore({
        features: features('srv_review_focused'), serverIdentityId: 'srv_review_focused',
        httpAnswers: { '/v1/account/profile': { body: profile('account-a', 'focused', 'Focused CodeRabbit') } },
    });
    const serverId = await account.addHome({
        name: 'Review Home', serverUrl: 'https://review-target.test', serverIdentityId: 'srv_review_target',
        accountId: 'review-account', active: false, features: features('srv_review_target'),
    });
    account.home.answer(serverId, '/v1/account/profile', { body: profile('review-account', 'work', 'Work CodeRabbit') });
    const choice = resolveExecutionRunLauncherBackendChoices({ intent: 'review', enabledAgentIds: ['coderabbit'], executionRunsBackends: {},
        reviewEngines: [{ engineId: 'coderabbit', value: 'agent:happier.review.coderabbit/coderabbit', label: 'CodeRabbit', enabled: true,
            available: true, capabilities: { structuredNarration: false } }] })[0];
    if (!choice) throw new Error('Expected the declared CodeRabbit engine');
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    const { ExactModelChoicePicker } = await import('@/components/sessions/modelPicker/useExactModelChoice');
    const { ConnectSheetContent } = await import('@/components/settings/connectedServices/setup/ConnectSheetContent');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    let current: Record<string, unknown> = {};
    function Host() {
        const [input, setInput] = React.useState<Record<string, unknown>>({});
        current = input;
        return <ExecutionRunAgentModelPicker choice={choice} sessionId={null} serverId={serverId} machineId={null}
            actionInput={input} selected={null} inheritedTeamCredentialModel={null}
            selectBackend={() => undefined} setActionInput={setInput} />;
    }
    const token = account.home.findByServerUrl('https://provider-settings-account.test')?.token;
    if (!token) throw new Error('Expected synthetic Account credentials');
    const screen = await renderScreen(<InjectedAuthProvider credentials={{ token }}><ModalProvider><Host /></ModalProvider></InjectedAuthProvider>);
    const field = 'execution-run-account:coderabbit';
    const openMenu = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === `${field}:menu` && node.props.open);
    const open = async () => {
        await waitForHomeGovernance(() => expect(screen.findByTestId(field)).not.toBeNull());
        await screen.pressByTestIdAsync(field);
        await waitForHomeGovernance(() => expect(openMenu()).toBeDefined());
    };
    expect(screen.findAllByType(ExactModelChoicePicker)).toHaveLength(0);
    expect(captureActiveServerAccountScopeLifetime()?.scope).toEqual({ serverId: 'srv_review_focused', accountId: 'account-a' });
    await open();
    const items: readonly DropdownMenuItem[] = openMenu()!.props.items;
    expect(items.map(item => item.title)).toContain('Work CodeRabbit');
    expect(items.map(item => item.title)).not.toContain('Focused CodeRabbit');
    const work = items.find(item => item.title === 'Work CodeRabbit')!;
    expect(work.disabled).not.toBe(true);
    await act(async () => {
        const menu = openMenu()!;
        menu.props.onOpenChange(false);
        menu.props.onSelect(work.id);
    });
    expect(current.connectedServices).toMatchObject({ v: 2, bindingsByServiceId: {
        [service.pluginId + '/' + service.localId]: { source: 'connected', selection: 'profile', profileId: 'work' },
    } });
    expect(current.modelSelection).toBeUndefined();

    await open();
    const add = openMenu()!.props.items.find((item: DropdownMenuItem) => item.testID === `${field}:add-account`)!;
    await act(async () => openMenu()!.props.onSelect(add.id));
    await waitForHomeGovernance(() => {
        expect(screen.findAllByType(ConnectSheetContent)[0]?.props.request.scope).toEqual({
            serverId: 'srv_review_target', accountId: 'review-account',
        });
        expect(screen.findByTestId('connect-sheet:unavailable')).not.toBeNull();
    });
    expect(captureActiveServerAccountScopeLifetime()?.scope).toEqual({ serverId: 'srv_review_focused', accountId: 'account-a' });
});


it('offers the shared connect sheet instead of an empty account picker when an engine has no accounts', async () => {
    const machineId = 'review-connect-machine';
    rpc.state.machines.push(createMachineFixture({ id: machineId, activeAt: Date.now() }));
    const { serverId } = await account.restore({ waivedActions: ['providers.models.refresh'], serverIdentityId: 'srv_review_connect' });
    const choice = resolveExecutionRunLauncherBackendChoices({ intent: 'review', enabledAgentIds: ['coderabbit'], executionRunsBackends: {},
        reviewEngines: [{ engineId: 'coderabbit', value: 'agent:happier.review.coderabbit/coderabbit', label: 'CodeRabbit', enabled: true,
            available: true, capabilities: { structuredNarration: false } }] })[0]!;
    const token = account.home.findByServerUrl('https://provider-settings-account.test')?.token;
    if (!token) throw new Error('Expected synthetic Account credentials');
    const screen = await renderScreen(<InjectedAuthProvider credentials={{ token }}><ModalProvider>
        <ExecutionRunAgentModelPicker choice={choice} sessionId={null} serverId={serverId} machineId={machineId}
            actionInput={{}} selected={null} inheritedTeamCredentialModel={null}
            selectBackend={() => undefined} setActionInput={() => undefined} />
    </ModalProvider></InjectedAuthProvider>);
    expect(screen.findByTestId('execution-run-account:coderabbit:connect')).not.toBeNull();
    await screen.pressByTestIdAsync('execution-run-account:coderabbit:connect');
    const { ConnectSheetContent } = await import('@/components/settings/connectedServices/setup/ConnectSheetContent');
    await vi.waitFor(() => expect(screen.findAllByType(ConnectSheetContent)[0]?.props.request).toMatchObject({
        initialMachineTarget: { serverIdentityId: 'srv_review_connect', machineId },
        intent: 'add', service: choice.agentCatalogEntry!.connectedAccounts[0]!.service,
    }), { timeout: 15_000 });
});

it.each([
    ['coderabbit', 'agent:happier.review.coderabbit/coderabbit', 'CodeRabbit'],
    ['codex', 'agent:happier.agent.codex/codex', 'Codex'],
] as const)('says the missing Machine sign-in beside the sign-in choice with no connected account (%s)', async (engineId, value, label) => {
    const machineId = 'review-signed-out-machine';
    rpc.state.machines.push(createMachineFixture({ id: machineId, activeAt: Date.now() }));
    installBundledProviderDeclarationsRpcBoundary(rpc);
    const { serverId } = await account.restore({ waivedActions: ['providers.models.refresh'], serverIdentityId: 'srv_review_signed_out' });
    const choice = resolveExecutionRunLauncherBackendChoices({ intent: 'review', enabledAgentIds: [engineId], executionRunsBackends: {},
        reviewEngines: [{ engineId, value, label, enabled: true, available: true, readiness: 'needsSignIn',
            capabilities: { structuredNarration: false } }] })[0]!;
    const token = account.home.findByServerUrl('https://provider-settings-account.test')?.token;
    if (!token) throw new Error('Expected synthetic Account credentials');
    const signInNeeded = t('machineAgents.blockSignedOut', { agent: label, machine: 'Build box' });
    const picker = (reason?: string) => <InjectedAuthProvider credentials={{ token }}><ModalProvider>
        <ExecutionRunAgentModelPicker choice={choice} sessionId={null} serverId={serverId} machineId={machineId}
            actionInput={{}} selected={null} inheritedTeamCredentialModel={null} signInNeeded={reason}
            selectBackend={() => undefined} setActionInput={() => undefined} />
    </ModalProvider></InjectedAuthProvider>;
    const screen = await renderScreen(picker(signInNeeded));
    expect(screen.getTextContent()).toContain(signInNeeded);
    if (engineId === 'coderabbit') {
        expect(screen.findByTestId('execution-run-account:coderabbit:connect')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain(t('connectedServices.authModal.nativeAuthSubtitle'));
    } else expect(screen.findByTestId('execution-run-native-account')).not.toBeNull();
    await screen.update(picker());
    expect(screen.getTextContent()).not.toContain(signInNeeded);
    await screen.unmount();
});

it('clears the exact model’s thinking level when choosing Automatic', async () => {
    const machineId = 'thinking-machine';
    rpc.state.machines.push(createMachineFixture({ id: machineId, activeAt: Date.now() }));
    installBundledProviderDeclarationsRpcBoundary(rpc);
    const { serverId } = await account.restore({ waivedActions: ['providers.models.refresh'] });
    const choice = resolveExecutionRunLauncherBackendChoices({ intent: 'delegate', enabledAgentIds: ['claude'], executionRunsBackends: {} })
        .find(candidate => candidate.agentId === 'claude');
    if (!choice) throw new Error('Expected the bundled Claude choice');
    const levels = (modelId: string) => getAgentStaticModels('claude').find(model => model.id === modelId)?.modelOptions
        ?.find(option => option.id === 'reasoning_effort')?.options?.map(option => option.value) ?? [];
    const thinks = getAgentStaticModels('claude').find(model => levels(model.id).includes('low'));
    if (!thinks) throw new Error('Expected a Claude model with thinking levels');
    const agentTargetKey = buildBackendTargetKeyV2(choice.backendTarget);
    const exact = { agentTargetKey, providerConnectionId: null, modelId: thinks.id };
    let current: Record<string, unknown> = {};
    function Host() {
        const [input, setInput] = React.useState<Record<string, unknown>>({});
        current = input;
        return <ExecutionRunAgentModelPicker choice={choice!} sessionId={null} serverId={serverId} machineId={machineId}
            actionInput={input} selected={exact}
            inheritedOptionValues={{ reasoning_effort: 'high' }} inheritedTeamCredentialModel={null}
            selectBackend={() => undefined} setActionInput={setInput} />;
    }
    const token = account.home.findByServerUrl('https://provider-settings-account.test')?.token;
    if (!token) throw new Error('Expected synthetic Account credentials');
    const screen = await renderScreen(<InjectedAuthProvider credentials={{ token }}><ModalProvider><Host /></ModalProvider></InjectedAuthProvider>);
    const control = () => screen.findByType(SessionModelPicker).props.selectedOptionControls
        ?.find((candidate: { option: { id: string } }) => candidate.option.id === 'reasoning_effort');
    // The Run would take the Session's level, so that is what the control shows first.
    expect(control()?.effectiveValue).toBe('high');
    expect(screen.findByTestId('model-picker-overlay-selected-option-control:reasoning_effort')).not.toBeNull();
    await act(async () => { screen.findByType(SessionModelPicker).props.onSelect(exact); });
    await act(async () => { screen.findByType(SessionModelPicker).props.onSelectOptionControlValue('reasoning_effort', 'low'); });
    expect(control()?.effectiveValue).toBe('low');
    expect(current).toMatchObject({ modelSelection: exact,
        sessionConfigOptionOverrides: { v: 1, overrides: { reasoning_effort: { value: 'low' } } } });
    await act(async () => { screen.findByType(SessionModelPicker).props.onSelect(null); });
    expect(current).toMatchObject({ modelSelection: { agentTargetKey, providerConnectionId: null, modelId: 'default' } });
    expect(current).not.toHaveProperty('sessionConfigOptionOverrides');
    await screen.unmount();
});
