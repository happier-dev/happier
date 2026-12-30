import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type {
    SimulatorDeviceResourceV1} from '@happier-dev/protocol/devices/simulator/v1';
import type {
    SimulatorPreviewActionResultV1,
    SimulatorPreviewActionV1,
    SimulatorPreviewSnapshotV1,
} from '@happier-dev/protocol/devices/simulator/runtimeV1';

import {
    reduceSimulatorPreviewState,
    type SimulatorPreviewState,
} from './store';

export type SimulatorPreviewDaemonState = Readonly<{
    generatedAt: number | null;
    refreshState: 'idle' | 'refreshing' | 'error';
    snapshotFailure?: ActionExecuteFailure;
    resources: readonly SimulatorDeviceResourceV1[] | null;
    previewStatesBySimulatorId: Readonly<Record<string, SimulatorPreviewState | undefined>>;
    diagnostics: readonly unknown[];
}>;

function emptySimulatorState(): SimulatorPreviewState {
    return {
        phase: 'idle',
        lastFrame: null,
    };
}

export function createSimulatorPreviewDaemonState(): SimulatorPreviewDaemonState {
    return {
        generatedAt: null,
        refreshState: 'idle',
        resources: null,
        previewStatesBySimulatorId: {},
        diagnostics: [],
    };
}

export function applySimulatorPreviewDaemonRefreshStarted(
    state: SimulatorPreviewDaemonState,
    generatedAt: number,
): SimulatorPreviewDaemonState {
    // Keep the last failure visible until a snapshot actually recovers.
    if (state.refreshState === 'error') return state;
    return {
        ...state,
        generatedAt,
        refreshState: 'refreshing',
    };
}

export function applySimulatorPreviewDaemonRefreshFailed(
    state: SimulatorPreviewDaemonState,
    generatedAt: number,
    snapshotFailure?: ActionExecuteFailure,
): SimulatorPreviewDaemonState {
    if (state.refreshState === 'error') {
        if (!snapshotFailure || state.snapshotFailure === snapshotFailure) return state;
        return { ...state, snapshotFailure };
    }
    return {
        ...state,
        generatedAt,
        refreshState: 'error',
        ...(snapshotFailure ? { snapshotFailure } : {}),
    };
}

export function applySimulatorPreviewDaemonSnapshot(
    state: SimulatorPreviewDaemonState,
    snapshot: SimulatorPreviewSnapshotV1,
): SimulatorPreviewDaemonState {
    let resources: SimulatorPreviewDaemonState['resources'] = snapshot.resources;
    if (snapshot.refreshState === 'error') {
        resources = state.resources;
        if (snapshot.resources.length > 0) {
            const observedResources = new Map((state.resources ?? []).map(resource => [resource.simulatorId, resource]));
            for (const resource of snapshot.resources) observedResources.set(resource.simulatorId, resource);
            resources = [...observedResources.values()];
        }
    }
    let reconciledPreviews: Record<string, SimulatorPreviewState | undefined> | undefined;
    for (const resource of snapshot.resources) {
        if (resource.state !== 'running') continue;
        const preview = state.previewStatesBySimulatorId[resource.simulatorId];
        const health = preview?.sidebandsByKind?.capture_health;
        if (!preview || health?.kind !== 'capture_health'
            || health.status !== 'unavailable' || health.reasonCode !== 'simulator_not_booted') continue;
        const { capture_health: _obsolete, ...sidebandsByKind } = preview.sidebandsByKind ?? {};
        reconciledPreviews ??= { ...state.previewStatesBySimulatorId };
        reconciledPreviews[resource.simulatorId] = { ...preview, sidebandsByKind };
    }
    const { snapshotFailure: _previousFailure, ...previous } = state;
    return {
        ...previous,
        generatedAt: snapshot.generatedAt,
        refreshState: snapshot.refreshState,
        resources,
        previewStatesBySimulatorId: reconciledPreviews ?? previous.previewStatesBySimulatorId,
        diagnostics: snapshot.diagnostics,
    };
}

export function applySimulatorPreviewDaemonActionResult(
    state: SimulatorPreviewDaemonState,
    event: SimulatorPreviewActionV1,
    result: SimulatorPreviewActionResultV1,
): SimulatorPreviewDaemonState {
    if (result.status !== 'accepted') {
        return state;
    }
    if (event.type === 'simulator.lease.acquire' || event.type === 'simulator.lease.renew') {
        if (!result.lease) {
            return state;
        }
        const previous = state.previewStatesBySimulatorId[event.simulatorId] ?? emptySimulatorState();
        return {
            ...state,
            previewStatesBySimulatorId: {
                ...state.previewStatesBySimulatorId,
                [event.simulatorId]: reduceSimulatorPreviewState(previous, {
                    type: 'lease_acquired',
                    lease: result.lease,
                }),
            },
        };
    }
    if (event.type === 'simulator.lease.release') {
        const previous = state.previewStatesBySimulatorId[event.simulatorId] ?? emptySimulatorState();
        return {
            ...state,
            previewStatesBySimulatorId: {
                ...state.previewStatesBySimulatorId,
                [event.simulatorId]: reduceSimulatorPreviewState(previous, {
                    type: 'lease_released',
                    leaseId: event.leaseId,
                }),
            },
        };
    }
    if (event.type === 'simulator.sideband.request' && result.sideband) {
        const previous = state.previewStatesBySimulatorId[event.simulatorId] ?? emptySimulatorState();
        return {
            ...state,
            previewStatesBySimulatorId: {
                ...state.previewStatesBySimulatorId,
                [event.simulatorId]: reduceSimulatorPreviewState(previous, {
                    type: 'sideband',
                    message: result.sideband,
                }),
            },
        };
    }
    return state;
}
