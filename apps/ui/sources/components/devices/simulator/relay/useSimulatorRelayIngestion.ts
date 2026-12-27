import * as React from 'react';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Platform } from 'react-native';
import { MACHINE_LIVE_STREAM_SOCKET_EVENT, MachineLiveStreamDecodedEnvelopeV1Schema as MachineLiveStreamRelayEnvelopeV1Schema, type MachineLiveStreamCapsV1, type MachineLiveStreamRelayEnvelopeV1, type MachineLiveStreamFrameV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import type { MachineLiveStreamCodecIdV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/codecsV1';
import { MachineLiveStreamReceiptV1Schema, type MachineLiveStreamReceiptV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/receipts';

import { createMachineLiveStreamGrantRenewal, openMachineLiveStreamRelayClient, type MachineLiveStreamRelayClientInput } from '@/sync/domains/machines/peer/mediation/stream/relayClient';
import { resolveLiveStreamViewerCapabilities, type LiveStreamViewerCapabilities } from '@/sync/domains/machines/peer/mediation/stream/capabilities';
import { resolveMachineLiveStreamCodecPreference } from '@/sync/domains/machines/peer/mediation/stream/codecs';
import { resolveBrowserLiveStreamWebCodecsSupport } from '@/sync/domains/machines/peer/mediation/stream/webCodecs';
import { createLiveStreamPlayerDiagnostic, type LiveStreamPlayerDiagnostic } from '@/sync/domains/machines/peer/mediation/stream/diagnostics';
import { frameToAvccChunks } from '@/sync/domains/devices/simulator/selectors';
import type { SimulatorPreviewStreamState } from '@/sync/domains/devices/simulator/types';
import {
    createSimulatorRelayStreamState,
    mapSimulatorRelayEnvelopeToIngestionEvent,
    reduceSimulatorRelayStreamState,
    toSimulatorPreviewStreamState,
    type SimulatorRelayIngestionEvent,
    type SimulatorRelayStreamState,
} from '@/sync/domains/devices/simulator/relay/streamState';

type StartProductionMachineLiveStream = NonNullable<
    Parameters<typeof openMachineLiveStreamRelayClient>[0]['startProduction']
>;
type StartDaemonRelay = NonNullable<
    Parameters<typeof openMachineLiveStreamRelayClient>[0]['startDaemonRelay']
>;

/**
 * The relay transport boundary (the only mocked seam in tests). `send` emits a
 * relay envelope on the live-stream socket channel; `onEnvelope` subscribes to
 * inbound envelopes (delivered as raw socket payloads, validated by this hook).
 */
export type SimulatorRelayTransport = Readonly<{
    send: (event: typeof MACHINE_LIVE_STREAM_SOCKET_EVENT, envelope: MachineLiveStreamRelayEnvelopeV1) => void;
    onEnvelope: (listener: (envelope: unknown) => void) => () => void;
}>;

export type UseSimulatorRelayIngestionInput = Readonly<{
    enabled?: boolean;
    transport: SimulatorRelayTransport | null;
    serverId?: string | null;
    sessionId?: string;
    sourceMachineId: string;
    targetMachineId: string;
    /**
     * Per-tab viewer socket id (W1-C-2). Threaded into the relay open so the mint binds the grant
     * to this tab and the server delivers frames via `io.to(viewerSocketId)`. Read from the latest
     * input ref inside the open-effect (not an effect dependency) because `streamId` already encodes
     * it (`createDefaultSimulatorLiveStreamId`), so a changed socket id re-opens via the streamId
     * key without a second churn source (L0-2 null-stability).
     */
    viewerSocketId?: string;
    simulatorId: string;
    streamId: string;
    streamFamily: string;
    sourceId?: string;
    sourceOccurrenceId?: string;
    caps: MachineLiveStreamCapsV1;
    sourceCodecs: readonly MachineLiveStreamCodecIdV1[];
    viewerCapabilities?: LiveStreamViewerCapabilities;
    preferredCodec?: MachineLiveStreamCodecIdV1;
    startProduction?: StartProductionMachineLiveStream;
    startDaemonRelay?: StartDaemonRelay;
    /** Transport acquisition boundary; local demo carriers need no server relay credentials. */
    openRelay?: typeof openMachineLiveStreamRelayClient;
    timeoutMs?: number;
    /** A reader that no page presents, such as a watch the call owns, keeps its picture while the page around it is hidden. */
    readsWhileHidden?: boolean;
    /** Source-owned metadata shares this one scoped subscriber, but never enters the image decoder. */
    onMetadataFrame?: (frame: MachineLiveStreamFrameV1) => void;
    /** Source-owned receipt facts share this subscriber without becoming player lifecycle decisions. */
    onReceipt?: (receipt: MachineLiveStreamReceiptV1) => void;
}>;

export type UseSimulatorRelayIngestionResult = Readonly<{
    playerStatesBySimulatorId: Readonly<Record<string, SimulatorPreviewStreamState | undefined>>;
    /** The admitted source/server frame budget; consumers never invent a competing ceiling. */
    negotiatedCaps: MachineLiveStreamCapsV1 | null;
    retry: () => void;
}>;

const EMPTY_PLAYER_STATES: Readonly<Record<string, SimulatorPreviewStreamState | undefined>> = {};

function createStreamIdentityKey(input: Readonly<{
    serverId?: string | null;
    sessionId?: string;
    simulatorId: string;
    sourceMachineId: string;
    targetMachineId: string;
    streamId: string;
    streamFamily: string;
    sourceId?: string;
    sourceOccurrenceId?: string;
}>): string {
    return [
        input.serverId ?? '',
        input.sessionId ?? '',
        input.simulatorId,
        input.streamId,
        input.sourceMachineId,
        input.targetMachineId,
        input.streamFamily,
        input.sourceId ?? '',
        input.sourceOccurrenceId ?? '',
    ].join('\u0000');
}

function isWebPlatform(): boolean {
    return Platform.OS === 'web';
}

function resolveDefaultViewerCapabilities(): LiveStreamViewerCapabilities {
    // Native renders through the bundled web decoder inside react-native-webview.
    const web = isWebPlatform();
    return resolveLiveStreamViewerCapabilities({
        platform: web ? 'web' : 'native',
        renderers: {
            mjpeg: true,
            webcodecs: !web || resolveBrowserLiveStreamWebCodecsSupport().ok,
            mse: false,
            wasm: false,
            nativeVideo: false,
        },
    });
}

export function useSimulatorRelayIngestion(
    input: UseSimulatorRelayIngestionInput,
): UseSimulatorRelayIngestionResult {
    const presented = useLayoutPresentationActive();
    const enabled = (input.enabled ?? true) && input.transport !== null && (presented || input.readsWhileHidden === true);
    const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
    const [authorization, setAuthorization] = React.useState<Readonly<{ identityKey: string; caps: MachineLiveStreamCapsV1 }> | null>(null);
    const [state, dispatch] = React.useReducer(
        reduceSimulatorRelayStreamState,
        input.streamId,
        createSimulatorRelayStreamState,
    );

    const defaultViewerCapabilities = React.useMemo(resolveDefaultViewerCapabilities, []);

    const latestRef = React.useRef<UseSimulatorRelayIngestionInput>(input);
    latestRef.current = input;
    const viewerCapabilities = input.viewerCapabilities ?? defaultViewerCapabilities;
    const viewerCapabilitiesRef = React.useRef(viewerCapabilities);
    viewerCapabilitiesRef.current = viewerCapabilities;

    const openedStreamRef = React.useRef<Readonly<{
        identityKey: string;
        sourceIdentityKey: string;
        transport: SimulatorRelayTransport;
        viewerSocketId: string;
        attempt: number;
        fail?: (diagnostic: LiveStreamPlayerDiagnostic) => void;
        consumeAvcc?: (chunks: readonly Uint8Array[]) => void;
    }> | null>(null);
    // One mounted subscriber may reuse its daemon stream id after hide/show or retry.
    // A late successful start still owes Stop; finish it before activating that id again.
    const previousOpenRef = React.useRef<Promise<void> | null>(null);

    const {
        transport,
        serverId,
        sessionId,
        simulatorId,
        sourceMachineId,
        targetMachineId,
        streamId,
        streamFamily,
        sourceId,
        sourceOccurrenceId,
    } = input;
    const streamIdentityKey = createStreamIdentityKey({ serverId, sessionId, simulatorId, sourceMachineId, targetMachineId, streamId, streamFamily, sourceId, sourceOccurrenceId });
    const sourceIdentityKey = createStreamIdentityKey({ serverId, sessionId, simulatorId, sourceMachineId, targetMachineId, streamId: '', streamFamily, sourceId, sourceOccurrenceId });
    const viewerSocketId = input.viewerSocketId ?? '';
    const openedStream = openedStreamRef.current;
    // A physical reconnect replaces the socket-bound admission id, not the picture's
    // source. A new logical transport (including a new Account) must start afresh.
    const replacingSocket = Boolean(openedStream?.viewerSocketId
        && openedStream.transport === transport
        && openedStream.sourceIdentityKey === sourceIdentityKey
        && openedStream.viewerSocketId !== viewerSocketId);
    const retainPicture = (openedStream?.transport === transport && openedStream.identityKey === streamIdentityKey) || replacingSocket;

    React.useEffect(() => {
        if (!enabled || !transport) {
            if (replacingSocket && !viewerSocketId) dispatch({ type: 'reconnecting', reasonCode: 'socket_disconnected' });
            return;
        }
        let disposed = false;
        const requestController = new AbortController();
        let ended = false;
        let openSettled = false;
        const openEvent: SimulatorRelayIngestionEvent = {
            type: 'open',
            sourceCodecs: latestRef.current.sourceCodecs,
            capabilities: viewerCapabilitiesRef.current,
            ...(latestRef.current.preferredCodec ? { preferredCodec: latestRef.current.preferredCodec } : {}),
        };
        if (retainPicture) {
            // Socket re-established: freeze the last-known-good frame and let the next
            // inbound frame transition back to `playing` (never reset the decoder).
            dispatch({ type: 'reconnecting', streamId, reasonCode: 'stream_reopening',
                discardAvcc: openedStream?.attempt !== attempt });
        } else {
            dispatch({ ...openEvent, type: 'reset_open', streamId });
        }
        const opened = { identityKey: streamIdentityKey, sourceIdentityKey, transport, viewerSocketId, attempt };
        openedStreamRef.current = opened;
        const codec = resolveMachineLiveStreamCodecPreference({
            sourceCodecs: latestRef.current.sourceCodecs,
            viewerCodecs: viewerCapabilitiesRef.current.supportedCodecs,
            ...(latestRef.current.preferredCodec ? { preferredCodec: latestRef.current.preferredCodec } : {}),
        });
        if (!codec.ok) return;

        const controlEnvelope = (
            control: Extract<MachineLiveStreamRelayEnvelopeV1['message'], { kind: 'control' }>['control'],
        ): MachineLiveStreamRelayEnvelopeV1 => ({
            v: 1,
            sourceMachineId,
            targetMachineId,
            ...(viewerSocketId ? { viewerSocketId } : {}),
            message: { kind: 'control', control },
        });
        const stop = () => transport.send(MACHINE_LIVE_STREAM_SOCKET_EVENT, controlEnvelope({
            v: 1, streamId, kind: 'stop', reasonCode: 'viewer_closed',
        }));
        const clientInput: MachineLiveStreamRelayClientInput = {
            serverId, sourceMachineId, targetMachineId, streamId, streamFamily,
            ...(sessionId ? { sessionId } : {}),
            signal: requestController.signal,
            ...(sourceId ? { sourceId } : {}),
            ...(sourceOccurrenceId ? { sourceOccurrenceId } : {}),
            ...(viewerSocketId ? { viewerSocketId } : {}),
            caps: latestRef.current.caps,
            codecId: codec.codecId,
            viewerCodecs: viewerCapabilitiesRef.current.supportedCodecs,
            ...(latestRef.current.startProduction ? { startProduction: latestRef.current.startProduction } : {}),
            ...(latestRef.current.startDaemonRelay ? { startDaemonRelay: latestRef.current.startDaemonRelay } : {}),
            ...(typeof latestRef.current.timeoutMs === 'number' ? { timeoutMs: latestRef.current.timeoutMs } : {}),
        };
        const failRenewal = (reasonCode: string, failureCause?: LiveStreamPlayerDiagnostic['failureCause'],
            effectAttempted?: LiveStreamPlayerDiagnostic['effectAttempted']) => {
            fail({ reasonCode, failureCause, effectAttempted });
        };
        const renewal = createMachineLiveStreamGrantRenewal(clientInput, startRequest => {
            transport.send(MACHINE_LIVE_STREAM_SOCKET_EVENT, {
                v: 1, sourceMachineId, targetMachineId,
                ...(viewerSocketId ? { viewerSocketId } : {}),
                message: { kind: 'renew', startRequest },
            });
        }, failRenewal);

        // The socket's admitted frame and byte credits bound this queue. Only its
        // head is published to the decoder; cumulative ACKs cannot skip that head.
        const pendingAvcc: Array<Extract<SimulatorRelayIngestionEvent, { type: 'frame' }>> = [];
        let receivedNextSequence = 0;
        const acknowledge = (nextSequence: number) => transport.send(
            MACHINE_LIVE_STREAM_SOCKET_EVENT,
            controlEnvelope({ v: 1, streamId, kind: 'ack', nextSequence }),
        );
        let unsubscribe = () => {};
        function dispose() {
            if (disposed) return;
            disposed = true;
            pendingAvcc.length = 0;
            requestController.abort();
            renewal.close();
            // Stop goes out first: the connection of a closing viewer retires with its last subscriber.
            // A capture accepted later sends its own final Stop.
            stop();
            if (openSettled) unsubscribe();
        }
        function fail(diagnostic: LiveStreamPlayerDiagnostic) {
            if (disposed || ended) return;
            dispatch({ type: 'error', ...diagnostic });
            dispose();
        }
        const consumeAvcc = (chunks: readonly Uint8Array[]) => {
            if (disposed || ended || pendingAvcc[0]?.avccChunks !== chunks) return;
            pendingAvcc.shift();
            const next = pendingAvcc[0];
            if (next) dispatch(next);
            acknowledge(next?.frame.sequence ?? receivedNextSequence);
        };
        openedStreamRef.current = { ...opened, fail, consumeAvcc };

        const subscribe = () => transport.onEnvelope((raw) => {
            if (disposed || ended) return;
            const parsed = MachineLiveStreamRelayEnvelopeV1Schema.safeParse(raw);
            if (!parsed.success) return;
            if (parsed.data.sourceMachineId !== sourceMachineId || parsed.data.targetMachineId !== targetMachineId) return;
            if (parsed.data.message.kind === 'control' && parsed.data.message.control.streamId === streamId
                && parsed.data.message.control.kind === 'grant_expiring') {
                renewal.schedule(parsed.data.message.control.expiresAtMs);
            }
            if (parsed.data.message.kind === 'receipt') {
                const receipt = MachineLiveStreamReceiptV1Schema.safeParse(parsed.data.message.receipt);
                if (receipt.success && receipt.data.streamId === streamId) latestRef.current.onReceipt?.(receipt.data);
            }
            const event = mapSimulatorRelayEnvelopeToIngestionEvent({
                envelope: parsed.data,
                sourceMachineId,
                targetMachineId,
                streamId,
            });
            if (parsed.data.message.kind === 'frame' && parsed.data.message.frame.streamId === streamId) {
                const { frame } = parsed.data.message;
                if (viewerSocketId) {
                    receivedNextSequence = frame.sequence + 1;
                    if (event?.type === 'frame' && codec.codecId === 'h264.avcc') {
                        const avccChunks = frameToAvccChunks(frame);
                        if (avccChunks) {
                            const batch = { ...event, avccChunks };
                            pendingAvcc.push(batch);
                            if (pendingAvcc.length === 1) dispatch(batch);
                            return;
                        }
                    }
                    if (pendingAvcc.length === 0) acknowledge(receivedNextSequence);
                }
                if (frame.payloadKind === 'metadata') {
                    latestRef.current.onMetadataFrame?.(frame);
                    if (event?.type === 'sideband') dispatch(event);
                    return;
                }
            }
            if (event) {
                if (event.type === 'error' || event.type === 'stopped') { ended = true; renewal.close(); }
                dispatch(event);
            }
        });

        const previousOpen = previousOpenRef.current;
        const open = () => (latestRef.current.openRelay ?? openMachineLiveStreamRelayClient)({
            ...clientInput,
            onAuthorized: (request) => {
                if (disposed || ended) return;
                setAuthorization({ identityKey: streamIdentityKey, caps: request });
                if (request.authorization) renewal.schedule(request.authorization.payload.exp);
            },
        });
        const completion = (async () => {
            if (previousOpen) await previousOpen;
            if (disposed) return;
            unsubscribe = subscribe();
            return await open();
        })()
            .then((result) => {
                if (!result) return;
                // Cleanup can precede registration at the source. Stop the exact
                // viewer again when a late successful start becomes reachable.
                if (disposed) { if (result.ok) stop(); return; }
                if (result.ok) return;
                ended = true;
                renewal.close();
                dispatch({ type: 'error', ...createLiveStreamPlayerDiagnostic(result) });
            })
            .catch(() => {
                if (!disposed) { ended = true; renewal.close(); dispatch({ type: 'error', reasonCode: 'relay_open_failed' }); }
            })
            .finally(() => {
                openSettled = true;
                if (disposed) unsubscribe();
            });
        previousOpenRef.current = completion;

        return dispose;
    }, [attempt, enabled, transport, serverId, sessionId, simulatorId, sourceMachineId, targetMachineId, streamId, streamFamily, sourceId, sourceOccurrenceId]);

    const onFrameDecoded = React.useCallback(() => dispatch({ type: 'frame_decoded', streamId }), [streamId]);
    const playerStatesBySimulatorId = React.useMemo<UseSimulatorRelayIngestionResult['playerStatesBySimulatorId']>(() => {
        // A suspended subscriber retains its exact stream's last frame. Never
        // project that frame under a different source while the surface is hidden.
        if (!retainPicture) return EMPTY_PLAYER_STATES;
        return { [simulatorId]: { ...toSimulatorPreviewStreamState(state), onFrameDecoded,
            onAvccConsumed: openedStream?.consumeAvcc, onDecoderRecoveryRequired: retry, onDecoderFailure: openedStream?.fail } };
    }, [retainPicture, openedStream, simulatorId, state, onFrameDecoded, retry]);

    const negotiatedCaps = enabled && authorization?.identityKey === streamIdentityKey ? authorization.caps : null;
    return React.useMemo(() => ({ playerStatesBySimulatorId, retry, negotiatedCaps }), [playerStatesBySimulatorId, retry, negotiatedCaps]);
}

export type { SimulatorRelayStreamState };
