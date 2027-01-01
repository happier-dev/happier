import * as React from 'react';

import type { BrowserStreamedSurfaceRuntime } from '../adapters/BrowserStreamedTarget';

type BrowserStreamedChrome = Pick<BrowserStreamedSurfaceRuntime,
    'machineName' | 'firstUse' | 'firstUseTargetUrl' | 'firstUseFailure' | 'unavailableReason' | 'onRetry' | 'closedAfterRestart' | 'missingView' | 'onReopen'> & Readonly<{
    /** This viewer is the person in control (the daemon's per-stream projection); null until it says. */
    viewerControlling: boolean | null;
    /** This viewer's live stream, by which it asks for control. */
    viewerId?: string;
    viewport: NonNullable<BrowserStreamedSurfaceRuntime['input']>['viewport'];
}>;

function viewerControllingOf(runtime: BrowserStreamedSurfaceRuntime | null): boolean | null {
    return runtime?.input?.viewerInput?.controlling ?? null;
}

const ChromeContext = React.createContext<BrowserStreamedChrome | null | undefined>(undefined);
const PictureContext = React.createContext<BrowserStreamedSurfaceRuntime | null | undefined>(undefined);

/** Keep the existing stream owner below the host; only its picture subscribes to frames. */
export function BrowserStreamedSurfaceScope(props: Readonly<{
    runtime: BrowserStreamedSurfaceRuntime | null;
    children: React.ReactNode;
}>): React.ReactElement {
    const runtime = props.runtime;
    const present = runtime !== null;
    const machineName = runtime?.machineName ?? null;
    const firstUse = runtime?.firstUse;
    const firstUseTargetUrl = runtime?.firstUseTargetUrl;
    const firstUseFailure = runtime?.firstUseFailure;
    const unavailableReason = runtime?.unavailableReason;
    const onRetry = runtime?.onRetry;
    const closedAfterRestart = runtime?.closedAfterRestart;
    const missingView = runtime?.missingView;
    const onReopen = runtime?.onReopen;
    const viewerControlling = viewerControllingOf(runtime);
    const viewerId = runtime?.input?.streamId;
    const viewport = runtime?.input?.viewport;
    const chrome = React.useMemo<BrowserStreamedChrome | null>(() => present
        ? { machineName, firstUse, firstUseTargetUrl, firstUseFailure, unavailableReason, onRetry, closedAfterRestart, missingView, onReopen, viewerControlling, viewerId, viewport } : null,
    [present, machineName, firstUse, firstUseTargetUrl, firstUseFailure, unavailableReason, onRetry, closedAfterRestart, missingView, onReopen, viewerControlling, viewerId, viewport]);
    return <ChromeContext.Provider value={chrome}>
        <PictureContext.Provider value={runtime}>{props.children}</PictureContext.Provider>
    </ChromeContext.Provider>;
}

/** Explicit runtimes remain usable by standalone shells without a live scope. */
export function useBrowserStreamedChrome(fallback: BrowserStreamedSurfaceRuntime | null): BrowserStreamedChrome | null {
    const runtime = React.useContext(ChromeContext);
    const standalone = React.useMemo(() => fallback ? { ...fallback, viewerControlling: viewerControllingOf(fallback), viewerId: fallback.input?.streamId, viewport: fallback.input?.viewport } : null, [fallback]);
    return runtime === undefined ? standalone : runtime;
}

export function useBrowserStreamedPicture(fallback: BrowserStreamedSurfaceRuntime | null): BrowserStreamedSurfaceRuntime | null {
    const runtime = React.useContext(PictureContext);
    return runtime === undefined ? fallback : runtime;
}
