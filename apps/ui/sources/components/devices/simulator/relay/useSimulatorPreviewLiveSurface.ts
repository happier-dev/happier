import * as React from 'react';
import { useMachineLiveStreamId } from '@/components/stream/useMachineLiveStreamId';
import { VIEWER_UNREACHABLE_STATE, type useMachineLiveStreamRelaySocket } from '@/components/stream/useMachineLiveStreamRelaySocket';
import { projectMachineActionRpcFailure } from '@/sync/domains/machines/machineDaemonRpcErrors';
import type { MachineLiveStreamCapsV1} from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import type { SimulatorDeviceResourceV1 } from '@happier-dev/protocol/devices/simulator/v1';

import {
    useSimulatorPreviewSessionSurfaceRuntime,
    type SimulatorPreviewSurfaceRuntime,
    type UseSimulatorPreviewSessionSurfaceRuntimeInput,
} from '@/sync/domains/devices/simulator/useSimulatorPreviewRuntime';
import type { SimulatorPreviewStreamState } from '@/sync/domains/devices/simulator/types';
import type { ServerScopedMachineLiveStreamRelaySocket } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineLiveStreamRelaySocket';

import {
    useSimulatorRelayIngestion,
    type SimulatorRelayTransport,
} from './useSimulatorRelayIngestion';
import {
    DEFAULT_SIMULATOR_LIVE_STREAM_CAPS,
    createSimulatorLiveStreamIdentityResolver,
    type CreateSimulatorLiveStreamId,
} from './liveStreamIdentity';

/**
 * Composition (Phase 8.1b): joins the canonical simulator preview runtime with the
 * production relay-ingestion hook so live `server_relay` frames reach the previously
 * starved WebCodecs/MJPEG decoders.
 *
 * Flow:
 *   runtime (resources + selection) → derive stream identity → relay ingestion →
 *   `playerStatesBySimulatorId` passed straight back into the runtime view-model build.
 *
 * The runtime owns the daemon snapshot, so the stream identity can only be derived from its
 * output. Crucially, the runtime's `resources`/`selectedSimulatorId` are computed from the
 * feature/daemon snapshot and do NOT depend on `playerStatesBySimulatorId` (see
 * `useSimulatorPreviewRuntime.ts` — the `resources` memo excludes player frames). So feeding
 * ingestion frames back into the runtime does not churn the stream identity, and there is no
 * render→setState mirror (L0-1): ingestion's own `useReducer` is the single source of frame
 * state, and the runtime view-model derives from it during render. Identity is read from a
 * ref-stable snapshot of the runtime's resources/selection (updated in an effect) so a new
 * frame never re-triggers the relay open-effect. When no relay socket is supplied, ingestion
 * stays disabled and behavior is identical to calling the runtime directly (additive). When a
 * relay socket is present but lacks the per-tab socket id required for the signed relay grant,
 * the surface fails closed with a visible stream error instead of opening a wrong-room relay.
 */
export type UseSimulatorPreviewLiveSurfaceInput = Readonly<{
    runtime: UseSimulatorPreviewSessionSurfaceRuntimeInput;
    relay?: Pick<ReturnType<typeof useMachineLiveStreamRelaySocket>, 'socket'>
        & Partial<Pick<ReturnType<typeof useMachineLiveStreamRelaySocket>, 'failure' | 'retry'>>
        & Readonly<{
        enabled?: boolean;
        caps?: MachineLiveStreamCapsV1;
        createStreamId?: CreateSimulatorLiveStreamId;
    }>;
}>;

function normalizeRelaySocketId(value: unknown): string {
    return String(value ?? '').trim();
}

function createViewerSocketUnavailablePlayerStates(input: Readonly<{
    relayEnabled: boolean;
    socket: ServerScopedMachineLiveStreamRelaySocket | null;
    resource: SimulatorDeviceResourceV1 | null;
    failure: ReturnType<typeof useMachineLiveStreamRelaySocket>['failure'];
}>): Readonly<Record<string, SimulatorPreviewStreamState | undefined>> | null {
    if (!input.relayEnabled) return null;
    const { failure, socket } = input;
    if (!failure && (!socket || normalizeRelaySocketId(socket.socketId))) return null;

    const { resource } = input;
    if (!resource || resource.unavailableReason || resource.capture.status === 'unavailable') {
        return null;
    }

    const streamState: SimulatorPreviewStreamState = {
        ...VIEWER_UNREACHABLE_STATE,
        selectedCodec: resource.capture.supportedCodecs[0] ?? null,
        ...(failure ? { connectionFailure: projectMachineActionRpcFailure(failure.error)
            ?? { ok: false, errorCode: 'viewer_unreachable', error: 'viewer_unreachable' } } : {}),
    };

    return { [resource.simulatorId]: streamState };
}

export function useSimulatorPreviewLiveSurface(
    input: UseSimulatorPreviewLiveSurfaceInput,
): SimulatorPreviewSurfaceRuntime {
    // Bounded re-derivation trigger for the stream identity. Bumped ONLY when the runtime's
    // structural facts (resources/selection) change — never per frame — so the identity memo
    // recomputes for real topology changes but stays stable across frame ingestion.
    const [runtimeFactsVersion, setRuntimeFactsVersion] = React.useState(0);
    const bumpRuntimeFactsVersion = React.useCallback(() => {
        setRuntimeFactsVersion((value) => value + 1);
    }, []);

    const socket = input.relay?.socket ?? null;
    const relayEnabled = input.relay?.enabled ?? true;
    const failure = input.relay?.failure ?? null;
    const identityResolverRef = React.useRef(createSimulatorLiveStreamIdentityResolver());

    const transport = React.useMemo<SimulatorRelayTransport | null>(() => {
        if (!socket) return null;
        return {
            send: (_event, envelope) => socket.sendEnvelope(envelope),
            onEnvelope: (listener) => socket.onEnvelope(listener),
        };
    }, [socket]);

    // Keep only the selected descriptor between renders. Frames never change its identity.
    const selectedResourceRef = React.useRef<SimulatorDeviceResourceV1 | null>(null);

    const identity = React.useMemo(() => identityResolverRef.current({
        resources: selectedResourceRef.current ? [selectedResourceRef.current] : [],
        selectedSimulatorId: selectedResourceRef.current?.simulatorId,
        sourceMachineId: socket?.machineId,
        // The relay target machine is the capture daemon itself (it both captures the simulator
        // and owns the target relay room for a locally-hosted stream). The viewer is a per-tab
        // user-scoped socket identified by `viewerId` + `viewerSocketId` — NEVER `scopeUserId`
        // misused as a machine id (C4). The old surface faked `targetMachineId: scopeUserId`,
        // which routed frames to a room the viewer never joined.
        targetMachineId: socket?.machineId,
        viewerId: socket?.viewerId,
        viewerSocketId: socket?.socketId,
        allowSocketGap: true,
        ...(input.relay?.caps ? { caps: input.relay.caps } : {}),
        ...(input.relay?.createStreamId ? { createStreamId: input.relay.createStreamId } : {}),
        // Re-derive when the underlying runtime facts version changes (effect-bumped below) or
        // when the socket/caps identity changes. The resolver itself is null-stable so an
        // unchanged signature returns the same reference.
    }), [
        runtimeFactsVersion,
        socket?.machineId,
        socket?.viewerId,
        socket?.socketId,
        input.relay?.caps,
        input.relay?.createStreamId,
    ]);

    const streamId = useMachineLiveStreamId(identity?.streamId ?? '');
    const ingestion = useSimulatorRelayIngestion({
        enabled: relayEnabled && Boolean(identity?.viewerSocketId),
        transport,
        serverId: input.runtime.serverId,
        sourceMachineId: identity?.sourceMachineId ?? '',
        targetMachineId: identity?.targetMachineId ?? '',
        // Per-tab viewer socket id (W1-C-2): thread the resolved identity's socket id so the relay
        // open mints a tab-scoped grant and the server delivers frames to exactly this tab.
        viewerSocketId: identity?.viewerSocketId ?? '',
        simulatorId: identity?.simulatorId ?? '',
        streamId,
        streamFamily: identity?.streamFamily ?? '',
        // Simulator registration uses its physical source id as the stream family too.
        sourceId: identity?.streamFamily,
        caps: identity?.caps ?? DEFAULT_SIMULATOR_LIVE_STREAM_CAPS,
        sourceCodecs: identity?.sourceCodecs ?? [],
    });

    const viewerSocketUnavailablePlayerStates = React.useMemo(() => createViewerSocketUnavailablePlayerStates({
        relayEnabled,
        socket,
        resource: selectedResourceRef.current,
        failure,
    }), [
        relayEnabled,
        failure,
        socket,
        socket?.socketId,
        runtimeFactsVersion,
    ]);

    const selectedResource = selectedResourceRef.current;
    const admittedPlayer = identity ? ingestion.playerStatesBySimulatorId[identity.simulatorId] : undefined;
    const attachmentPhase = admittedPlayer?.phase;
    const attachedResource = relayEnabled && selectedResource?.pool
        && (attachmentPhase === 'opening' || attachmentPhase === 'playing' || attachmentPhase === 'reconnecting' || attachmentPhase === 'degraded')
        ? selectedResource : undefined;
    // Single source of frame state is ingestion's reducer — passed straight into the runtime
    // view-model build (no useState mirror). The runtime memoizes the view-model on
    // `playerStatesBySimulatorId`, so a new frame re-renders the decoders exactly once.
    const runtime = useSimulatorPreviewSessionSurfaceRuntime({
        ...input.runtime,
        attachedResource,
        playerStatesBySimulatorId:
            (attachmentPhase === 'reconnecting' ? undefined : viewerSocketUnavailablePlayerStates)
            ?? input.runtime.playerStatesBySimulatorId
            ?? ingestion.playerStatesBySimulatorId,
    });

    const nextResource = runtime.viewModel?.resource ?? null;
    React.useEffect(() => {
        if (selectedResourceRef.current === nextResource) return;
        selectedResourceRef.current = nextResource;
        bumpRuntimeFactsVersion();
    }, [nextResource, bumpRuntimeFactsVersion]);

    // A device that is switched off or unplugged ends its picture; the device list says which, and offers Start.
    const refreshDevices = runtime.actions?.refreshDevices;
    const refreshDevicesRef = React.useRef(refreshDevices);
    refreshDevicesRef.current = refreshDevices;
    const pictureEnded = attachmentPhase === 'stopped' || attachmentPhase === 'error';
    React.useEffect(() => {
        if (pictureEnded) void refreshDevicesRef.current?.();
    }, [pictureEnded]);

    const retry = failure ? input.relay?.retry : socket ? ingestion.retry : undefined;
    const runtimeActions = runtime.actions;
    const actions = React.useMemo(() => relayEnabled && retry
        ? { ...runtimeActions, openStream: async () => { retry(); } }
        : runtimeActions, [relayEnabled, retry, runtimeActions]);
    return React.useMemo(() => actions === runtimeActions ? runtime : { ...runtime, actions }, [actions, runtime, runtimeActions]);
}
