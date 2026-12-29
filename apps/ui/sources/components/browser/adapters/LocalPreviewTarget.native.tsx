import * as React from 'react';
import { View } from 'react-native';
import type { BrowserControlViewState } from '@/sync/domains/browser/control/state';
import type { BrowserSurfaceLifecycleState } from '../surfaces/browserSurfaceLifecycle';

import { resolveUrlOrigin } from '@/sync/domains/browser/adapters/targets/localPreview';
import { WEBVIEW_LOAD_FAILED_ERROR_CODE } from '@/sync/domains/browser/control/lifecycle';
import type { BrowserViewLifecycleEmitter } from '@/sync/domains/browser/control';

import { BrowserFirstPictureCover } from '../frame/BrowserFirstPictureCover';
import { BrowserViewFrame } from '../frame/BrowserViewFrame.native';
import { browserFrameStyles } from '../frame/styles';
import type {
    BrowserAutomationEngineBridgeConfig,
    BrowserDiagnosticsEngineBridgeConfig,
    BrowserFrameNavigationCommand,
} from '../frame/types';

export function LocalPreviewTarget(props: Readonly<{
    title: string;
    url: string;
    testID: string;
    view?: BrowserControlViewState;
    profileId?: string | null;
    lifecycleState?: BrowserSurfaceLifecycleState;
    navigationCommand?: BrowserFrameNavigationCommand;
    onLoadStart?: () => void;
    onLoadEnd?: () => void;
    onError?: () => void;
    onBlockedNavigation?: (url: string) => void;
    diagnostics?: BrowserDiagnosticsEngineBridgeConfig;
    automation?: BrowserAutomationEngineBridgeConfig;
    /** B-2 cause-2: maps native `onLoadStart`/`onLoad`/`onError` to control-reducer lifecycle. */
    onLifecycle?: BrowserViewLifecycleEmitter;
}>): React.ReactElement {
    const onLifecycle = props.onLifecycle;
    // The view whose first page is laid out, though not every file of it has arrived, or which failed.
    const [shownViewId, setShownViewId] = React.useState<string | null>(null);
    const showFrame = () => setShownViewId(props.view?.viewId ?? null);
    const origin = resolveUrlOrigin(props.url);
    if (!origin) {
        return (
            <BrowserViewFrame
                engine={{
                    kind: 'unavailable',
                    reasonCode: 'invalid_url',
                    testID: props.testID,
                }}
            />
        );
    }

    return (
        <View style={browserFrameStyles.root}>
            <BrowserViewFrame
                engine={{
                    kind: 'nativeWebView',
                    title: props.title,
                    url: props.url,
                    testID: props.testID,
                    navigationCommand: props.navigationCommand,
                    originWhitelist: [origin],
                    onFirstPicture: showFrame,
                    onLoadStart: () => {
                        props.onLoadStart?.();
                        onLifecycle?.({ kind: 'loadStarted', url: props.url });
                    },
                    // The WebView navigation callback owns the document's current address.
                    onLoad: () => onLifecycle?.({ kind: 'loadFinished' }),
                    onLoadEnd: props.onLoadEnd,
                    onError: () => {
                        showFrame();
                        props.onError?.();
                        onLifecycle?.({ kind: 'loadFailed', errorCode: WEBVIEW_LOAD_FAILED_ERROR_CODE, url: props.url });
                    },
                    // G4: the WebView's own navigation snapshot is the only producer of back/forward
                    // history truth for this engine.
                    onNavigationStateChange: (navigationState) => onLifecycle?.({
                        kind: 'navigationStateChanged',
                        ...navigationState,
                    }),
                    onBlockedNavigation: props.onBlockedNavigation,
                    diagnostics: props.diagnostics,
                    automation: props.automation,
                }}
            />
            <BrowserFirstPictureCover testID={props.testID} view={props.view} host={props.title} url={props.url}
                pending={props.view?.loadingState === 'loading' && shownViewId !== props.view.viewId} />
        </View>
    );
}
