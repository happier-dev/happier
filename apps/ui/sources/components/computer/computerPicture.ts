import { useEffect } from 'react';
import {
    COMPUTER_PNG_NATIVE_GEOMETRY_PREFIX_BYTES,
    readComputerPngNativeGeometry,
    type ComputerNativeGeometryV1,
} from '@happier-dev/protocol/computer/v1';
import { decodeBase64, decodeCanonicalPaddedBase64 } from '@happier-dev/protocol/crypto/base64';
import type { VoiceVisualComputerBinding, VoiceVisualComputerFrameSubscription } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';
import { decodeImageRgba } from '@/utils/image/decodeImageRgba';
import { readServerAccountScopeOwnerLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { VoiceVisualFeatureRegistration } from '@/voice/visual/registerVoiceVisualFeature';

import { createComputerWatchStream, type ComputerScreenStreamRequest, type ComputerWatchStream } from './ComputerScreenStreamScope';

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
    return watch.start(binding, subscribeComputerWatchFrames(stream), stream, continuing);
}

/** Decode one frame at a time; the latest waiting frame replaces the previous one. */
function subscribeComputerWatchFrames(stream: ComputerWatchStream): VoiceVisualComputerFrameSubscription {
    return (receive, signal, selectRegion) => {
        let last: string | undefined;
        let waiting: string | undefined;
        let decoding = false;
        const end = (code: string, cause?: unknown) => { if (!signal.aborted) receive({ status: 'unavailable', code, cause }); };
        async function drain() {
            decoding = true;
            while (waiting && !signal.aborted) {
                const url = waiting;
                waiting = undefined;
                const header = FRAME_DATA_URL.exec(url);
                if (!header) { end('computer_frame_unreadable'); break; }
                try {
                    const { width, height, rgba } = await decodeImageRgba(decodeBase64(url.slice(header[0].length)), header[1]!, selectRegion);
                    if (!signal.aborted) receive({ status: 'frame', width, height, rgba });
                } catch (cause) {
                    end('computer_frame_unreadable', cause);
                    break;
                }
            }
            decoding = false;
        }
        const onPicture = () => {
            const state = stream.read()?.playerState;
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
        const unsubscribe = stream.subscribe(onPicture);
        onPicture();
        return unsubscribe;
    };
}

export type ComputerScreenPicture = Readonly<{
    up: boolean;
    size: Readonly<{ width: number; height: number }> | null;
    nativeGeometry?: ComputerNativeGeometryV1;
}>;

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

export function ComputerPictureReporter({ up, width, height, frameUrl, onChange }: Readonly<{
    up: boolean;
    width?: number;
    height?: number;
    frameUrl?: string | null;
    onChange: (picture: ComputerScreenPicture) => void;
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
    return null;
}
