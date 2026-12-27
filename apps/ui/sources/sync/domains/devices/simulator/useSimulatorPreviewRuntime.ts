import * as React from 'react';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';
import type {
    DeviceSimulatorPreviewCapabilities} from '@happier-dev/protocol/features/payload/capabilities/deviceCapabilities';
import type {
    FeaturesResponse as ServerFeatures} from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import type {
    SimulatorDeviceResourceV1,
} from '@happier-dev/protocol/devices/simulator/v1';
import {
    DEFAULT_DEVICE_SIMULATOR_PREVIEW_CAPABILITIES,
} from '@happier-dev/protocol/features/payload/capabilities/deviceCapabilities';

import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { useFeatureDetails } from '@/hooks/server/useFeatureDetails';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import {
    createSimulatorPreviewApi,
    type SimulatorPreviewApi,
    type SimulatorPreviewApiEvent,
    type SimulatorPreviewApiDispatch,
    type SimulatorDeviceOperationActionExecute,
} from './api';
import type { SimulatorDeviceOperationResultV1 } from '@happier-dev/protocol/devices/simulator/operationsV1';
import type { SimulatorPreviewActionResultV1, SimulatorPreviewSnapshotV1 } from '@happier-dev/protocol/devices/simulator/runtimeV1';
import { createSimulatorPreviewRenewLeaseEventV1 } from '@happier-dev/protocol/devices/simulator/actionBuilders';
import type { SimulatorPreviewState } from './store';
import type {
    SimulatorPreviewStreamState,
    SimulatorPreviewViewModel,
} from './types';
import {
    applySimulatorPreviewDaemonActionResult,
    applySimulatorPreviewDaemonRefreshFailed,
    applySimulatorPreviewDaemonRefreshStarted,
    applySimulatorPreviewDaemonSnapshot,
    createSimulatorPreviewDaemonState,
} from './runtimeState';
import { dispatchSimulatorPreviewActionViaMachineRpc } from './machineRpc';
import { useSimulatorPreview, type SimulatorPreviewActions } from './useSimulatorPreview';

export type SimulatorPreviewSurfaceRuntime = Readonly<{
    viewModel?: SimulatorPreviewViewModel | null;
    actions?: Partial<SimulatorPreviewActions> | null;
    resources?: readonly SimulatorDeviceResourceV1[];
    diagnostics?: readonly unknown[];
    selectedSimulatorId?: string | null;
    viewerId?: string;
    previewStatesBySimulatorId?: Readonly<Record<string, SimulatorPreviewState | undefined>>;
    playerStatesBySimulatorId?: Readonly<Record<string, SimulatorPreviewStreamState | undefined>>;
}>;

export type UseSimulatorPreviewSessionSurfaceRuntimeInput = Readonly<{
    machineId?: string | null;
    serverId?: string | null;
    enabled?: boolean;
    viewerId: string;
    selectedSimulatorId?: string | null;
    selectedDeviceId?: string | null;
    resources?: readonly SimulatorDeviceResourceV1[] | null;
    attachedResource?: SimulatorDeviceResourceV1;
    previewStatesBySimulatorId?: Readonly<Record<string, SimulatorPreviewState | undefined>>;
    playerStatesBySimulatorId?: Readonly<Record<string, SimulatorPreviewStreamState | undefined>>;
    api?: Partial<SimulatorPreviewApi>;
    dispatch?: SimulatorPreviewApiDispatch | null;
    /**
     * Clock as a *function* (L0-3), not a render-time value. Passing a freshly-resolved number
     * each render churns the `nowMsRef` effect and the view-model memo, which (with live relay
     * ingestion) re-triggers the relay open-effect — the "Maximum update depth" loop. Threading
     * the function and resolving `Date.now()` inside effects/memos keeps the render output stable.
     */
    nowMs?: () => number;
}>;

const EMPTY_RESOURCES: readonly SimulatorDeviceResourceV1[] = Object.freeze([]);

function selectSimulatorPreviewCapabilities(features: ServerFeatures): DeviceSimulatorPreviewCapabilities {
    return features.capabilities.devices.simulatorPreview;
}

function normalizeId(value: unknown): string | null {
    const normalized = String(value ?? '').trim();
    return normalized.length > 0 ? normalized : null;
}

function resolveNowMsFn(value: (() => number) | undefined): () => number {
    return value ?? Date.now;
}

function isLeaseIntent(event: SimulatorPreviewApiEvent): event is Extract<SimulatorPreviewApiEvent, { type: `simulator.lease.${string}` }> {
    return event.type === 'simulator.lease.acquire'
        || event.type === 'simulator.lease.renew'
        || event.type === 'simulator.lease.release';
}

function resolveRuntimeResources(input: Readonly<{
    explicitResources?: readonly SimulatorDeviceResourceV1[] | null;
    capabilities: DeviceSimulatorPreviewCapabilities;
    featureEnabled: boolean;
    daemonRuntimeAvailable: boolean;
}>): readonly SimulatorDeviceResourceV1[] {
    if (!input.featureEnabled) {
        return EMPTY_RESOURCES;
    }
    if (input.explicitResources) {
        return input.explicitResources;
    }
    // A selected Machine's daemon owns its inventory; server capability devices can belong elsewhere.
    if (input.daemonRuntimeAvailable || !input.capabilities.enabled || !input.capabilities.available) {
        return EMPTY_RESOURCES;
    }
    return input.capabilities.availableDevices;
}

function resolveSelectedSimulatorId(input: Readonly<{
    resources: readonly SimulatorDeviceResourceV1[];
    selectedSimulatorId?: string | null;
    selectedDeviceId?: string | null;
}>): string | null {
    const selectedSimulatorId = String(input.selectedSimulatorId ?? '').trim();
    if (selectedSimulatorId.length > 0) {
        return selectedSimulatorId;
    }
    const selectedDeviceId = String(input.selectedDeviceId ?? '').trim();
    if (selectedDeviceId.length === 0) {
        return null;
    }
    return input.resources.find((resource) => (
        resource.deviceId === selectedDeviceId || resource.simulatorId === selectedDeviceId
    ))?.simulatorId ?? null;
}

export function useSimulatorPreviewSessionSurfaceRuntime(
    input: UseSimulatorPreviewSessionSurfaceRuntimeInput,
): SimulatorPreviewSurfaceRuntime {
    const presented = useLayoutPresentationActive();
    const hostViewed = useHostActivelyViewed();
    const active = presented && hostViewed;
    const machineId = normalizeId(input.machineId);
    const serverId = normalizeId(input.serverId);
    const executeAction = React.useMemo(() => createFrontDoorActionExecute(), []);
    const executeMachineAction = React.useCallback((id: ActionId, actionInput: unknown, signal?: AbortSignal, defaultSessionId?: string) => (
        executeAction(id, actionInput, {
            surface: 'ui',
            ...(serverId ? { serverId } : {}),
            ...(machineId ? { externalActionTarget: { kind: 'machine', machineId } } : {}),
            signal,
            defaultSessionId,
        })
    ), [executeAction, machineId, serverId]);
    const featureScope = React.useMemo(() => (
        serverId
            ? { scopeKind: 'spawn' as const, serverId }
            : { scopeKind: 'runtime' as const }
    ), [serverId]);
    const featureDecision = useFeatureDecision('devices.simulatorPreview', featureScope);
    const capabilities = useFeatureDetails({
        featureId: 'devices.simulatorPreview',
        fallback: DEFAULT_DEVICE_SIMULATOR_PREVIEW_CAPABILITIES,
        select: selectSimulatorPreviewCapabilities,
        scope: featureScope,
    });
    const [daemonState, setDaemonState] = React.useState(createSimulatorPreviewDaemonState);
    const nowMs = resolveNowMsFn(input.nowMs);
    const nowMsRef = React.useRef(nowMs);
    const featureEnabled = featureDecision?.state === 'enabled';
    // The feature decision admits discovery; device availability comes from the selected daemon.
    const daemonRuntimeAvailable = (input.enabled ?? true) && Boolean(machineId) && featureEnabled;
    const daemonRuntimeEnabled = daemonRuntimeAvailable && active;
    const actionScope = React.useRef<AbortController | null>(null);
    const pickerOpened = React.useRef(false);
    const discoveryInFlight = React.useRef<AbortSignal | null>(null);
    React.useEffect(() => {
        if (!daemonRuntimeEnabled) return;
        const controller = new AbortController();
        actionScope.current = controller;
        return () => {
            controller.abort();
            if (actionScope.current === controller) actionScope.current = null;
        };
    }, [daemonRuntimeEnabled, machineId, serverId]);

    React.useEffect(() => {
        nowMsRef.current = nowMs;
    }, [nowMs]);

    React.useEffect(() => {
        pickerOpened.current = false;
        setDaemonState(createSimulatorPreviewDaemonState());
    }, [daemonRuntimeAvailable, machineId, serverId]);

    const discoverDevices = React.useCallback(async (
        event: Extract<SimulatorPreviewApiEvent, { type: 'simulator.devices.list' }>, signal: AbortSignal,
    ) => {
        if (discoveryInFlight.current === signal) return;
        discoveryInFlight.current = signal;
        setDaemonState(previous => applySimulatorPreviewDaemonRefreshStarted(previous, nowMsRef.current()));
        try {
            const outcome = await executeMachineAction('devices.simulator.list', event, signal);
            if (signal.aborted) return;
            if (!outcome.ok) throw createActionExecuteFailureError(outcome);
            requireActionSuccess(outcome, 'devices.simulator.list');
            const snapshot = outcome.result as SimulatorPreviewSnapshotV1;
            setDaemonState(previous => applySimulatorPreviewDaemonSnapshot(previous, snapshot));
        } catch (error) {
            if (!signal.aborted) {
                const refusal = readActionFailureEnvelope(error) ?? undefined;
                setDaemonState(previous => applySimulatorPreviewDaemonRefreshFailed(previous, nowMsRef.current(), refusal));
            }
        } finally {
            if (!signal.aborted) pickerOpened.current = true;
            if (discoveryInFlight.current === signal) discoveryInFlight.current = null;
        }
    }, [executeMachineAction]);

    const resources = React.useMemo(() => resolveRuntimeResources({
        explicitResources: input.resources ?? daemonState.resources,
        capabilities,
        featureEnabled,
        daemonRuntimeAvailable,
    }), [capabilities, daemonRuntimeAvailable, daemonState.resources, featureEnabled, input.resources]);

    const executeDeviceOperationAction = React.useMemo<SimulatorDeviceOperationActionExecute>(() => {
        return async (actionId, operation) => {
            const result = await executeMachineAction(actionId, operation, actionScope.current?.signal,
                operation.operation === 'screenshot' ? operation.sessionId : undefined);
            if (!result.ok) throw createActionExecuteFailureError(result);
            requireActionSuccess(result, actionId);
            // The Action front door validates the declared result before returning it.
            return result.result as SimulatorDeviceOperationResultV1;
        };
    }, [executeMachineAction]);

    const apiFromDispatch = React.useMemo(() => {
        if (!input.dispatch) {
            return null;
        }
        return createSimulatorPreviewApi({ dispatch: input.dispatch, executeDeviceOperationAction });
    }, [executeDeviceOperationAction, input.dispatch]);

    const dispatchInternalAction = React.useCallback(async (event: SimulatorPreviewApiEvent) => {
        const signal = actionScope.current?.signal;
        if (!machineId || !signal || signal.aborted) return;
        const outcome = await dispatchSimulatorPreviewActionViaMachineRpc({ machineId, serverId, event, signal });
        if (signal.aborted) return;
        if (event.type === 'simulator.control.send' || event.type === 'simulator.quality.set') {
            if (!outcome.ok) {
                throw createActionExecuteFailureError(readActionFailureEnvelope(outcome)
                    ?? { ok: false, errorCode: outcome.reason, error: outcome.reason });
            }
            if (outcome.result.status !== 'accepted') {
                const code = outcome.result.reasonCode;
                throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
            }
        }
        if (outcome.ok && (event.type === 'simulator.lease.renew' || event.type === 'simulator.sideband.request')) {
            setDaemonState((previous) => applySimulatorPreviewDaemonActionResult(previous, event, outcome.result));
        }
    }, [machineId, serverId]);
    const renewLeaseInBackground = React.useCallback<SimulatorPreviewApi['renewLease']>((lease) => (
        dispatchInternalAction(createSimulatorPreviewRenewLeaseEventV1(lease))
    ), [dispatchInternalAction]);

    const apiFromDaemon = React.useMemo(() => {
        if (!daemonRuntimeEnabled || !machineId) {
            return null;
        }
        return createSimulatorPreviewApi({
            executeDeviceOperationAction,
            dispatch: async (event) => {
                const signal = actionScope.current?.signal;
                if (!signal || signal.aborted) return;
                if (event.type === 'simulator.devices.list') return await discoverDevices(event, signal);
                if (!isLeaseIntent(event)) return await dispatchInternalAction(event);
                const id = `devices.${event.type}` as const;
                const outcome = await executeMachineAction(id, event, signal);
                if (signal.aborted) return;
                if (!outcome.ok) throw createActionExecuteFailureError(outcome);
                requireActionSuccess(outcome, id);
                const result = outcome.result as SimulatorPreviewActionResultV1;
                if (result.status !== 'accepted') {
                    const code = result.reasonCode ?? 'simulator_runtime_action_unavailable';
                    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
                }
                setDaemonState((previous) => applySimulatorPreviewDaemonActionResult(previous, event, result));
            },
        });
    }, [daemonRuntimeEnabled, discoverDevices, dispatchInternalAction, executeDeviceOperationAction, executeMachineAction, machineId]);

    const ownsPickerInventory = input.resources == null && !input.api && !input.dispatch;
    React.useEffect(() => {
        // The presented picker opens once. Later updates are explicit picker or lifecycle intents.
        if (ownsPickerInventory && !pickerOpened.current) void apiFromDaemon?.listDevices();
    }, [apiFromDaemon, ownsPickerInventory]);

    const selectedSimulatorId = resolveSelectedSimulatorId({
        resources,
        selectedSimulatorId: input.selectedSimulatorId,
        selectedDeviceId: input.selectedDeviceId,
    });

    const preview = useSimulatorPreview({
        resources,
        attachedResource: daemonRuntimeAvailable ? input.attachedResource : undefined,
        snapshotState: daemonRuntimeAvailable && input.resources == null ? daemonState : undefined,
        selectedSimulatorId,
        viewerId: input.viewerId,
        previewStatesBySimulatorId: input.previewStatesBySimulatorId ?? daemonState.previewStatesBySimulatorId,
        playerStatesBySimulatorId: input.playerStatesBySimulatorId,
        snapshotDiagnostics: daemonState.diagnostics,
        nowMs: input.nowMs,
        api: featureEnabled ? input.api ?? apiFromDispatch ?? apiFromDaemon ?? undefined : undefined,
        renewLeaseInBackground: apiFromDaemon && !input.api && !apiFromDispatch ? renewLeaseInBackground : undefined,
    });

    return React.useMemo(() => ({
        viewModel: preview.viewModel,
        actions: preview.actions,
        resources,
        diagnostics: daemonState.diagnostics,
        selectedSimulatorId: preview.viewModel.selectedSimulatorId,
        viewerId: preview.viewModel.viewerId,
        previewStatesBySimulatorId: input.previewStatesBySimulatorId ?? daemonState.previewStatesBySimulatorId,
        playerStatesBySimulatorId: input.playerStatesBySimulatorId,
    }), [
        daemonState.diagnostics,
        daemonState.previewStatesBySimulatorId,
        input.playerStatesBySimulatorId,
        input.previewStatesBySimulatorId,
        preview.actions,
        preview.viewModel,
        resources,
    ]);
}
