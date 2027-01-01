import * as React from 'react';
import { Platform } from 'react-native';
import { WebView } from 'react-native-webview';

import {
    buildInjectedBrowserDiagnosticsElementPickerCommandScript,
    buildInjectedBrowserDiagnosticsEvalCommandScript,
    buildInjectedBrowserDiagnosticsGetPropertiesCommandScript,
    buildInjectedBrowserDiagnosticsReleaseObjectGroupCommandScript,
    buildInjectedBrowserDiagnosticsScript,
    createNativeWebViewPageInfoDiagnosticEvent,
    createNativeWebViewUnavailableDiagnosticEvent,
    parseInjectedBrowserDiagnosticsMessage,
} from '../../adapters/diagnostics';
import { useUiSurfaceElementRef, useUiSurfaceLifetimeEffect } from '@/components/plugins/hostApi/useUiSurfaceOwnerLifetime';
import { createNativeWebViewAutomationOwner } from '../../adapters/automation';
import { createBrowserNativeNavigationGuard, isBrowserInlineDocumentUrl } from '@/sync/domains/browser/adapters/nativeNavigation';

import type {
    BrowserAutomationEngineBridgeConfig,
    BrowserDiagnosticsEngineBridgeConfig,
    BrowserFrameMessageReceipt,
    BrowserFrameNavigationCommand,
    BrowserFrameNavigationState,
    BrowserNativeFrameMessageBridgeConfig,
    NativeWebViewSource,
} from '../types';

/**
 * The `WebViewNavigation` payload `react-native-webview` hands to `onNavigationStateChange`. It is
 * the raw nativeEvent (the library unwraps it before calling), and it fires from the load-start and
 * load-finish paths only — never from the error path.
 */
type NativeWebViewNavigationState = Readonly<{
    canGoBack?: boolean;
    canGoForward?: boolean;
    loading?: boolean;
    title?: string;
    url?: string;
}>;

type NativeWebViewCallbackEvent = Readonly<{
    nativeEvent?: Readonly<{
        code?: number | string;
        data?: string;
        description?: string;
        loading?: boolean;
        title?: string;
        url?: string;
    }>;
}>;

type NativeWebViewInstance = WebView<unknown>;

function readNativeErrorCode(event: NativeWebViewCallbackEvent | undefined, fallback: string): string {
    const code = event?.nativeEvent?.code;
    if (code !== undefined && code !== null && String(code).trim().length > 0) {
        return String(code);
    }

    return fallback;
}

/** WebKit holds a load's progress at one half until the first layout; Chromium passes it once the document is parsed. */
const FIRST_LAYOUT_PROGRESS = 0.5;

const INLINE_ORIGIN_WHITELIST = ['*'];
const MemoizedWebView = React.memo(WebView);

function buildNativeBridgeResponseScript(response: unknown): string {
    const data = JSON.stringify(JSON.stringify(response));
    return `(function(){var data=${data};var event;try {event = new MessageEvent("message", { data: data });} catch (error) {event = document.createEvent("MessageEvent");event.initMessageEvent("message", false, false, data, "*", "", null, null);}window.dispatchEvent(event);document.dispatchEvent(event);})();true;`;
}

export const NativeWebViewEngine = React.memo(function NativeWebViewEngine(props: Readonly<{
    title: string;
    testID: string;
    navigationCommand?: BrowserFrameNavigationCommand;
    originWhitelist: readonly string[];
    javaScriptEnabled?: boolean;
    mixedContentMode?: 'never' | 'compatibility' | 'always';
    onFirstPicture?: () => void;
    onLoadStart?: () => void;
    onLoad?: () => void;
    onLoadEnd?: () => void;
    onError?: () => void;
    /**
     * G4: the ONLY producer of back/forward history truth for this engine. `WebView` reports a full
     * navigation snapshot at load start and after a successful load; the adapter turns it into the
     * `navigationStateChanged` lifecycle signal so the toolbar's Back/Forward can enable.
     */
    onNavigationStateChange?: (navigationState: BrowserFrameNavigationState) => void;
    onBlockedNavigation?: (url: string) => void;
    onUnexpectedNavigation?: () => void;
    diagnostics?: BrowserDiagnosticsEngineBridgeConfig;
    automation?: BrowserAutomationEngineBridgeConfig;
    nativeMessageBridge?: BrowserNativeFrameMessageBridgeConfig;
}> & NativeWebViewSource): React.ReactElement {
    const inlineDocument = props.html !== undefined;
    const bridgeDocument = React.useMemo(() => ({ active: true }), [props.html, props.url]);
    useUiSurfaceLifetimeEffect(() => () => { bridgeDocument.active = false; }, [bridgeDocument]);
    const hasLoadedInlineDocumentRef = React.useRef(false);
    const inlineDocumentUrlRef = React.useRef('about:blank');
    useUiSurfaceLifetimeEffect(() => {
        hasLoadedInlineDocumentRef.current = false;
        inlineDocumentUrlRef.current = 'about:blank';
    }, [props.html, props.url]);
    const [webViewRef, setWebViewRef] = useUiSurfaceElementRef<NativeWebViewInstance>();
    const webViewFocusedRef = React.useRef(false);
    const transientActivationTokenRef = React.useRef<object | null>(null);
    const automationMessageListenersRef = React.useRef<Set<(raw: string) => void> | null>(null);
    const onBlockedNavigationRef = React.useRef(props.onBlockedNavigation);
    onBlockedNavigationRef.current = props.onBlockedNavigation;
    const shouldStartLoad = React.useMemo(() => createBrowserNativeNavigationGuard({
        allowedOrigins: props.originWhitelist,
        inlineDocument,
        onBlockedNavigation: props.onBlockedNavigation,
    }), [inlineDocument, props.onBlockedNavigation, props.originWhitelist]);
    const diagnosticsRef = React.useRef(props.diagnostics);
    diagnosticsRef.current = props.diagnostics;
    const diagnosticsEventSequenceRef = React.useRef(0);

    const nextNativeDiagnosticsEventId = React.useCallback((kind: string): string => {
        const diagnostics = props.diagnostics;
        diagnosticsEventSequenceRef.current += 1;
        return [
            diagnostics?.collectorId ?? 'native',
            diagnostics?.navigationGeneration ?? 0,
            'nativeCallback',
            kind,
            diagnosticsEventSequenceRef.current,
        ].join(':');
    }, [props.diagnostics]);

    const emitNativePageInfo = React.useCallback((
        event: NativeWebViewCallbackEvent | undefined,
        loading: boolean,
    ) => {
        const diagnostics = props.diagnostics;
        if (!diagnostics) return;

        diagnostics.onEvents([
            createNativeWebViewPageInfoDiagnosticEvent({
                eventId: nextNativeDiagnosticsEventId('pageInfo.snapshot'),
                browserSessionId: diagnostics.browserSessionId,
                viewId: diagnostics.viewId,
                navigationGeneration: diagnostics.navigationGeneration,
                capturedAtMs: Date.now(),
                url: event?.nativeEvent?.url ?? props.url ?? 'about:blank',
                loading: event?.nativeEvent?.loading ?? loading,
                title: event?.nativeEvent?.title,
            }),
        ]);
    }, [nextNativeDiagnosticsEventId, props.diagnostics, props.url]);

    const emitNativeUnavailable = React.useCallback((
        event: NativeWebViewCallbackEvent | undefined,
        unavailableReason: 'collector_unavailable' | 'page_crashed',
        fallbackErrorCode: string,
    ) => {
        const diagnostics = props.diagnostics;
        if (!diagnostics) return;

        diagnostics.onEvents([
            createNativeWebViewUnavailableDiagnosticEvent({
                eventId: nextNativeDiagnosticsEventId('diagnostics.unavailable'),
                browserSessionId: diagnostics.browserSessionId,
                viewId: diagnostics.viewId,
                navigationGeneration: diagnostics.navigationGeneration,
                capturedAtMs: Date.now(),
                unavailableReason,
                errorCode: readNativeErrorCode(event, fallbackErrorCode),
            }),
        ]);
    }, [nextNativeDiagnosticsEventId, props.diagnostics]);

    const handleLoadStart = React.useCallback((event: NativeWebViewCallbackEvent) => {
        if (inlineDocument && hasLoadedInlineDocumentRef.current) {
            const url = event.nativeEvent?.url;
            // Native load-start also reports history updates (Android) and
            // accepted top-frame navigation actions (iOS), including anchors.
            if (url && isBrowserInlineDocumentUrl(url) && url !== inlineDocumentUrlRef.current) {
                inlineDocumentUrlRef.current = url;
            } else {
                bridgeDocument.active = false;
                props.onUnexpectedNavigation?.();
                return;
            }
        }
        props.onLoadStart?.();
        emitNativePageInfo(event, true);
    }, [bridgeDocument, emitNativePageInfo, inlineDocument, props.onLoadStart, props.onUnexpectedNavigation]);

    const onFirstPicture = props.onFirstPicture;
    const handleLoadProgress = React.useCallback((event: Readonly<{ nativeEvent: Readonly<{ progress: number }> }>) => {
        if (event.nativeEvent.progress > FIRST_LAYOUT_PROGRESS) onFirstPicture?.();
    }, [onFirstPicture]);

    const handleLoadEnd = React.useCallback((event: NativeWebViewCallbackEvent) => {
        if (inlineDocument) hasLoadedInlineDocumentRef.current = true;
        props.onLoadEnd?.();
        emitNativePageInfo(event, false);
    }, [emitNativePageInfo, inlineDocument, props.onLoadEnd]);

    const handleLoadError = React.useCallback((event: NativeWebViewCallbackEvent) => {
        props.onError?.();
        emitNativeUnavailable(event, 'collector_unavailable', 'webview_load_failed');
    }, [emitNativeUnavailable, props.onError]);

    const onNavigationStateChangeProp = props.onNavigationStateChange;
    const handleNavigationStateChange = React.useCallback((navigationState: NativeWebViewNavigationState) => {
        onNavigationStateChangeProp?.({
            url: navigationState.url ?? props.url ?? 'about:blank',
            title: navigationState.title ?? null,
            loading: navigationState.loading === true,
            canGoBack: navigationState.canGoBack === true,
            canGoForward: navigationState.canGoForward === true,
        });
    }, [onNavigationStateChangeProp, props.url]);

    const handleProcessCrash = React.useCallback(() => {
        props.onError?.();
        emitNativeUnavailable(undefined, 'page_crashed', 'webview_process_crashed');
    }, [emitNativeUnavailable, props.onError]);

    const injectedJavaScript = React.useMemo(() => {
        const diagnostics = props.diagnostics;
        if (!diagnostics || props.javaScriptEnabled === false) return undefined;

        return buildInjectedBrowserDiagnosticsScript({
            browserSessionId: diagnostics.browserSessionId,
            viewId: diagnostics.viewId,
            navigationGeneration: diagnostics.navigationGeneration,
            collectorId: diagnostics.collectorId,
            nonce: diagnostics.nonce,
            version: diagnostics.collectorVersion,
            ownerConsoleValueCapture: diagnostics.consoleValueCapture === true,
            ownerDiagnosticsValueCapture: diagnostics.valueCapture === true,
        });
    }, [props.diagnostics, props.javaScriptEnabled]);

    // Teardown runs in the layout phase so the bridge owner can send its one
    // terminal message through this exact WebView before React clears the
    // native ref and the delivery primitive is returned.
    const automationRef = React.useRef(props.automation);
    automationRef.current = props.automation;
    const supportedActions = props.automation?.supportedActions;
    const automationActionsKey = supportedActions && supportedActions.length > 0 ? supportedActions.join('\u0000') : '';
    React.useLayoutEffect(() => {
        const automation = automationRef.current;
        if (!automation || props.javaScriptEnabled === false) return;
        if (automation.supportedActions.length === 0) return;

        const ownerId = [
            'browser_automation_owner',
            automation.browserSessionId,
            automation.viewId,
            automation.navigationGeneration,
            'nativeWebView',
        ].join(':');
        const owner = createNativeWebViewAutomationOwner({
            ownerId,
            browserSessionId: automation.browserSessionId,
            viewId: automation.viewId,
            navigationGeneration: automation.navigationGeneration,
            adapterKind: automation.adapterKind,
            collectorId: automation.collectorId,
            nonce: automation.nonce,
            capabilityVersion: automation.capabilityVersion,
            supportedActions: automation.supportedActions,
            injectJavaScript(script) {
                webViewRef.current?.injectJavaScript?.(script);
            },
            subscribeToMessages(listener) {
                const listeners = (automationMessageListenersRef.current ??= new Set());
                listeners.add(listener);
                return () => {
                    listeners.delete(listener);
                };
            },
            nowMs: automation.nowMs ?? Date.now,
        });
        const registration = automation.controlService.registerOwner(owner);
        if (!registration.ok) {
            automation.onRegistrationRejected?.(registration.reasonCode);
            return;
        }

        return () => {
            automation.controlService.unregisterOwner({
                ownerId,
                reasonCode: 'owner_disconnected',
            });
        };
    }, [bridgeDocument, props.javaScriptEnabled,
        props.automation?.browserSessionId, props.automation?.viewId, props.automation?.navigationGeneration,
        props.automation?.collectorId, props.automation?.nonce, props.automation?.capabilityVersion,
        props.automation?.adapterKind, props.automation?.sourceOrigin, props.automation?.controlService,
        props.automation?.nowMs, automationActionsKey]);

    // EU-8: the host->frame push direction on native. The WebView has no
    // `contentWindow`, so the delivery primitive is the SAME injected
    // `MessageEvent` dispatch the response path already uses — one script
    // builder, so a push and a reply cannot arrive in two different shapes.
    // Scripts disabled means nothing can receive the message, so nothing is
    // attached.
    // Keep the lent delivery primitive available through terminal bridge
    // disposal. Passive cleanup runs after React clears the native ref, which
    // would drop the canonical disconnect addressed to this incumbent view.
    useUiSurfaceLifetimeEffect(() => {
        const attach = props.nativeMessageBridge?.attachHostMessages;
        if (!attach || props.javaScriptEnabled === false) return;
        return attach((message: unknown) => {
            webViewRef.current?.injectJavaScript?.(buildNativeBridgeResponseScript(message));
        });
    }, [props.javaScriptEnabled, props.nativeMessageBridge]);

    const handleWebViewMessage = React.useCallback((event: NativeWebViewCallbackEvent) => {
        const diagnostics = props.diagnostics;
        const data = event.nativeEvent?.data;
        if (typeof data === 'string') {
            const listeners = automationMessageListenersRef.current;
            if (listeners) {
                for (const listener of listeners) {
                    listener(data);
                }
            }
        } else if (props.automation) {
            props.automation.onRejectedMessage?.('schema_invalid');
        }
        if (props.nativeMessageBridge) {
            const view = webViewRef.current;
            const activationToken = webViewFocusedRef.current
                ? transientActivationTokenRef.current
                : null;
            let receiptConsumed = false;
            const receipt: BrowserFrameMessageReceipt = Object.freeze({
                consumeTransientActivation(): boolean {
                    if (
                        receiptConsumed
                        || activationToken === null
                        || transientActivationTokenRef.current !== activationToken
                    ) return false;
                    receiptConsumed = true;
                    transientActivationTokenRef.current = null;
                    return true;
                },
            });
            Promise.resolve(props.nativeMessageBridge.onMessage(event, receipt)).then((response) => {
                if (!bridgeDocument.active || !view || webViewRef.current !== view) return;
                if (response === undefined || response === null) return;
                view.injectJavaScript?.(buildNativeBridgeResponseScript(response));
            }).catch(() => undefined);
        }
        if (!diagnostics || props.javaScriptEnabled === false || typeof data !== 'string') return;

        const parsed = parseInjectedBrowserDiagnosticsMessage(data, {
            browserSessionId: diagnostics.browserSessionId,
            viewId: diagnostics.viewId,
            navigationGeneration: diagnostics.navigationGeneration,
            collectorId: diagnostics.collectorId,
            nonce: diagnostics.nonce,
        }, {
            consoleValueCapture: diagnostics.consoleValueCapture === true,
            valueCapture: diagnostics.valueCapture === true,
        });
        if (parsed.ok) {
            if (parsed.events) {
                diagnostics.onEvents(parsed.events);
                return;
            }
            if (parsed.evalResult) {
                diagnostics.onEvalResult?.(parsed.evalResult);
                return;
            }
            if (parsed.propertiesResult) {
                diagnostics.onPropertiesResult?.(parsed.propertiesResult);
                return;
            }
            if (parsed.releaseResult) {
                diagnostics.onReleaseObjectGroupResult?.(parsed.releaseResult);
                return;
            }
            if (parsed.elementPickerResult) {
                diagnostics.onElementPickerResult?.(parsed.elementPickerResult);
                return;
            }
            return;
        }
        diagnostics.onRejectedMessage?.(parsed.reasonCode);
    }, [bridgeDocument, props.automation, props.diagnostics, props.javaScriptEnabled, props.nativeMessageBridge]);

    const evalRequest = props.diagnostics?.evalRequest;
    React.useEffect(() => {
        const diagnostics = diagnosticsRef.current;
        if (!diagnostics || !evalRequest || props.javaScriptEnabled === false) return;

        webViewRef.current?.injectJavaScript?.(buildInjectedBrowserDiagnosticsEvalCommandScript({
            browserSessionId: diagnostics.browserSessionId,
            collectorId: diagnostics.collectorId,
            nonce: diagnostics.nonce,
            version: diagnostics.collectorVersion,
            request: evalRequest,
        }));
    }, [
        evalRequest,
        props.diagnostics?.browserSessionId,
        props.diagnostics?.collectorId,
        props.diagnostics?.nonce,
        props.diagnostics?.collectorVersion,
        props.javaScriptEnabled,
    ]);

    React.useEffect(() => {
        const diagnostics = props.diagnostics;
        const getPropertiesRequest = diagnostics?.getPropertiesRequest;
        const releaseObjectGroupRequest = diagnostics?.releaseObjectGroupRequest;
        const elementPickerRequest = diagnostics?.elementPickerRequest;
        if (!diagnostics || props.javaScriptEnabled === false) return;

        if (getPropertiesRequest) {
            webViewRef.current?.injectJavaScript?.(buildInjectedBrowserDiagnosticsGetPropertiesCommandScript({
                browserSessionId: diagnostics.browserSessionId,
                collectorId: diagnostics.collectorId,
                nonce: diagnostics.nonce,
                version: diagnostics.collectorVersion,
                request: getPropertiesRequest,
            }));
        }

        if (releaseObjectGroupRequest) {
            webViewRef.current?.injectJavaScript?.(buildInjectedBrowserDiagnosticsReleaseObjectGroupCommandScript({
                browserSessionId: diagnostics.browserSessionId,
                collectorId: diagnostics.collectorId,
                nonce: diagnostics.nonce,
                version: diagnostics.collectorVersion,
                request: releaseObjectGroupRequest,
            }));
        }

        if (elementPickerRequest) {
            webViewRef.current?.injectJavaScript?.(buildInjectedBrowserDiagnosticsElementPickerCommandScript({
                browserSessionId: diagnostics.browserSessionId,
                collectorId: diagnostics.collectorId,
                nonce: diagnostics.nonce,
                version: diagnostics.collectorVersion,
                request: elementPickerRequest,
            }));
        }
    }, [props.diagnostics, props.javaScriptEnabled]);

    React.useEffect(() => {
        const command = props.navigationCommand;
        if (!command) return;
        switch (command.kind) {
            case 'goBack':
                webViewRef.current?.goBack?.();
                break;
            case 'goForward':
                webViewRef.current?.goForward?.();
                break;
            case 'reload':
                webViewRef.current?.reload?.();
                break;
            case 'stop':
                webViewRef.current?.stopLoading?.();
                break;
        }
    }, [props.navigationCommand?.commandId, props.navigationCommand?.kind]);

    const handleOpenWindow = React.useCallback((event: { nativeEvent: { targetUrl: string } }) => {
        onBlockedNavigationRef.current?.(event.nativeEvent.targetUrl);
    }, []);
    const handleFocus = React.useCallback(() => {
        webViewFocusedRef.current = true;
    }, []);
    const handleBlur = React.useCallback(() => {
        webViewFocusedRef.current = false;
        transientActivationTokenRef.current = null;
    }, []);
    const handleTouchStart = React.useCallback(() => {
        // Native owns this callback; authored DOM cannot mint a token.
        webViewFocusedRef.current = true;
        transientActivationTokenRef.current = {};
    }, []);
    const webViewOriginWhitelist = React.useMemo(
        () => (inlineDocument ? INLINE_ORIGIN_WHITELIST : [...props.originWhitelist]),
        [inlineDocument, props.originWhitelist],
    );
    const webViewSource = React.useMemo(
        () => (props.html !== undefined ? { html: props.html, baseUrl: 'about:blank' } : { uri: props.url }),
        [props.html, props.url],
    );
    const inlineDocumentProps = React.useMemo(() => (inlineDocument ? {
        // Android's incognito setter clears the global cookie jar.
        // about:blank plus disabled DOM storage/cache has no origin to persist.
        incognito: Platform.OS === 'ios',
        cacheEnabled: false,
        domStorageEnabled: false,
        sharedCookiesEnabled: false,
        thirdPartyCookiesEnabled: false,
        allowFileAccess: false,
        allowFileAccessFromFileURLs: false,
        allowUniversalAccessFromFileURLs: false,
        javaScriptCanOpenWindowsAutomatically: false,
        onOpenWindow: handleOpenWindow,
    } : undefined), [handleOpenWindow, inlineDocument]);

    return (
        <MemoizedWebView
            {...inlineDocumentProps}
            accessibilityLabel={props.title}
            injectedJavaScript={injectedJavaScript}
            javaScriptEnabled={props.javaScriptEnabled ?? true}
            mixedContentMode={props.mixedContentMode ?? 'never'}
            onContentProcessDidTerminate={handleProcessCrash}
            onError={handleLoadError}
            onHttpError={handleLoadError}
            onLoad={props.onLoad}
            onLoadEnd={handleLoadEnd}
            onLoadProgress={onFirstPicture ? handleLoadProgress : undefined}
            onLoadStart={handleLoadStart}
            onMessage={injectedJavaScript || props.nativeMessageBridge ? handleWebViewMessage : undefined}
            onFocus={handleFocus}
            onBlur={handleBlur}
            onTouchStart={handleTouchStart}
            onNavigationStateChange={onNavigationStateChangeProp ? handleNavigationStateChange : undefined}
            onRenderProcessGone={handleProcessCrash}
            onShouldStartLoadWithRequest={shouldStartLoad}
            // A whitelist miss launches Linking.openURL before RNWebView asks
            // our guard. Inline documents send every URL to the rejecting guard.
            originWhitelist={webViewOriginWhitelist}
            ref={setWebViewRef}
            source={webViewSource}
            testID={props.testID}
        />
    );
});
