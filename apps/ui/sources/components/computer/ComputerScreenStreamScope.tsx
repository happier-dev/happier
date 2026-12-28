import * as React from 'react';

import {
    resolveBrowserStreamedSurfaceState,
    type BrowserStreamedSurfaceRuntime,
} from '@/components/browser/adapters/BrowserStreamedTarget';

import { useDisplayedFrameSize } from '@/components/stream/LiveStreamPlayer';
import { useComputerScreenStream, type ComputerScreenStreamInput } from './useComputerScreenStream';
import type { LiveStreamPlayerDiagnostic } from '@/sync/domains/machines/peer/mediation/stream/diagnostics';

export type ComputerScreenStreamRequest = ComputerScreenStreamInput & Readonly<{
    onStatusChange: () => void;
}>;

/** A watch's relay presentation, shared with the viewer if it is open. */
export function createComputerWatchStream(input: ComputerScreenStreamInput) {
    let runtime: BrowserStreamedSurfaceRuntime | null = null;
    const listeners = new Set<() => void>();
    return {
        input,
        read: () => runtime,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        publish(next: BrowserStreamedSurfaceRuntime | null) {
            if (next === runtime) return;
            runtime = next;
            for (const listener of listeners) listener();
        },
    };
}

export type ComputerWatchStream = ReturnType<typeof createComputerWatchStream>;

type ComputerScreenChrome = Readonly<{
    hasPlayer: boolean;
    connecting: boolean;
    surfaceState: ReturnType<typeof resolveBrowserStreamedSurfaceState>;
    phase: NonNullable<BrowserStreamedSurfaceRuntime['playerState']>['phase'] | undefined;
    diagnosticCode: string | undefined;
    failureCause?: LiveStreamPlayerDiagnostic['failureCause'];
    effectAttempted?: LiveStreamPlayerDiagnostic['effectAttempted'];
    pausedAtMs: number | undefined;
    frameSize: ReturnType<typeof useDisplayedFrameSize>['frameSize'];
    onImageSize?: ReturnType<typeof useDisplayedFrameSize>['onImageSize'];
    input: BrowserStreamedSurfaceRuntime['input'];
    onRetry: BrowserStreamedSurfaceRuntime['onRetry'];
}>;

const ChromeContext = React.createContext<ComputerScreenChrome>({
    hasPlayer: false, connecting: false, surfaceState: 'unavailable', phase: undefined,
    diagnosticCode: undefined, pausedAtMs: undefined, frameSize: null, input: null, onRetry: undefined,
});
const PictureContext = React.createContext<BrowserStreamedSurfaceRuntime | null>(null);

/** The existing relay owner lives below both Session and Machine control models. */
export function ComputerScreenStreamOwner(props: React.PropsWithChildren<Readonly<{
    input: ComputerScreenStreamRequest;
}>>): React.ReactElement {
    const runtime = useComputerScreenStream(props.input);
    const phase = runtime?.playerState?.phase ?? null;
    const { enabled, onStatusChange } = props.input;
    // Initial control demand reads selection once; active streams push their own status.
    // A terminal stream still reconciles a closed or unavailable selection.
    React.useEffect(() => {
        if (enabled !== false && (phase === 'stopped' || phase === 'error')) onStatusChange();
    }, [enabled, onStatusChange, phase]);
    return <ComputerScreenStreamScope runtime={runtime}>{props.children}</ComputerScreenStreamScope>;
}

/** Chrome consumes only lifecycle, input and geometry; only the picture consumes frames. */
export function ComputerScreenStreamScope(props: React.PropsWithChildren<Readonly<{
    runtime: BrowserStreamedSurfaceRuntime | null;
}>>): React.ReactElement {
    const runtime = props.runtime;
    const player = runtime?.playerState;
    const hasPlayer = player != null;
    const connecting = runtime?.connecting === true;
    const surfaceState = resolveBrowserStreamedSurfaceState(player ?? null);
    const phase = player?.phase;
    const diagnosticCode = player?.diagnostic?.reasonCode;
    const failureCause = player?.diagnostic?.failureCause;
    const effectAttempted = player?.diagnostic?.effectAttempted;
    const pausedAtMs = surfaceState === 'stalled' ? player?.lastFrameAtMs : undefined;
    const { frameSize, onImageSize } = useDisplayedFrameSize();
    const input = runtime?.input;
    const onRetry = runtime?.onRetry;
    const chrome = React.useMemo<ComputerScreenChrome>(() => ({
        hasPlayer, connecting, surfaceState, phase, diagnosticCode, failureCause, effectAttempted, pausedAtMs, frameSize, onImageSize, input, onRetry,
    }), [hasPlayer, connecting, surfaceState, phase, diagnosticCode, failureCause, effectAttempted, pausedAtMs, frameSize, onImageSize, input, onRetry]);
    return <ChromeContext.Provider value={chrome}>
        <PictureContext.Provider value={runtime}>{props.children}</PictureContext.Provider>
    </ChromeContext.Provider>;
}

export function useComputerScreenChrome(): ComputerScreenChrome {
    return React.useContext(ChromeContext);
}

export function useComputerScreenPicture(): BrowserStreamedSurfaceRuntime | null {
    return React.useContext(PictureContext);
}
