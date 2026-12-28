import { NEW_SESSION_MODEL_PROBE_TIMEOUT_MS } from '@/components/sessions/new/modules/newSessionCapabilityProbeTimeoutMs';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { resetDynamicModelProbeCacheForTests } from '@/sync/domains/models/dynamicModelProbeCache';
import { isModelSelectableForSession } from '@/sync/domains/models/modelOptions';
import type { SessionModelDetailState } from './SessionModelDiscoveryDetail';
import { ANTHROPIC_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { AgentModelsProbeObservationSchema } from '@happier-dev/protocol/capabilities';
import { projectComposerOptionsInputV1 } from '@happier-dev/protocol/embed';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { sessionModelSelectionKey } from './sessionModelSelectionKey';
import { t } from '@/text';
import { settingsParse } from '@/sync/domains/settings/settings';

const invoke = vi.hoisted(() => vi.fn());
// Action admission, discovery and cache remain real below the remote machine boundary.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: invoke }));
const account = createProviderSettingsAccountHarness();
const { SessionModelDiscoveryDetail } = await import('./SessionModelDiscoveryDetail');
const { SessionModelPicker } = await import('./SessionModelPicker');
const { NewSessionEngineOptionDetail } = await import('@/components/sessions/new/components/NewSessionEngineOptionDetail');
const { storage } = await import('@/sync/domains/state/storageStore');
const { invokeCliPreflightMethod } = await import(new URL('../../../../../cli/src/capabilities/probes/agentPreflight.ts', import.meta.url).href);
const { runInHostedSessionScope } = await import(new URL('../../../../../cli/src/agent/runtime/lifecycle/hostedSessionScope.ts', import.meta.url).href);

const discovery = {
    backendTarget: { kind: 'backend' as const, backendId: 'codex' },
    selectedMachineId: 'machine-session', capabilityServerId: 'server-session', cwd: '/session',
    probeContext: { cacheKeySuffixParts: ['session-runtime'], capabilityParams: { runtimeDescriptorV1: { v: 1 as const, agentId: 'codex' as const, agent: { backendMode: 'appServer' as const } }, profileId: 'profile-session' } },

};
const result = (id: string) => ({ ok: true, result: { runtimeDescriptorV1Accepted: true, availableModels: [{ id, name: id }], supportsFreeform: false } });

describe('SessionModelDiscoveryDetail', () => {
    beforeEach(async () => {
        invoke.mockReset(); resetDynamicModelProbeCacheForTests();
        discovery.capabilityServerId = (await account.restore({ settings: { codexBackendMode: 'appServer' } })).serverId;
    });
    afterEach(async () => { await standardCleanup(); await account.reset(); });

    it('keeps declared Agent inputs current and performs no discovery work for unrelated Settings', async () => {
        const originalSettings = storage.getState().settings;
        storage.setState({ settings: settingsParse({ ...originalSettings, codexBackendMode: 'appServer' }) });
        let observedRuntime: unknown;
        let observedSettings: Readonly<Record<string, unknown>> | undefined;
        let discoveries = 0;
        const readDiscovery = (settings: Readonly<Record<string, unknown>>) => {
            discoveries++;
            observedSettings = settings;
            observedRuntime = settings.codexBackendMode;
            return { ...discovery, enabled: false, probeContext: { cacheKeySuffixParts: [String(observedRuntime)] } };
        };
        const screen = await renderScreen(<SessionModelDiscoveryDetail agentId="codex" composerOptionsInput={null}
            discovery={readDiscovery} renderDetail={() => null} />);
        try {
            await flushHookEffects();
            // The Agent behavior's configuredRuntimeSettingKeys declares this consumed view.
            expect(observedSettings).toEqual({ codexBackendMode: 'appServer' });
            expect(observedRuntime).toBe('appServer');
            const selected = observedSettings;
            const before = discoveries;
            await act(async () => {
                storage.setState((state) => ({ settings: { ...state.settings, showLineNumbers: !state.settings.showLineNumbers } }));
            });
            expect(observedSettings).toBe(selected);
            expect(discoveries - before).toBe(0);
            await act(async () => {
                storage.setState({ settings: settingsParse({ ...storage.getState().settings, codexBackendMode: 'acp' }) });
            });
            expect(observedSettings).toEqual({ codexBackendMode: 'acp' });
            expect(observedRuntime).toBe('acp');
            expect(discoveries - before).toBe(1);
        } finally {
            await screen.unmount();
            storage.setState({ settings: originalSettings });
        }
    });

    it('discovers only while mounted, keeps rows during forced refresh and passes the same catalog to selection validation', async () => {
        let state: SessionModelDetailState | undefined;
        let finish: ((value: ReturnType<typeof result>) => void) | undefined;
        invoke.mockResolvedValueOnce(result('fresh-1')).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
        const detail = <SessionModelDiscoveryDetail agentId="codex" composerOptionsInput={null} discovery={() => discovery} renderDetail={(next) => { state = next; return null; }} />;
        const screen = await renderScreen(<React.Fragment />);
        expect(invoke).not.toHaveBeenCalled();
        await screen.update(detail);
        await waitForHomeGovernance(() => expect(state?.modelOptions.some((option) => option.value === 'fresh-1')).toBe(true));
        expect(invoke).toHaveBeenCalledTimes(1);
        expect(state?.modelOptions.some((option) => option.value === 'fresh-1')).toBe(true);
        expect(isModelSelectableForSession('codex', null, 'fresh-1', state?.modelOptionsContext)).toBe(true);
        await act(async () => { state?.probe?.onRefresh?.(); });
        expect(state?.modelOptions.some((option) => option.value === 'fresh-1')).toBe(true);
        await waitForHomeGovernance(() => expect(invoke.mock.calls[1]?.[0].payload.params.bypassCache).toBe(true));
        await act(async () => { finish?.(result('fresh-2')); });
        expect(state?.modelOptions.some((option) => option.value === 'fresh-2')).toBe(true);
        expect(invoke.mock.calls[0]?.[0]).toMatchObject({ machineId: 'machine-session',
            serverId: discovery.capabilityServerId, timeoutMs: NEW_SESSION_MODEL_PROBE_TIMEOUT_MS });
        expect(invoke.mock.calls[0]?.[0].payload.params).toMatchObject({
            backendTarget: discovery.backendTarget, cwd: '/session',
            runtimeDescriptorV1: discovery.probeContext.capabilityParams.runtimeDescriptorV1, profileId: 'profile-session',
        });
        await screen.unmount();
    });
    const keyBinding = { source: 'connected', selection: 'profile', profileId: 'work' } as const;
    const poolBinding = { source: 'connected', selection: 'group', groupId: 'work-pool' } as const;

    it.each([
        { surface: 'Session', label: 'Work key', binding: keyBinding, refreshError: false, source: 'static' },
        { surface: 'Session', label: 'Work pool', binding: poolBinding, refreshError: false, source: 'static' },
        { surface: 'New Session', label: 'Work key', binding: keyBinding, refreshError: false, source: 'static' },
        { surface: 'Session', label: 'Work key', binding: keyBinding, refreshError: true, source: 'static' },
        { surface: 'Session', label: 'Work key', binding: keyBinding, refreshError: true, source: 'dynamic' },
    ] as const)('$surface offers the $source Claude rows under $label (refreshError=$refreshError)',
        async ({ surface, label, binding, refreshError, source }) => {
            const backendTarget = { kind: 'backend', backendId: 'claude' } as const;
            const service = buildQualifiedPluginContributionKey(ANTHROPIC_CONNECTED_ACCOUNT_SERVICE);
            const connectedServices = { v: 2 as const, bindingsByServiceId: { [service]: binding } };
            const probeContext = { cacheKeySuffixParts: [label], capabilityParams: { connectedServices } };
            const machineReply = vi.fn(async (params: Record<string, unknown>) => {
                const reply: { ok: boolean; result?: unknown } = await runInHostedSessionScope({ environment: {} }, () =>
                    invokeCliPreflightMethod('claude', 'probeModels', params, {
                        accountContext: {
                            credentials: null,
                            accountSettings: { claudeDynamicModelProbeEnabled: false },
                        },
                    }, {}));
                expect(reply).toMatchObject({ ok: true });
                const models = AgentModelsProbeObservationSchema.parse(reply.result);
                expect(models).toMatchObject({ source: 'static', refreshError: false });
                expect(models.availableModels).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'claude-sonnet-4-6' })]));
                return { ok: true, result: { ...models, source, refreshError } };
            });
            invoke.mockImplementation(async ({ payload }) => payload.method === 'probeModels'
                ? machineReply(payload.params)
                : { ok: true, result: { configOptions: [] } });
            const agentTargetKey = resolveBackendTargetKeyV2(backendTarget);
            const ref = { agentTargetKey, providerConnectionId: null, modelId: 'claude-sonnet-4-6' };
            const option = 'model-picker-overlay-option:' + sessionModelSelectionKey(ref);
            const onSelect = vi.fn();
            const screen = await renderScreen(surface === 'New Session'
                ? <NewSessionEngineOptionDetail backendTarget={backendTarget}
                    selectedMachineId={discovery.selectedMachineId} capabilityServerId={discovery.capabilityServerId}
                    cwd={discovery.cwd} capabilityProbeContext={probeContext} connectedServices={connectedServices}
                    nativeSourceLabel={label} onSelectionChange={onSelect} />
                : <SessionModelDiscoveryDetail agentId="claude" composerOptionsInput={null}
                    discovery={() => ({ ...discovery, backendTarget, probeContext })} renderDetail={(state) => <SessionModelPicker
                        declarationContext={{ kind: 'account' }} agentTargetKey={agentTargetKey}
                        connectedServices={state.connectedServices} nativeSourceLabel={label}
                        nativeModels={state.modelOptions} providerGroups={[]} providerProjectionAuthoritative
                        selected={null} onSelect={onSelect} probe={state.probe} />} />);
            try {
                await waitForHomeGovernance(() => {
                    const modelCall = invoke.mock.calls.find(([request]) => request.payload.method === 'probeModels');
                    expect(modelCall?.[0].payload.params.connectedServices).toEqual(connectedServices);
                    expect(screen.findByTestId(option)).not.toBeNull();
                    expect(screen.getTextContent()).toContain(label);
                });
                await expect(machineReply.mock.results[0]?.value).resolves.toMatchObject({ ok: true });
                // The rows stay usable; only a failed refresh says so, with its Retry.
                expect(screen.getTextContent().includes(t('agentInput.model.unavailable'))).toBe(refreshError);
                await screen.pressByTestIdAsync(option);
                if (surface === 'New Session') {
                    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ modelId: ref.modelId }));
                } else {
                    expect(onSelect).toHaveBeenLastCalledWith(ref);
                }
            } finally {
                await screen.unmount();
            }
        });

    it('shows launch-only choices from cached preflight alongside the newer live Copilot catalog', async () => {
        const backendTarget = { kind: 'backend', backendId: 'copilot' } as const;
        const agentTargetKey = resolveBackendTargetKeyV2(backendTarget);
        const tier = { id: 'copilot-auto-tier:account-tier', name: 'GitHub account tier', preflightOnly: true };
        invoke.mockResolvedValue({ ok: true, result: { availableModels: [
            { id: 'previous', name: 'Previously available' }, tier,
        ], supportsFreeform: true, observedAt: Date.now() - 10_000, source: 'dynamic' } });
        const composerOptionsInput = projectComposerOptionsInputV1({ sessionModelsV1: {
            v: 1, agentId: 'copilot', updatedAt: Date.now(), currentModelId: 'auto',
            availableModels: [{ id: 'auto', name: 'Auto' }],
        } });
        const ref = { agentTargetKey, providerConnectionId: null, modelId: tier.id };
        const testId = 'model-picker-overlay-option:' + sessionModelSelectionKey(ref);
        const onSelect = vi.fn();
        const screen = await renderScreen(<SessionModelDiscoveryDetail agentId="copilot"
            composerOptionsInput={composerOptionsInput}
            discovery={() => ({ ...discovery, backendTarget, probeContext: null })}
            renderDetail={state => <SessionModelPicker declarationContext={{ kind: 'account' }}
                agentTargetKey={agentTargetKey} nativeModels={state.modelOptions}
                nativeSourceLabel="GitHub Copilot" providerGroups={[]} providerProjectionAuthoritative
                selected={null} onSelect={onSelect} probe={state.probe} />} />);
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId(testId)).not.toBeNull());
            expect(screen.getTextContent()).toContain(tier.name);
            expect(screen.getTextContent()).toContain('Auto');
            expect(screen.getTextContent()).not.toContain('Previously available');
            await screen.pressByTestIdAsync(testId);
            expect(onSelect).toHaveBeenLastCalledWith(ref);
        } finally {
            await screen.unmount();
        }
    });

    it('offers successful static Pi models for the selected Connected Account', async () => {
        const { PI_PREFLIGHT_SESSION_CONTROLS } = await import(new URL(
            '../../../../../../packages/plugins/pi/src/agent/preflight/models.ts', import.meta.url,
        ).href);
        const backendTarget = { kind: 'backend', backendId: 'pi' } as const;
        const connectedServices = { v: 2 as const, bindingsByServiceId: {
            [buildQualifiedPluginContributionKey(ANTHROPIC_CONNECTED_ACCOUNT_SERVICE)]: keyBinding,
        } };
        const machineModels = PI_PREFLIGHT_SESSION_CONTROLS.models.parseOutput({
            ok: true, stdout: '', exitCode: 0,
            stderr: JSON.stringify({ type: 'happier-pi-model-catalog', models: [
                { provider: 'anthropic', id: 'claude-sonnet-4-6', name: 'Claude Sonnet' },
            ] }),
        });
        expect(machineModels).toMatchObject({ source: 'static', availableModels: [
            { id: 'anthropic/claude-sonnet-4-6', name: 'Claude Sonnet' },
        ] });
        invoke.mockResolvedValue({ ok: true, result: { ...machineModels, agentId: 'pi', supportsFreeform: false } });
        let state: SessionModelDetailState | undefined;
        const screen = await renderScreen(<SessionModelDiscoveryDetail agentId="pi" composerOptionsInput={null}
            discovery={() => ({ ...discovery, backendTarget, probeContext: {
                cacheKeySuffixParts: ['pi-connected'], capabilityParams: { connectedServices },
            } })} renderDetail={(next) => { state = next; return null; }} />);
        try {
            await waitForHomeGovernance(() => {
                expect(invoke.mock.calls[0]?.[0].payload.params.connectedServices).toEqual(connectedServices);
                expect(state?.modelOptions.map(option => option.value)).toContain('anthropic/claude-sonnet-4-6');
            });
        } finally {
            await screen.unmount();
        }
    });

    it('stops transient retries when the detail closes and leaves read-only discovery idle', async () => {
        vi.useFakeTimers();
        try {
            invoke.mockResolvedValue({ ok: true, result: {
                runtimeDescriptorV1Accepted: true,
                availableModels: [{ id: 'temporary', name: 'Temporary' }], supportsFreeform: false,
                cacheable: false, source: 'static',
            } });
            const screen = await renderScreen(<SessionModelDiscoveryDetail agentId="codex" composerOptionsInput={null}
                discovery={() => discovery} renderDetail={() => null} />);
            await act(async () => { await vi.advanceTimersByTimeAsync(0); });
            expect(invoke).toHaveBeenCalledTimes(1);
            await screen.update(<React.Fragment />);
            await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
            expect(invoke).toHaveBeenCalledTimes(1);
            await screen.update(<SessionModelDiscoveryDetail agentId="codex" composerOptionsInput={null}
                discovery={() => ({ ...discovery, enabled: false })} renderDetail={() => null} />);
            expect(invoke).toHaveBeenCalledTimes(1);
            await screen.unmount();
        } finally {
            vi.useRealTimers();
        }
    });

});
