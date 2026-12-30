import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { createProviderModelProjectionFixture, createProviderModelProjectionGroupFixture, createProviderSettingsAccountHarness, createProviderSettingsHarness, installProviderSettingsRpcBoundary,
    installBundledProviderDeclarationsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { t } from '@/text';
import { sessionModelSelectionKey, type SessionModelPickerValue } from './sessionModelSelectionKey';

// Only the socket transport is substituted. The Account, projection resource,
// source-browse owner, protocol parser and mounted picker remain real.
const rpc = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { SessionModelPicker } = await import('./SessionModelPicker');
const { useProviderModelProjection, EMPTY_PICKER_CONNECTED_SERVICES } = await import('@/providers/hooks/useProviderModelProjection');
await loadSyncSingletonForTests();
const machineId = '6a37defb-c9fd-46bd-8b59-5a341cf630a9';
let serverId = '';
beforeEach(async () => {
    rpc.state.machines.push(createMachineFixture({ id: machineId, activeAt: Date.now() }));
    installBundledProviderDeclarationsRpcBoundary(rpc);
    serverId = (await account.restore({ waivedActions: ['providers.models.refresh'] })).serverId;
});
afterEach(async () => { standardCleanup(); await account.reset(); rpc.reset(); });

it('shows the healthy saved source before the picker batch settles and keeps that row in place on recovery', async () => {
    const agentTargetKey = 'agent:happier.agent.codex/codex';
    const ref = (connectionId: 'pc_a' | 'pc_b') => ({ agentTargetKey, providerConnectionId: connectionId,
        modelId: `${connectionId}-model` });
    const group = (connectionId: 'pc_a' | 'pc_b', name: string) => createProviderModelProjectionGroupFixture({
        connectionId, connectionName: name, providerName: name, rows: [{
            ref: ref(connectionId), descriptor: { id: ref(connectionId).modelId, name },
            sources: { manual: false, static: true, probe: false }, confidence: 'verified_static',
            compatibility: { result: { status: 'verified', selectedProtocol: 'openai-responses',
                evidence: { sourceUrls: ['https://example.test'], verifiedAt: '2026-10-09' } },
                compatibilityFingerprint: 'compatibility:v1:fixture', confirmed: true },
            endpointHealth: 'available', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible',
        }],
    });
    const a = group('pc_a', 'Zebra');
    const b = group('pc_b', 'Alpine');
    const waitingForB = createDeferred<void>();
    const reopening = createDeferred<void>();
    const savedBReopening = createDeferred<void>();
    const complete = (groups: (typeof a)[]) => ({
        ...createProviderModelProjectionFixture({ agentTargetKey, groups }),
        combinedProjection: {
            savedConnections: { status: 'success' as const, groupCount: groups.length },
            managedSources: { status: 'success' as const },
        },
    });
    const recovered = complete([b, a]);
    const failed = { ...complete([a]), refreshFailures: [{
        connectionId: b.connectionId, error: createProviderErrorV1('provider_endpoint_unreachable'),
    }] };
    const selected = vi.fn<(value: SessionModelPickerValue) => void>();
    let openReads = 0;
    try {
        rpc.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, async request => {
            if (request.payload && typeof request.payload === 'object' && 'forceRefresh' in request.payload
                && request.payload.forceRefresh === true) {
                await request.notifyContinuation(createProviderModelProjectionFixture({ agentTargetKey, groups: [b] }));
                return recovered;
            }
            const read = ++openReads;
            await request.notifyContinuation(createProviderModelProjectionFixture({ agentTargetKey, groups: [a] }));
            await (read === 1 ? waitingForB.promise : read === 2 ? reopening.promise : savedBReopening.promise);
            return read < 3 ? failed : recovered;
        });
        function Picker({ open }: { open: boolean }) {
            const [value, setValue] = React.useState<SessionModelPickerValue>(null);
            const result = useProviderModelProjection({ enabled: true, open, serverId, machineId, agentTargetKey, mode: 'picker',
                currentSelection: value ?? undefined, connectedServices: EMPTY_PICKER_CONNECTED_SERVICES, includeSavedConnections: true });
            return open ? <SessionModelPicker agentTargetKey={agentTargetKey} nativeModels={[]}
                providerGroups={result.shownData?.groups ?? []} providerProjectionAuthoritative={result.status === 'success'}
                providerProjectionResolving={result.status === 'pending'} projectionFailures={result.refreshFailures}
                combinedProjection={result.shownData?.combinedProjection} combinedProjectionRequested
                includeProviderConnectedAccounts connectedServices={EMPTY_PICKER_CONNECTED_SERVICES} sourceBrowse={{ machineId, serverId }}
                retryProjection={result.refresh} selected={value} onSelect={next => { selected(next); setValue(next); }} /> : null;
        }
        const screen = await renderScreen(<Picker open />);
        const option = (group: typeof a) => 'model-picker-overlay-option:' + sessionModelSelectionKey(group.rows[0]!.ref);
        const isSelected = (group: typeof a) => {
            const row = screen.findByTestId(option(group));
            return row?.props['aria-selected'] ?? row?.props.accessibilityState?.selected;
        };
        const options = () => collectRenderedTestIds(screen.tree.toJSON()).filter(id => id.startsWith('model-picker-overlay-option:['));
        const projectionReads = () => rpc.state.requests.filter(read => read.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION);
        await waitForHomeGovernance(() => expect(options()).toEqual([option(a)]));
        expect(projectionReads()).toHaveLength(1);
        await screen.pressByTestIdAsync(option(a));
        expect(selected).toHaveBeenLastCalledWith(ref('pc_a'));
        waitingForB.resolve();
        const failure = 'provider-error:provider_endpoint_unreachable';
        await waitForHomeGovernance(() => expect(screen.findByTestId(failure)).not.toBeNull());
        await screen.update(<Picker open={false} />);
        await screen.update(<Picker open />);
        await waitForHomeGovernance(() => expect(projectionReads()).toHaveLength(2));
        expect(options()).toEqual([option(a)]);
        expect(screen.findByTestId(failure)).not.toBeNull();
        reopening.resolve();
        await screen.pressByTestIdAsync('provider-error-action:provider_endpoint_unreachable');
        await waitForHomeGovernance(() => {
            expect(options()).toEqual([option(a), option(b)]);
            expect(screen.findByTestId(failure)).toBeNull();
        });
        expect(projectionReads()).toHaveLength(3);
        expect(selected).toHaveBeenLastCalledWith(ref('pc_a'));
        expect(isSelected(a)).toBe(true);
        await screen.pressByTestIdAsync(option(b));
        expect(selected).toHaveBeenLastCalledWith(ref('pc_b'));
        await screen.update(<Picker open={false} />);
        await screen.update(<Picker open />);
        await waitForHomeGovernance(() => expect(projectionReads()).toHaveLength(4));
        expect(options()).toContain(option(b));
        expect(isSelected(b)).toBe(true);
        expect(selected).toHaveBeenCalledTimes(2);
        savedBReopening.resolve();
        await waitForHomeGovernance(() => expect(options()).toContain(option(b)));
    } finally {
        waitingForB.resolve();
        reopening.resolve();
        savedBReopening.resolve();
    }
});

it.each([
    ['provider_probe_response_invalid', 'settingsProviders.errors.probeResponseInvalidTitle'],
    ['provider_agent_runtime_unsupported', 'settingsProviders.errors.agentRuntimeUnsupportedTitle'],
    ['provider_materialization_failed', 'settingsProviders.errors.materializationFailedTitle'],
    ['provider_settings_invalid', 'settingsProviders.errors.connectionInvalidTitle'],
    ['provider_connection_invalid', 'settingsProviders.errors.connectionConfigurationInvalidTitle'],
] as const)('shows the typed %s title after the real picker model request', async (code, titleKey) => {
    rpc.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, () =>
        DaemonProviderModelProjectionResponseV1Schema.parse({ status: 'error', error: createProviderErrorV1(code) }));
    const screen = await renderScreen(<SessionModelPicker
        declarationContext={{ kind: 'account' }} agentTargetKey="agent:happier.agent.codex/codex"
        includeProviderConnectedAccounts
        nativeModels={[]} providerGroups={[]} providerProjectionAuthoritative
        selected={null} onSelect={() => {}} sourceBrowse={{ machineId, serverId }}
        connectedServices={{ v: 2, bindingsByServiceId: {
            'happier.agent.muse/muse-account': { source: 'connected', selection: 'profile', profileId: 'journey' },
        } }} />);
    await waitForHomeGovernance(() => {
        const failure = screen.findByTestId('provider-error:' + code);
        expect(failure).not.toBeNull();
        expect(screen.getTextContent()).toContain(t(titleKey));
    });
});

it('keeps saved rows selectable when the managed-source half of one combined read fails', async () => {
    const saved = createProviderModelProjectionGroupFixture({ connectionId: 'pc_saved', rows: [{
        ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: 'pc_saved', modelId: 'saved-model' },
        descriptor: { id: 'saved-model', name: 'Saved model' },
        sources: { manual: false, static: true, probe: false }, confidence: 'verified_static',
        compatibility: { result: { status: 'verified', selectedProtocol: 'openai-responses',
            evidence: { sourceUrls: ['https://example.test'], verifiedAt: '2026-10-09' } },
            compatibilityFingerprint: 'compatibility:v1:saved', confirmed: true },
        endpointHealth: 'available', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible',
    }] });
    const screen = await renderScreen(<SessionModelPicker
        declarationContext={{ kind: 'account' }} agentTargetKey="agent:happier.agent.codex/codex"
        includeProviderConnectedAccounts nativeModels={[]} providerGroups={[saved]}
        providerProjectionAuthoritative selected={null} onSelect={() => {}} sourceBrowse={{ machineId, serverId }}
        connectedServices={{ v: 2, bindingsByServiceId: {
            'happier.agent.muse/muse-account': { source: 'connected', selection: 'profile', profileId: 'journey' },
        } }}
        combinedProjectionRequested
        combinedProjection={{
            savedConnections: { status: 'success', groupCount: 1 },
            managedSources: { status: 'error', error: createProviderErrorV1('provider_catalog_unavailable') },
        }} />);
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('model-picker-overlay-option:["agent:happier.agent.codex/codex","pc_saved","saved-model"]')).not.toBeNull();
        expect(screen.findByTestId('provider-error:provider_catalog_unavailable')).not.toBeNull();
    });
});

it.each(['saved', 'account'] as const)('keeps managed rows selectable when the %s catalog is unreadable', async failureType => {
    const binding = {
        purpose: { consumer: { pluginId: 'happier.provider.muse', localId: 'muse' }, purpose: 'model-inference' },
        target: { kind: 'account', account: { service: { pluginId: 'happier.agent.muse', localId: 'muse-account' }, accountId: 'journey' } },
    } as const;
    const ref = {
        source: 'connected_account', agentTargetKey: 'agent:happier.agent.codex/codex',
        modelId: 'managed-model', purpose: binding.purpose, endpointTemplateId: 'connected-responses',
    } as const;
    const onSelect = vi.fn();
    const retry = vi.fn(async () => {});
    const unreadableTarget = { ...binding.target, account: { ...binding.target.account, accountId: 'unreadable' } };
    const catalogError = createProviderErrorV1('provider_catalog_unavailable', { connectedAccountTarget: unreadableTarget });
    const managed = createProviderModelProjectionGroupFixture({
        connectionId: 'connected-source:muse', connectedAccountTarget: binding.target, rows: [{
        ref, gatewaySlots: [binding],
        descriptor: { id: 'managed-model', name: 'Managed model' },
        sources: { manual: false, static: true, probe: false }, confidence: 'verified_static',
        compatibility: { result: { status: 'verified', selectedProtocol: 'openai-responses',
            evidence: { sourceUrls: ['https://example.test'], verifiedAt: '2026-10-09' } },
            compatibilityFingerprint: 'compatibility:v1:managed', confirmed: true },
        endpointHealth: 'available', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible',
    }] });
    const screen = await renderScreen(<SessionModelPicker
        declarationContext={{ kind: 'account' }} agentTargetKey="agent:happier.agent.codex/codex"
        includeProviderConnectedAccounts providerGroups={[managed]}
        nativeModels={failureType === 'account' ? [{ value: 'native', label: 'Native model' }] : []}
        projectionFailures={failureType === 'account' ? [{ error: catalogError }] : []}
        retryProjection={retry}
        providerProjectionAuthoritative selected={null} onSelect={onSelect} sourceBrowse={{ machineId, serverId }}
        connectedServices={{ v: 2, bindingsByServiceId: {
            'happier.agent.muse/muse-account': { source: 'connected', selection: 'profile', profileId: 'journey' },
        } }}
        combinedProjectionRequested
        combinedProjection={{
            savedConnections: failureType === 'saved'
                ? { status: 'error', error: createProviderErrorV1('provider_settings_invalid') }
                : { status: 'success', groupCount: 0 },
            managedSources: { status: 'success' },
        }} />);
    const option = 'model-picker-overlay-option:' + sessionModelSelectionKey(ref);
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId(option)).not.toBeNull();
        const code = failureType === 'saved' ? 'provider_settings_invalid' : catalogError.code;
        expect(screen.findByTestId('provider-error:' + code)).not.toBeNull();
    });
    if (failureType === 'account') {
        await screen.pressByTestIdAsync('provider-error-action:' + catalogError.code);
        expect(retry).toHaveBeenCalledOnce();
    }
    await screen.pressByTestIdAsync(option);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(ref, binding);
});

it('keeps both typed section failures visible under the one host retry', async () => {
    const screen = await renderScreen(<SessionModelPicker
        declarationContext={{ kind: 'account' }} agentTargetKey="agent:happier.agent.codex/codex"
        includeProviderConnectedAccounts nativeModels={[]} providerGroups={[]}
        providerProjectionAuthoritative selected={null} onSelect={() => {}} sourceBrowse={{ machineId, serverId }}
        connectedServices={{ v: 2, bindingsByServiceId: {
            'happier.agent.muse/muse-account': { source: 'connected', selection: 'profile', profileId: 'journey' },
        } }}
        combinedProjectionRequested
        combinedProjection={{
            savedConnections: { status: 'error', error: createProviderErrorV1('provider_settings_invalid') },
            managedSources: { status: 'error', error: createProviderErrorV1('provider_catalog_unavailable') },
        }} />);
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('provider-error:provider_settings_invalid')).not.toBeNull();
        expect(screen.findByTestId('provider-error:provider_catalog_unavailable')).not.toBeNull();
    });
});
