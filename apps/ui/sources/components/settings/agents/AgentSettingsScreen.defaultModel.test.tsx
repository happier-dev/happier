import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, ProviderConnectionsCatalogV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { buildCustomProviderTemplate, createCustomProviderDraft } from '@/providers/authoring/state';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: '/settings/agents/codex', params: { agentId: 'codex' },
}).module);
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);

const daemon = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(daemon);
const account = createProviderSettingsAccountHarness();
const { AgentSettingsScreen } = await import('./AgentSettingsScreen');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { Modal, ModalProvider } = await import('@/modal');
const { SessionModelPicker } = await import('@/components/sessions/modelPicker/SessionModelPicker');
const { PreferredModelRowTestHost } = await import('@/components/sessions/modelPicker/preferredModelRowTestHost');
const { Item } = await import('@/components/ui/lists/Item');
const { t } = await import('@/text');

afterEach(async () => { standardCleanup(); daemon.reset(); await account.reset(); });

it('keeps ChatGPT usage reads off after reopening Codex settings', async () => {
    await account.restore({ accountId: 'codex-usage-owner', machines: [], waivedActions: ['settings.set'] });
    await account.selectMachine(account.serverId, null, 'agents');
    const page = () => <ModalProvider><AppPaneProvider><AgentSettingsScreen /></AppPaneProvider></ModalProvider>;
    const toggle = 'settings.agents.detail.accountStatus.happier.agent.codex/openai-codex.switch';
    const screen = await renderScreen(page());
    await waitForHomeGovernance(() => expect(screen.findByTestId(toggle)?.props.value).toBe(true));
    await act(async () => { await screen.findByTestId(toggle)?.props.onValueChange(false); });

    const home = account.home.findByServerUrl('https://provider-settings-account.test');
    if (!home?.token) throw new Error('Synthetic Account boundary is not restored');
    await waitForHomeGovernance(async () => {
        const stored = AccountSettingsV2GetResponseSchema.parse(await (await account.home.request(
            new URL('/v2/account/settings', home.serverUrl), { headers: { Authorization: `Bearer ${home.token}` } },
        )).json());
        expect(stored.content).toMatchObject({ t: 'plain', v: {
            connectedServicesAccountUsageReadsByServiceIdV1: { 'happier.agent.codex/openai-codex': false },
        } });
    });
    await screen.unmount();
    const reopened = await renderScreen(page());
    await waitForHomeGovernance(() => expect(reopened.findByTestId(toggle)?.props.value).toBe(false));
    await reopened.unmount();
});

it.each(['confirmed', 'response lost', 'encrypted clear response lost', 'write not observed', 'readback unavailable', 'approval declined'] as const)('handles an Account default save without a Machine when %s', async outcome => {
    vi.mocked(Modal.alert).mockClear();
    const agentTargetKey = 'agent:happier.agent.codex/codex';
    const ref = { agentTargetKey, providerConnectionId: 'pc_preference', modelId: 'manual-model' };
    const catalog = ProviderConnectionsCatalogV1Schema.parse({
        ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
        connections: [{ v: 1, id: ref.providerConnectionId, source: { kind: 'custom', template: buildCustomProviderTemplate({
            ...createCustomProviderDraft('openai-responses'), name: 'Personal source', baseUrl: 'https://preference.example/v1',
            requiresApiKey: false, catalog: 'manual',
        }) }, role: 'named', displayName: 'Personal source', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
        manualModelsByConnectionId: { [ref.providerConnectionId]: [{ id: ref.modelId, name: 'Manual model', addedAt: 1 }] },
    });
    const clearing = outcome === 'encrypted clear response lost';
    const desiredLabel = clearing ? t('settingsAgents.detailPage.defaultModelAgentDefault') : 'Manual model';
    let replyLost = false;
    await account.restore({
        accountId: 'preference-owner', catalog, machines: [],
        loseAccountSettingsReply(method) {
            if (method === 'POST') {
                replyLost = clearing || outcome === 'response lost' || outcome === 'readback unavailable';
                return replyLost;
            }
            return replyLost && outcome === 'readback unavailable';
        },
        ...(outcome === 'write not observed' ? { httpAnswers: { 'POST /v2/account/settings': { dispatchThenFail: true } } } : {}),
        ...(clearing ? { e2eeSecret: new Uint8Array(32).fill(17), settings: {
            providerDefaultModelSelectionsByAgentTargetKeyV1: { [agentTargetKey]: { v: 1, ref, updatedAt: 1 } },
        } } : {}),
        ...(outcome === 'approval declined'
            ? { settings: { actionsSettingsV1: { v: 1, actions: { 'providers.defaults.set': { approvalRequiredSurfaces: ['ui'] } } } } }
            : { waivedActions: ['providers.defaults.set'] }),
    });
    const settingsPath = '/v2/account/settings';
    const writes = () => account.home.requestsFor(settingsPath).filter(request => request.method === 'POST');
    const before = writes().length;
    await account.selectMachine(account.serverId, null, 'agents');
    const page = () => <ModalProvider><AppPaneProvider><AgentSettingsScreen /></AppPaneProvider></ModalProvider>;
    const screen = await renderScreen(page());
    await waitForHomeGovernance(() => expect(screen.findByTestId('settings.agents.detail.defaultModel')).not.toBeNull());
    if (clearing) await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Manual model'));
    await screen.pressByTestIdAsync('settings.agents.detail.defaultModel');
    const optionId = `model-picker-overlay-option:${JSON.stringify([agentTargetKey, ref.providerConnectionId, ref.modelId])}`;
    await waitForHomeGovernance(() => expect(screen.findByTestId(optionId)).not.toBeNull());
    expect(screen.findByTestId(optionId)?.props.accessibilityState?.disabled).not.toBe(true);
    const groups = screen.findByType(SessionModelPicker).props.providerGroups;
    await screen.pressByTestIdAsync(clearing ? 'model-picker-overlay-option:inherit' : optionId);
    if (outcome === 'approval declined') {
        const decline = 'actions.confirmation-review.decision-reject';
        await waitForHomeGovernance(() => expect(screen.findByTestId(decline)).not.toBeNull());
        await screen.pressByTestIdAsync(decline);
        expect(writes()).toHaveLength(before);
        expect(Modal.alert).not.toHaveBeenCalled();
        expect(screen.getTextContent()).not.toContain('Provider needs attention');
        await screen.unmount();
        return;
    }
    if (outcome === 'readback unavailable' || outcome === 'write not observed') {
        await waitForHomeGovernance(() => expect(Modal.alert).toHaveBeenCalledWith(
            t('common.error'), t('settingsProviders.errors.mutationOutcomeUnknownDescription'),
        ));
        expect(writes()).toHaveLength(before + 1);
        if (outcome === 'write not observed') expect(screen.getTextContent()).not.toContain('Manual model');
        await screen.unmount();
        return;
    }
    await waitForHomeGovernance(() => {
        expect(screen.getTextContent()).toContain(desiredLabel);
        if (clearing) expect(screen.getTextContent()).not.toContain('Manual model');
        expect(screen.findByTestId(optionId)).toBeNull();
    });
    expect(writes()).toHaveLength(before + 1);
    expect(Modal.alert).not.toHaveBeenCalled();

    // Read the real settings HTTP leaf after the Action write, rather than reseeding the expected preference.
    const home = account.home.findByServerUrl('https://provider-settings-account.test');
    if (!home?.token) throw new Error('Synthetic Account boundary is not restored');
    const stored = AccountSettingsV2GetResponseSchema.parse(await (await account.home.request(
        new URL('/v2/account/settings', home.serverUrl), { headers: { Authorization: `Bearer ${home.token}` } },
    )).json());
    expect(stored.version).toBe(2);
    if (clearing) expect(stored.content?.t).toBe('encrypted');
    else expect(stored.content).toMatchObject({ t: 'plain', v: { providerDefaultModelSelectionsByAgentTargetKeyV1: {
        [agentTargetKey]: { ref },
    } } });
    await screen.unmount();
    const reloaded = await renderScreen(page());
    await waitForHomeGovernance(() => expect(reloaded.getTextContent()).toContain(desiredLabel));
    await reloaded.unmount();

    if (outcome !== 'confirmed') return;

    // Another saved model preference uses the same decision owner, including with no Machine.
    const onPreferredModelChange = vi.fn();
    const profile = await renderScreen(<ModalProvider><PreferredModelRowTestHost machineId={null} serverId={account.serverId}
        agentTargetKey={agentTargetKey} onChange={onPreferredModelChange} /></ModalProvider>);
    await act(async () => {
        profile.findAllByType(Item).find(row => row.props.title === t('profiles.preferredModel.title'))?.props.onPress();
    });
    await waitForHomeGovernance(() => expect(profile.findByTestId(optionId)).not.toBeNull());
    expect(profile.findByTestId(optionId)?.props.accessibilityState?.disabled).not.toBe(true);
    await profile.pressByTestIdAsync(optionId);
    expect(onPreferredModelChange).toHaveBeenCalledWith(expect.objectContaining({ v: 1, ref }));
    await profile.unmount();

    const onSelect = vi.fn();
    const execution = await renderScreen(<SessionModelPicker agentTargetKey={agentTargetKey} declarationContext={{ kind: 'account' }}
        nativeModels={[]} providerGroups={groups} providerProjectionAuthoritative selected={null} onSelect={onSelect} />);
    // Models that can't be used here are folded into their own closed section.
    await execution.pressByTestIdAsync('selection-list-section-disclosure:unavailable');
    expect(execution.findByTestId(optionId)?.props.accessibilityState?.disabled).toBe(true);
    await execution.pressByTestIdAsync(optionId);
    expect(onSelect).not.toHaveBeenCalled();
    expect(execution.getTextContent()).toContain('Needs a machine to confirm');
    expect(execution.getTextContent()).not.toContain('Selected machine is unavailable');
    expect(daemon.state.requests).toHaveLength(0);
});
