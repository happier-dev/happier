import * as React from 'react';
import { View } from 'react-native';

import {
    WEBVIEW_LOAD_FAILED_ERROR_CODE,
    type BrowserViewLifecycleEmitter,
} from '@/sync/domains/browser/control/lifecycle';
import type { BrowserControlViewState } from '@/sync/domains/browser/control/state';

import { BrowserFrameUnavailable } from '../frame/BrowserFrameUnavailable';
import { BrowserFirstPictureCover, readFirstPictureHost } from '../frame/BrowserFirstPictureCover';
import { BrowserViewFrame } from '../frame/BrowserViewFrame.native';
import { browserFrameStyles } from '../frame/styles';
import type {
    BrowserAutomationEngineBridgeConfig,
    BrowserDiagnosticsEngineBridgeConfig,
    BrowserFrameNavigationCommand,
} from '../frame/types';
import type { BrowserSurfaceLifecycleState } from '../surfaces/browserSurfaceLifecycle';

function resolveExternalUrl(view: BrowserControlViewState): string | null {
    if (view.target.kind !== 'externalUrl') {
        return null;
    }
    return view.pendingUrl ?? view.currentUrl ?? view.target.url ?? null;
}

/**
 * The native (ios/android) external-URL frame: a mobile WebView can host arbitrary third-party
 * sites, so an allowed external URL renders inline. `originWhitelist: ['*']` lets the page follow
 * cross-origin links the way a normal browser tab would.
 */
export function ExternalUrlTarget(props: Readonly<{
    testID: string;
    view?: BrowserControlViewState | null;
    profileId?: string | null;
    diagnostics?: BrowserDiagnosticsEngineBridgeConfig | null;
    automation?: BrowserAutomationEngineBridgeConfig;
    navigationKey?: string;
    navigationCommand?: BrowserFrameNavigationCommand;
    onLifecycle?: BrowserViewLifecycleEmitter;
    lifecycleState?: BrowserSurfaceLifecycleState;
    nowMs?: () => number;
    reasonCode?: string;
    onOpenInSystemBrowser?: () => void;
}>): React.ReactElement {
    const view = props.view;
    const isExternalUrl = view?.target.kind === 'externalUrl' && view.adapterKind === 'externalUrl';
    const externalUrl = view && isExternalUrl ? resolveExternalUrl(view) : null;
    const onLifecycle = props.onLifecycle;
    // The view whose first page is laid out, though not every file of it has arrived, or which failed.
    const [shownViewId, setShownViewId] = React.useState<string | null>(null);

    if (view && isExternalUrl && view.engineKind === 'nativeWebView' && externalUrl) {
        return (
            <View style={browserFrameStyles.root}>
                <BrowserViewFrame
                    engine={{
                        kind: 'nativeWebView',
                        title: view.title ?? view.target.display?.title ?? externalUrl,
                        url: externalUrl,
                        testID: props.testID,
                        navigationCommand: props.navigationCommand,
                        originWhitelist: ['*'],
                        onFirstPicture: () => setShownViewId(view.viewId),
                        // B-2 cause-2: native page-load callbacks drive the control-reducer lifecycle.
                        onLoadStart: () => onLifecycle?.({ kind: 'loadStarted', url: externalUrl }),
                        onLoad: () => onLifecycle?.({ kind: 'loadFinished', url: externalUrl }),
                        onError: () => {
                            setShownViewId(view.viewId);
                            onLifecycle?.({ kind: 'loadFailed', errorCode: WEBVIEW_LOAD_FAILED_ERROR_CODE, url: externalUrl });
                        },
                        // G4: the WebView's own navigation snapshot is the only producer of
                        // back/forward history truth for this engine.
                        onNavigationStateChange: (navigationState) => onLifecycle?.({
                            kind: 'navigationStateChanged',
                            ...navigationState,
                        }),
                        ...(props.diagnostics ? { diagnostics: props.diagnostics } : {}),
                        ...(props.automation ? { automation: props.automation } : {}),
                    }}
                />
                <BrowserFirstPictureCover testID={props.testID} view={view} host={readFirstPictureHost(externalUrl)} url={externalUrl}
                    pending={view.loadingState === 'loading' && shownViewId !== view.viewId} />
            </View>
        );
    }

    return (
        <BrowserFrameUnavailable
            testID={props.testID}
            reasonCode={props.reasonCode ?? 'external_url_unavailable'}
        />
    );
}
