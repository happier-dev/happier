import * as React from 'react';
import { Image } from 'react-native';
import type { BrowserEventV1 } from '@happier-dev/protocol/browser/events/v1';
import type { ImageRectV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';

import type { BrowserStreamedSurfaceRuntime } from '@/components/browser/adapters/BrowserStreamedTarget';
import { useBrowserStreamedSurfaceRuntime } from '@/components/browser/streamed/useBrowserStreamedSurfaceRuntime';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { applyBrowserControlEvent, createBrowserControlState } from '@/sync/domains/browser/control/reducer';

import { readLiveAppFeaturePicture } from './renderAppFeatureCover';

export type TesterScreen = Readonly<{
    runtime: BrowserStreamedSurfaceRuntime | null;
    /** Where the app stands that the tester has open ("localhost:5173"). */
    address: string | null;
    /** The size of the screen the tester measures its parts on. */
    measuredOn: Readonly<{ width: number; height: number }> | null;
    /** The part the tester points at, out of the picture that is there now. */
    readPart: (crop: ImageRectV1) => Promise<Uint8Array | null>;
}>;

const frameSize = (uri: string) => new Promise<Readonly<{ width: number; height: number }>>((resolve, reject) =>
    Image.getSize(uri, (width, height) => resolve({ width, height }), reject));

/** The app a tester has open in its own Browser, watched without taking part. The Browser of a tester carries its Session's id. */
export function useTesterScreen(input: Readonly<{ sessionId: string | null; serverId: string | null; enabled: boolean }>): TesterScreen {
    const { sessionId } = input;
    const [state, setState] = React.useState(() => ({ sessionId, control: createBrowserControlState() }));
    const onBrowserEvent = React.useCallback((event: BrowserEventV1) => {
        if (event.browserSessionId !== sessionId) return;
        setState(current => ({ sessionId, control: applyBrowserControlEvent(current.sessionId === sessionId ? current.control : createBrowserControlState(), event) }));
    }, [sessionId]);
    const control = state.sessionId === sessionId ? state.control : null;
    const views = Object.values(control?.viewsById ?? {});
    const view = views.find(({ target }) => target === control?.currentTarget) ?? views.at(-1) ?? null;
    const runtime = useBrowserStreamedSurfaceRuntime({ view, browserSessionId: sessionId, sessionRpcSessionId: sessionId, serverId: input.serverId,
        interactionEnabled: false, enabled: input.enabled && sessionId !== null, onBrowserEvent });
    const viewport = runtime?.input?.viewport;
    const width = viewport ? viewport.width * viewport.deviceScaleFactor : null;
    const height = viewport ? viewport.height * viewport.deviceScaleFactor : null;
    const measuredOn = React.useMemo(() => width && height ? { width, height } : null, [height, width]);
    const readPart = useEventCallback(async (crop: ImageRectV1) => {
        const uri = runtime?.playerState?.lastFrameUrl;
        if (!uri) return null;
        try {
            const size = await frameSize(uri);
            return await readLiveAppFeaturePicture({ uri, ...size }, crop, measuredOn ?? size);
        } catch {
            // The next picture of the stream already took its place; the feature stands with its words until its recording is there.
            return null;
        }
    });
    const url = view?.currentUrl ?? null;
    const address = React.useMemo(() => { try { return url ? new URL(url).host || null : null; } catch { return null; } }, [url]);
    return React.useMemo(() => ({ runtime, address, measuredOn, readPart }), [address, measuredOn, readPart, runtime]);
}
