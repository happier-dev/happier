import { useEffect } from 'react';
import {
    COMPUTER_PNG_NATIVE_GEOMETRY_PREFIX_BYTES,
    readComputerPngNativeGeometry,
    type ComputerNativeGeometryV1,
} from '@happier-dev/protocol/computer/v1';
import { decodeBase64, decodeCanonicalPaddedBase64 } from '@happier-dev/protocol/crypto/base64';
import type { VoiceVisualComputerBinding, VoiceVisualComputerFrameSubscription } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';
import { readDrawnMarksBounds } from '@/components/ui/media/annotation/imageMarkDisclosure';
import type { LiveStreamPlayerState } from '@/sync/domains/machines/peer/mediation/stream/player';
import { decodeImageRgba } from '@/utils/image/decodeImageRgba';
import { readServerAccountScopeOwnerLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { VoiceVisualFeatureRegistration } from '@/voice/visual/registerVoiceVisualFeature';

import { createComputerWatchStream, type ComputerScreenStreamRequest } from './ComputerScreenStreamScope';

const FRAME_DATA_URL = /^data:(image\/(?:png|jpeg|webp));base64,/;

export function startComputerRegionWatch(
    watch: Extract<VoiceVisualFeatureRegistration, { available: true }>['regionWatch'],
    binding: VoiceVisualComputerBinding,
    request: ComputerScreenStreamRequest,
    continuing?: boolean,
): Promise<string | null> {
    if (request.sourceId !== binding.sourceId || !request.accountLifetime) return Promise.resolve('voice_watch_unavailable');
    const { onStatusChange: _viewerStatus, clipboardShortcut: _viewerClipboard, ...relay } = request;
    const stream = createComputerWatchStream({ ...relay,
        accountLifetime: readServerAccountScopeOwnerLifetime(request.accountLifetime),
        inputEnabled: true,
        // The call owns this relay from outside the viewer's page, where the desktop workspace hides everything.
        readsWhileHidden: true,
    });
    const subscribeFrames = subscribeComputerFrames({
        read: () => stream.read()?.playerState,
        subscribe: stream.subscribe,
    });
    return watch.start(binding, subscribeFrames, stream, continuing);
}

type ComputerFrameSource = Readonly<{
    read(): Pick<LiveStreamPlayerState, 'lastFrameUrl' | 'phase' | 'diagnostic'> | null | undefined;
    subscribe(listener: () => void): () => void;
}>;

/** Decode one frame at a time; the latest waiting frame replaces the previous one. */
function subscribeComputerFrames(source: ComputerFrameSource) {
    return (...[receive, signal, selectRegion, heldUri]: [...Parameters<VoiceVisualComputerFrameSubscription>, heldUri?: string]) => {
        let last = heldUri;
        let waiting = heldUri;
        let decoding = false;
        let closed = false;
        const stopped = () => closed || signal.aborted;
        const end = (code: string, cause?: unknown) => { if (!stopped()) receive({ status: 'unavailable', code, cause }); };
        async function drain() {
            decoding = true;
            while (waiting && !stopped()) {
                const url = waiting;
                waiting = undefined;
                const header = FRAME_DATA_URL.exec(url);
                if (!header) { end('computer_frame_unreadable'); break; }
                try {
                    const { width, height, rgba } = await decodeImageRgba(decodeBase64(url.slice(header[0].length)), header[1]!, selectRegion);
                    if (!stopped()) receive({ status: 'frame', width, height, rgba });
                } catch (cause) {
                    end('computer_frame_unreadable', cause);
                    break;
                }
            }
            decoding = false;
        }
        const onPicture = () => {
            const state = source.read();
            if (state?.phase === 'stopped' || state?.phase === 'error' || state?.diagnostic?.reasonCode === 'socket_disconnected') {
                end(state.diagnostic?.reasonCode ?? 'computer_picture_unavailable', state.diagnostic?.failureCause);
                return;
            }
            const url = state?.lastFrameUrl;
            if (!url || url === last) return;
            last = url;
            waiting = url;
            if (!decoding) void drain();
        };
        // Decode the held region before any live image can replace the waiting frame.
        if (waiting) void drain();
        const unsubscribe = source.subscribe(onPicture);
        onPicture();
        return () => {
            closed = true;
            waiting = undefined;
            unsubscribe();
        };
    };
}

export type ComputerScreenPicture = Readonly<{
    up: boolean;
    size: Readonly<{ width: number; height: number }> | null;
    nativeGeometry?: ComputerNativeGeometryV1;
}>;

export function createComputerGuidancePicture() {
    let current: ComputerScreenPicture | null = null;
    let lastFrameUrl: string | undefined;
    const pictureListeners = new Set<() => void>();
    const frameListeners = new Set<() => void>();
    return {
        read: () => current,
        available: () => current?.up === true && !!current.nativeGeometry,
        subscribe(listener: () => void) {
            pictureListeners.add(listener);
            return () => { pictureListeners.delete(listener); };
        },
        report(next: ComputerScreenPicture) {
            current = next;
            for (const listener of pictureListeners) listener();
        },
        readGuidanceBounds: readDrawnMarksBounds,
        subscribeFrames: subscribeComputerFrames({
            read: () => ({ phase: lastFrameUrl ? 'playing' : 'stopped', lastFrameUrl }),
            subscribe(listener) {
                frameListeners.add(listener);
                return () => { frameListeners.delete(listener); };
            },
        }),
        reportFrame(url: string | null) {
            lastFrameUrl = url ?? undefined;
            for (const listener of frameListeners) listener();
        },
    };
}

const geometryBase64Length = Math.ceil(COMPUTER_PNG_NATIVE_GEOMETRY_PREFIX_BYTES / 3) * 4;

function readComputerPictureNativeGeometry(frameUrl: string | null | undefined): ComputerNativeGeometryV1 | undefined {
    if (!frameUrl) return undefined;
    // The shared image codec also labels PNG bytes as JPEG. Check the actual PNG signature.
    const header = /^data:image\/(?:png|jpeg);base64,iVBORw0KGgo/.exec(frameUrl);
    if (!header) return undefined;
    const offset = header[0].length - 'iVBORw0KGgo'.length;
    const bytes = decodeCanonicalPaddedBase64(frameUrl.slice(offset, offset + geometryBase64Length),
        COMPUTER_PNG_NATIVE_GEOMETRY_PREFIX_BYTES, Math.ceil(COMPUTER_PNG_NATIVE_GEOMETRY_PREFIX_BYTES / 3) * 3);
    return bytes ? readComputerPngNativeGeometry(bytes) : undefined;
}

export function ComputerPictureReporter({ up, width, height, frameUrl, onChange, onFrameChange }: Readonly<{
    up: boolean;
    width?: number;
    height?: number;
    frameUrl?: string | null;
    onChange: (picture: ComputerScreenPicture) => void;
    onFrameChange?: (url: string | null) => void;
}>): null {
    const geometry = up ? readComputerPictureNativeGeometry(frameUrl) : undefined;
    const kind = geometry?.kind;
    const { x = 0, y = 0, width: nativeWidth = 0, height: nativeHeight = 0 } = geometry?.bounds ?? {};
    const scaleFactor = geometry?.scaleFactor ?? 0;
    useEffect(() => {
        const size = width && height ? { width, height } : null;
        onChange({
            up, size,
            ...(kind ? { nativeGeometry: { kind, bounds: { x, y, width: nativeWidth, height: nativeHeight }, scaleFactor } } : {}),
        });
    }, [height, kind, nativeHeight, nativeWidth, onChange, scaleFactor, up, width, x, y]);
    useEffect(() => { onFrameChange?.(up ? frameUrl ?? null : null); }, [frameUrl, onFrameChange, up]);
    return null;
}
