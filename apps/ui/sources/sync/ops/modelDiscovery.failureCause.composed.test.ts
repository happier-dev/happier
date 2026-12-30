import { createElement } from 'react';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react-test-renderer';
import { AgentConfigOptionsProbeObservationSchema, AgentModelsProbeObservationSchema, AgentSessionModesProbeObservationSchema } from '@happier-dev/protocol/capabilities';
import { projectSessionRuntimeFailureCause, SessionRuntimeFailureCauseV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import { installNewSessionPreflightHarness } from '@/dev/testkit/harness/newSessionPreflightHarness';
import { flushHookEffects, renderHook, renderScreen } from '@/dev/testkit';

const preflight = await installNewSessionPreflightHarness(async () => { throw new Error('Missing test response'); });
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { discoverMachineModels } = await import('./modelDiscovery');
const cache = await import('@/sync/domains/models/dynamicModelProbeCache');
const configCache = await import('@/sync/domains/sessionControl/dynamicConfigOptionsProbeCache');
const modeCache = await import('@/sync/domains/sessionModes/dynamicSessionModeProbeCache');
const { useNewSessionPreflightConfigOptionsState } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionPreflightConfigOptionsState');
const { useNewSessionPreflightSessionModesState } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionPreflightSessionModesState');
const { useNewSessionPreflightModelsState } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionPreflightModelsState');
const { t } = await import('@/text');
const failureCause = SessionRuntimeFailureCauseV1Schema.parse({
    phase: 'client_start', failureReason: 'model_selection_required', retryable: false,
});
const availableModels = [{ id: 'retained', name: 'Retained' }];

beforeEach(async () => {
    await preflight.reset();
    cache.resetDynamicModelProbeCacheForTests();
    configCache.resetDynamicConfigOptionsProbeCacheForTests();
    modeCache.resetDynamicSessionModeProbeCacheForTests();
});
afterAll(() => preflight.dispose());

describe('New Session inventory failure diagnostics', () => {
    it.each([
        { scenario: 'a certificate failure', reason: 'Cannot verify the computer certificate.', typed: false, retainRows: false },
        { scenario: 'no detail', reason: undefined, typed: false, retainRows: false },
        { scenario: 'a typed failure with retained rows and long detail', reason: `Cannot verify the computer certificate.
Authorization: Bearer fixture-private-value
${'More certificate details. '.repeat(60)}End of diagnostic.`,
            typed: true, retainRows: true },
    ])('carries OpenCode catalog diagnostics through the real probe for $scenario', async ({
        reason, typed, retainRows,
    }) => {
        const { OPENCODE_PREFLIGHT_SESSION_CONTROLS } = await import('../../../../../packages/plugins/opencode/src/agent/preflight/models');
        const stopped = typed ? projectSessionRuntimeFailureCause({
            code: 'plugin_managed_service_establishment_failed',
            failureCause: { phase: 'managed_service.health', errorClass: 'Error',
                errorCode: 'plugin_managed_server_process_exited', httpStatus: null },
            details: { establishmentFailure: { cause: 'process_exited', exitCode: 1 } },
        }, 'client_start', 'capabilities.preflight.models') : undefined;
        let failed = !retainRows;
        const unexpected = async () => { throw new Error('Expected only the OpenCode ACP host boundary'); };
        preflight.setCapabilityResponder(async () => {
            const output = await OPENCODE_PREFLIGHT_SESSION_CONTROLS.probeModels({
                cwd: '/repo', accountSettings: null, configOptionOverrides: { opencodeBackendMode: 'acp' },
                environment: {}, signal: new AbortController().signal,
                runDeclaredSystemToolCommand: unexpected, resolveDeclaredSystemTool: unexpected,
                probeDeclaredAcpCatalogs: unexpected, withDeclaredManagedService: unexpected,
                withDeclaredJsonRpcClient: unexpected,
                probeDeclaredAcpSessionControls: async () => ({
                    models: failed ? null : availableModels, modes: null, configOptions: null,
                    ...(failed ? { refreshError: true, refreshErrorMessage: reason, failureCause: stopped } : {}),
                }),
            });
            return { ok: true, result: AgentModelsProbeObservationSchema.parse({
                supportsFreeform: false,
                ...(Array.isArray(output) ? { source: 'dynamic', availableModels: output } : output),
            }) };
        });
        const mounted = await renderHook(() => useNewSessionPreflightModelsState({
            backendTarget: { kind: 'backend', backendId: 'opencode' }, selectedMachineId: 'machine-1',
            capabilityServerId: preflight.serverId, cwd: '/repo',
        }));
        try {
            if (retainRows) {
                await waitForHomeGovernance(() => {
                    expect(mounted.getCurrent().preflightModels?.availableModels).toMatchObject(availableModels);
                });
                failed = true;
                await act(async () => { mounted.getCurrent().probe.onRefresh?.(); });
            }
            await waitForHomeGovernance(() => {
                expect(mounted.getCurrent().probe.failed).toBe(true);
            });
            const { probe, preflightModels } = mounted.getCurrent();
            expect(probe.diagnosticDetail).toBe(reason?.replace(
                'Authorization: Bearer fixture-private-value', 'authorization: bearer [REDACTED]',
            ));
            expect(probe.refreshErrorMessage).toBe(typed ? 'OpenCode stopped before it was ready (exit code 1).' : undefined);
            expect(probe.onRefresh).toBeTypeOf('function');
            if (retainRows) expect(preflightModels?.availableModels).toMatchObject(availableModels);
        } finally { await mounted.unmount(); }
    });

    it('shows a managed OpenCode V2 model request failure from the daemon in the picker details', async () => {
        const { OptionPickerOverlay } = await import('@/components/sessions/pickers/OptionPickerOverlay');
        const detail = 'OpenCode server request failed: 503 Service Unavailable';
        // Daemon response after the managed V2 model read fails, without a typed startup cause.
        preflight.setCapabilityResponder(async () => ({ ok: true, result: AgentModelsProbeObservationSchema.parse({
            agentId: 'opencode', source: 'unavailable', availableModels: [], supportsFreeform: true,
            refreshError: true, cacheable: false, refreshErrorMessage: detail,
        }) }));

        function Picker() {
            const { probe } = useNewSessionPreflightModelsState({
                backendTarget: { kind: 'backend', backendId: 'opencode' }, selectedMachineId: 'machine-1',
                capabilityServerId: preflight.serverId, cwd: '/repo',
            });
            return createElement(OptionPickerOverlay, {
                title: 'Model', options: [], selectedValue: 'default', emptyText: '', canEnterCustomValue: false,
                probe, onSelect: () => {},
            });
        }

        const screen = await renderScreen(createElement(Picker));
        try {
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent()).toContain(t('agentInput.model.unavailable'));
            });
            expect(screen.getTextContent()).not.toContain(detail);
            await screen.pressByTestIdAsync('model-picker-overlay-probe-failure-details-toggle');
            expect(screen.getTextContent()).toContain(detail);
        } finally { await screen.unmount(); }
    });

    it.each([
        { exitCode: 1, title: 'OpenCode stopped before it was ready (exit code 1).' },
        { exitCode: undefined, title: 'OpenCode stopped before it was ready.' },
    ])('explains OpenCode startup failure when its exit code is $exitCode', async ({ exitCode, title }) => {
        // OpenCode 1.19.6 exiting before readiness while its listen port was occupied.
        const output = 'Error: Unexpected error';
        const stopped = projectSessionRuntimeFailureCause({
            code: 'plugin_managed_service_establishment_failed',
            failureCause: { phase: 'managed_service.health', errorClass: 'Error',
                errorCode: 'plugin_managed_server_process_exited', httpStatus: null },
            details: { establishmentFailure: { cause: 'process_exited',
                ...(exitCode === undefined ? {} : { exitCode }), lastStderrLine: output } },
        }, 'client_start', 'capabilities.preflight.models');
        preflight.setCapabilityResponder(async () => ({ ok: true, result: AgentModelsProbeObservationSchema.parse({
            source: 'unavailable', availableModels: [], supportsFreeform: false, refreshError: true, failureCause: stopped,
        }) }));
        const mounted = await renderHook(() => useNewSessionPreflightModelsState({
            backendTarget: { kind: 'backend', backendId: 'opencode' }, selectedMachineId: 'machine-1',
            capabilityServerId: preflight.serverId, cwd: '/repo',
        }));
        try {
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(mounted.getCurrent().probe).toMatchObject({
                    failed: true, failureCause: { providerErrorMessage: output },
                });
            });
            expect(mounted.getCurrent().probe.refreshErrorMessage).toBe(title);
        } finally { await mounted.unmount(); }
    });

    it('presents the native startup refusal from an unavailable model observation', async () => {
        const reason = 'Configuration value not found: MODEL_PROVIDER';
        const refusal = SessionRuntimeFailureCauseV1Schema.parse({
            phase: 'client_start', failureReason: 'unknown', code: 'agent_startup_rpc_rejected', providerErrorMessage: reason,
        });
        preflight.setCapabilityResponder(async () => ({ ok: true, result: AgentModelsProbeObservationSchema.parse({
            source: 'unavailable', availableModels: [], supportsFreeform: false, refreshError: true, failureCause: refusal,
        }) }));
        const mounted = await renderHook(() => useNewSessionPreflightModelsState({
            backendTarget: { kind: 'backend', backendId: 'opencode' }, selectedMachineId: 'machine-1',
            capabilityServerId: preflight.serverId, cwd: '/repo',
        }));
        try {
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(mounted.getCurrent().probe).toMatchObject({ failed: true, failureCause: refusal });
            });
            expect(mounted.getCurrent().probe.refreshErrorMessage).toBe(reason);
        } finally { await mounted.unmount(); }
    });

    it.each([null, 'work-program'])('presents the missing native CLI reason with Preset %s', async (profileId) => {
        const missingCli = SessionRuntimeFailureCauseV1Schema.parse({
            phase: 'client_start', failureReason: 'unknown', code: SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING,
        });
        preflight.setCapabilityResponder(async () => ({ ok: true, result: AgentModelsProbeObservationSchema.parse({
            source: 'unavailable', availableModels: [], supportsFreeform: false, refreshError: true, failureCause: missingCli,
        }) }));
        const mounted = await renderHook(() => useNewSessionPreflightModelsState({
            backendTarget: { kind: 'backend', backendId: 'codex' }, selectedMachineId: 'machine-1',
            capabilityServerId: preflight.serverId, cwd: '/repo',
            probeContext: profileId ? { capabilityParams: { profileId } } : null,
        }));
        try {
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(mounted.getCurrent().probe).toMatchObject({ failed: true, failureCause: missingCli });
            });
            const message = mounted.getCurrent().probe.refreshErrorMessage;
            if (profileId) {
                expect(message).toContain(SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING);
            } else {
                expect(message).toBe(t('settingsAgents.detailPage.installTitle', { agent: 'Codex' }));
            }
        } finally { await mounted.unmount(); }
    });

    it.each([
        ['config', 'unavailable', false, false], ['config', 'refresh', true, false],
        ['config', 'wrapped', false, false], ['config', 'flat', true, false],
        ['modes', 'wrapped', false, false], ['modes', 'flat', true, false],
        ['models', 'unavailable', false, false], ['models', 'refresh', true, false],
        ['models', 'wrapped', false, false], ['models', 'flat', true, false],
        ['config', 'flat', true, true], ['modes', 'flat', true, true],
    ] as const)('retains %s %s cause across cached remounts, retained: %s, unavailable: %s', async (kind, shape, retainGood, initialUnavailable) => {
        let failed = !retainGood;
        const configOptions = [{ id: 'sandbox', name: 'Sandbox', type: 'boolean', currentValue: 'true' }];
        const availableModes = [{ id: 'review', name: 'Review' }];
        preflight.setCapabilityResponder(async () => {
            if (failed && shape === 'wrapped') return { ok: false, error: {
                code: 'connected-service-preflight-failed', message: 'Preparation refused', failureCause,
            } };
            if (failed && shape === 'flat') return { ok: false, error: 'Preparation refused',
                errorCode: 'connected-service-preflight-failed', failureCause };
            return { ok: true, result: kind === 'config' ? AgentConfigOptionsProbeObservationSchema.parse({
                source: initialUnavailable || (failed && shape === 'unavailable') ? 'unavailable' : 'dynamic',
                configOptions: initialUnavailable || (failed && shape === 'unavailable') ? [] : configOptions,
                ...(failed ? { failureCause, refreshError: true } : {}),
            }) : kind === 'models' ? AgentModelsProbeObservationSchema.parse({
                source: failed && shape === 'unavailable' ? 'unavailable' : 'dynamic',
                availableModels: failed && shape === 'unavailable' ? [] : availableModels,
                supportsFreeform: false, observedAt: Date.now(),
                ...(failed ? { failureCause, refreshError: true } : {}),
            }) : AgentSessionModesProbeObservationSchema.parse({ source: initialUnavailable ? 'unavailable' : 'dynamic',
                availableModes: initialUnavailable ? [] : availableModes }) };
        });
        const params = { backendTarget: { kind: 'backend' as const, backendId: 'external.agent/reader' },
            runtimeCarrierAgentId: 'external.agent/reader', selectedMachineId: 'machine-1',
            capabilityServerId: preflight.serverId, cwd: '/repo' };
        const useInventory = () => kind === 'config'
            ? useNewSessionPreflightConfigOptionsState(params) : kind === 'models'
                ? useNewSessionPreflightModelsState(params) : useNewSessionPreflightSessionModesState(params);
        const persistKey = kind === 'config' ? 'dynamic-config-options-probe-cache-v1'
            : kind === 'models' ? 'dynamic-model-probe-cache-v1' : 'dynamic-session-mode-probe-cache-v1';
        let persistedBefore = window.localStorage.getItem(persistKey);
        const mounted = await renderHook(useInventory);
        try {
            if (retainGood) {
                await waitForHomeGovernance(async () => {
                    await flushHookEffects();
                    expect(mounted.getCurrent().probe).toMatchObject({ phase: 'idle', refreshedAt: expect.any(Number) });
                });
                persistedBefore = window.localStorage.getItem(persistKey);
                failed = true;
                await act(async () => { mounted.getCurrent().probe.onRefresh?.(); });
            }
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(mounted.getCurrent().probe).toMatchObject({ phase: 'idle', failureCause });
            });
            if (retainGood && !initialUnavailable) expect(mounted.getCurrent()).toMatchObject(kind === 'config' ? { configOptions }
                : kind === 'models' ? { preflightModels: { availableModels } } : { preflightModes: { availableModes } });
            expect(window.localStorage.getItem(persistKey)).toBe(persistedBefore);
        } finally { await mounted.unmount(); }
        const remounted = await renderHook(useInventory);
        try {
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(remounted.getCurrent().probe).toMatchObject({ phase: 'idle', failureCause });
            });
            if (initialUnavailable) expect(remounted.getCurrent()).toMatchObject(kind === 'config'
                ? { configOptions: [], unavailable: true } : { preflightModes: { availableModes: [], unavailable: true } });
            expect(window.localStorage.getItem(persistKey)).toBe(persistedBefore);
        } finally { await remounted.unmount(); }
    });
});

describe('model discovery diagnostic retention through inventory Actions', () => {
    it.each([
        ['unavailable', false], ['unavailable', true],
        ['refresh', false], ['refresh', true],
        ['wrapped', false], ['wrapped', true],
        ['flat', false], ['flat', true],
    ] as const)('retains %s cause with last-good catalog: %s', async (shape, retainGood) => {
        const cacheKey = `${shape}-${retainGood}`;
        const observedAt = Date.now() - 1_000;
        if (retainGood) cache.writeDynamicModelProbeCacheSuccess(cacheKey, { availableModels, supportsFreeform: false }, observedAt);
        const persistedBefore = window.localStorage.getItem('dynamic-model-probe-cache-v1');
        preflight.setCapabilityResponder(async () => {
            if (shape === 'wrapped') return { ok: false, error: {
                code: 'connected-service-preflight-failed', message: 'Preparation refused', failureCause,
            } };
            if (shape === 'flat') return { ok: false, error: 'Preparation refused',
                errorCode: 'connected-service-preflight-failed', failureCause };
            return { ok: true, result: AgentModelsProbeObservationSchema.parse({
                source: shape === 'unavailable' ? 'unavailable' : 'dynamic',
                availableModels: shape === 'unavailable' ? [] : availableModels,
                supportsFreeform: false, failureCause, refreshError: true, observedAt,
            }) };
        });
        const entry = await discoverMachineModels({ cacheKey, agentType: 'codex', machineId: 'machine-1',
            serverId: preflight.serverId, capabilityParams: {}, bypassCache: true });
        expect(entry).toMatchObject({ failureCause });
        if (retainGood) expect(entry).toMatchObject({ kind: 'success', updatedAt: observedAt, value: { availableModels } });
        else if (shape === 'flat' || shape === 'wrapped') expect(entry).toMatchObject({ kind: 'error' });
        else expect(entry).toMatchObject({ kind: 'success', value: { availableModels: shape === 'unavailable' ? [] : availableModels } });
        expect(window.localStorage.getItem('dynamic-model-probe-cache-v1')).toBe(persistedBefore);
    });
});
