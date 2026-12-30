import * as React from 'react';
import { View } from 'react-native';
import { WebView } from 'react-native-webview';
import { useWebViewBridgeMessenger } from '@/components/ui/webview/bridge/useWebViewBridgeMessenger';
import { encodeBase64 } from '@/encryption/base64';
import { createLiveStreamPlayerDiagnostic } from '@/sync/domains/machines/peer/mediation/stream/diagnostics';
import type { LiveStreamPlayerRenderEvent } from '@/sync/domains/machines/peer/mediation/stream/player';
import type { AvccWebCodecsRendererProps } from './AvccWebCodecsRenderer.shared';
import { STREAM_WEBVIEW_SOURCE } from './webview/html';
import { addedAvccChunks } from './avccBatches';

export type { AvccWebCodecsRendererProps };

const STREAM_ORIGIN_WHITELIST = ['*'];
const STREAM_WEBVIEW_STYLE = Object.freeze({ flex: 1, backgroundColor: 'transparent' });
const MemoizedWebView = React.memo(WebView);

function Decoder(props: AvccWebCodecsRendererProps & { onProcessLost: () => void }): React.ReactElement {
    const pending = React.useRef<Array<{ chunks: readonly Uint8Array[]; onConsumed?: () => void }>>([]);
    const previous = React.useRef<readonly Uint8Array[]>([]);
    const propsRef = React.useRef(props);
    propsRef.current = props;
    const messenger = useWebViewBridgeMessenger({
        onReady: () => sendPending(),
        onEnvelope: (event) => {
            const latest = propsRef.current;
            if (event.type === 'decoded') latest.onDecoded?.();
            if (event.type === 'consumed' && pending.current[0]?.onConsumed) {
                const completed = pending.current.shift();
                sendPending();
                completed?.onConsumed?.();
            }
            if (event.type === 'diagnostic' || event.type === 'failure') {
                const payload = event.payload as { reasonCode?: unknown } | null;
                if (typeof payload?.reasonCode === 'string') {
                    const diagnostic = createLiveStreamPlayerDiagnostic({ reasonCode: payload.reasonCode });
                    if (event.type === 'diagnostic') latest.onDiagnostic?.(diagnostic);
                    else latest.onFailure?.(diagnostic);
                }
            }
            if (event.type === 'reconfigured') latest.onReconfigured?.(event.payload as LiveStreamPlayerRenderEvent);
        },
    });
    function sendPending() {
        const frameAccessibilityLabel = propsRef.current.frameAccessibilityLabel;
        while (pending.current.length > 0) {
            const batch = pending.current[0]!;
            messenger.postEnvelope({
                v: 1,
                type: 'frames',
                payload: {
                    chunks: batch.chunks.map((chunk) => encodeBase64(chunk)),
                    ...(batch.onConsumed ? { reportConsumption: true } : {}),
                    ...(frameAccessibilityLabel ? { frameAccessibilityLabel } : {}),
                },
            });
            if (batch.onConsumed) return;
            pending.current.shift();
        }
    }
    React.useEffect(() => {
        const added = addedAvccChunks(previous.current, props.chunks);
        previous.current = props.chunks;
        if (!added.length) return;
        const { chunks, onConsumed } = props;
        const wasEmpty = pending.current.length === 0;
        pending.current.push({ chunks: added, ...(onConsumed ? { onConsumed: () => onConsumed(chunks) } : {}) });
        if (wasEmpty && messenger.isReady()) sendPending();
    }, [props.chunks, props.onConsumed, messenger]);
    const attach = React.useCallback((node: WebView | null) => {
        // Ref detachment precedes passive cleanup; close while the bridge still exists.
        if (!node) messenger.postEnvelope({ v: 1, type: 'stop', payload: {} });
        messenger.webViewRef.current = node;
    }, [messenger]);
    const handleWebViewError = React.useCallback(() => {
        const diagnostic = createLiveStreamPlayerDiagnostic({ reasonCode: 'webcodecs_webview_load_failed' });
        propsRef.current.onDiagnostic?.(diagnostic);
        propsRef.current.onFailure?.(diagnostic);
    }, []);
    return <View style={props.style} testID={`${props.testID}-webcodecs-surface`} pointerEvents="none">
        <MemoizedWebView ref={attach} source={STREAM_WEBVIEW_SOURCE} originWhitelist={STREAM_ORIGIN_WHITELIST}
            style={STREAM_WEBVIEW_STYLE} scrollEnabled={false}
            onMessage={messenger.onMessage}
            onContentProcessDidTerminate={props.onProcessLost}
            onRenderProcessGone={props.onProcessLost}
            onError={handleWebViewError}
            testID={`${props.testID}-webview`} />
    </View>;
}

/** Pixels use the web decoder; the native input overlay retains lease-scoped gestures. */
export const AvccWebCodecsRenderer = React.memo(function AvccWebCodecsRenderer(props: AvccWebCodecsRendererProps): React.ReactElement {
    const [revision, restart] = React.useReducer((value: number) => value + 1, 0);
    const onDiagnosticRef = React.useRef(props.onDiagnostic);
    const onRecoveryRequiredRef = React.useRef(props.onRecoveryRequired);
    onDiagnosticRef.current = props.onDiagnostic;
    onRecoveryRequiredRef.current = props.onRecoveryRequired;
    const onProcessLost = React.useCallback(() => {
        onDiagnosticRef.current?.(createLiveStreamPlayerDiagnostic({ reasonCode: 'webcodecs_process_terminated' }));
        restart();
        onRecoveryRequiredRef.current?.();
    }, []);
    return <Decoder key={revision} {...props} onProcessLost={onProcessLost} />;
});
