import * as React from 'react';
import { View } from 'react-native';

import { resolveLocalPreviewIframeSandbox } from '@/sync/domains/browser/adapters/targets/localPreview';

import { WEBVIEW_LOAD_FAILED_ERROR_CODE } from '@/sync/domains/browser/control/lifecycle';
import type { BrowserViewLifecycleEmitter } from '@/sync/domains/browser/control';

import { BrowserFirstPictureCover } from '../frame/BrowserFirstPictureCover';
import { BrowserViewFrame } from '../frame/BrowserViewFrame.web';
import { browserFrameStyles } from '../frame/styles';
import { DesktopWebViewEngine, type DesktopWebViewEngineBridge } from '../frame/engines/DesktopWebViewEngine';
import type { BrowserControlViewState } from '@/sync/domains/browser/control/state';
import type { BrowserSurfaceLifecycleState } from '../surfaces/browserSurfaceLifecycle';
import type {
    BrowserAutomationEngineBridgeConfig,
    BrowserDiagnosticsEngineBridgeConfig,
    BrowserFrameRecovery,
    BrowserFrameNavigationCommand,
} from '../frame/types';

export function LocalPreviewTarget(props: Readonly<{
    title: string;
    url: string;
    testID: string;
    view?: BrowserControlViewState;
    profileId?: string | null;
    bridge?: DesktopWebViewEngineBridge;
    occlusionProbe?: () => boolean;
    lifecycleState?: BrowserSurfaceLifecycleState;
    onHoveredLinkChange?: (destination: string | null) => void;
    navigationKey?: string;
    navigationCommand?: BrowserFrameNavigationCommand;
    onLoad?: () => void;
    onError?: () => void;
    /** What the ended-preview state offers (last page, Open again, Close tab). */
    recovery?: BrowserFrameRecovery;
    diagnostics?: BrowserDiagnosticsEngineBridgeConfig;
    automation?: BrowserAutomationEngineBridgeConfig;
    /**
     * B-2 cause-2: the iframe's `onLoad`/`onError` are mapped to page-load lifecycle signals so the
     * control reducer transitions `loading → ready/failed`. The document's navigation reporter
     * owns the address; a cross-origin load notification cannot read its current location.
     */
    onLifecycle?: BrowserViewLifecycleEmitter;
}>): React.ReactElement {
    const onLifecycle = React.useCallback<BrowserViewLifecycleEmitter>((signal) => {
        if (signal.kind === 'loadFailed') {
            // A failed preview document is a transport refusal; retain more specific native and proxy reasons.
            props.onLifecycle?.({
                ...signal,
                errorCode: signal.errorCode === WEBVIEW_LOAD_FAILED_ERROR_CODE
                    ? 'preview_transport_unavailable' : signal.errorCode,
            });
        } else {
            props.onLifecycle?.(signal);
        }
    }, [props.onLifecycle]);
    // The view whose page has reported itself, though one hanging file may hold its load, or whose frame has a message of its own.
    const [shownViewId, setShownViewId] = React.useState<string | null>(null);
    const showFrame = () => setShownViewId(props.view?.viewId ?? null);
    if (props.view?.engineKind === 'desktopWebView') {
        if (!props.profileId) {
            return <BrowserViewFrame engine={{ kind: 'unavailable', reasonCode: 'browser_profile_missing', testID: props.testID }} />;
        }
        return <DesktopWebViewEngine
            view={props.view}
            url={props.url}
            profileId={props.profileId}
            testID={props.testID}
            bridge={props.bridge}
            occlusionProbe={props.occlusionProbe}
            lifecycleState={props.lifecycleState}
            onHoveredLinkChange={props.onHoveredLinkChange}
            diagnostics={props.diagnostics}
            automation={props.automation}
            navigationCommand={props.navigationCommand}
            onLifecycle={onLifecycle}
        />;
    }
    return (
        <View style={browserFrameStyles.root}>
            <BrowserViewFrame
                engine={{
                    kind: 'webIframe',
                    localPreview: true,
                    title: props.title,
                    url: props.url,
                    sandbox: resolveLocalPreviewIframeSandbox(props.url),
                    testID: props.testID,
                    navigationKey: props.navigationKey,
                    navigationCommand: props.navigationCommand,
                    onLoad: () => {
                        props.onLoad?.();
                        onLifecycle?.({ kind: 'loadFinished' });
                    },
                    onError: () => {
                        showFrame();
                        props.onError?.();
                        onLifecycle?.({ kind: 'loadFailed', errorCode: WEBVIEW_LOAD_FAILED_ERROR_CODE, url: props.url });
                    },
                    // The preview's own documents are the only source of its history truth.
                    onNavigationStateChange: (navigationState) => {
                        if (navigationState.url) showFrame();
                        onLifecycle?.({ kind: 'navigationStateChanged', ...navigationState });
                    },
                    // The proxy's refusal is the page's outcome: the view settles as failed with that reason.
                    onPreviewRefused: (reasonCode) => {
                        showFrame();
                        props.onError?.();
                        onLifecycle?.({ kind: 'loadFailed', errorCode: reasonCode, url: props.url });
                    },
                    recovery: props.recovery,
                    diagnostics: props.diagnostics,
                    automation: props.automation,
                }}
            />
            <BrowserFirstPictureCover testID={props.testID} view={props.view} host={props.title} url={props.url}
                pending={props.view?.loadingState === 'loading' && shownViewId !== props.view.viewId} />
        </View>
    );
}
