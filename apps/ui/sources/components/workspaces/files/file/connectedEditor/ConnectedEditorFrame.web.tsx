import * as React from 'react';

import { resolveWebDeploymentBaseUrl } from '@/utils/web/resolveWebDeploymentBaseUrl';

import type { ConnectedEditorFrameProps } from './connectedEditorFrameTypes';
import { readConnectedEditorMessage } from './connectedEditorMessages';

// Laid over its box: on a phone that box gets its height from flex alone, where `height: 100%` falls back to 150 px.
const style: React.CSSProperties = { border: 0, display: 'block', height: '100%', inset: 0, position: 'absolute', width: '100%' };

/**
 * The App's own start page takes the launch once and posts it from inside the frame, which so becomes the
 * editor. Only the mounted frame is heard, from the App's start page or the admitted editor origin.
 */
export function ConnectedEditorFrame(props: ConnectedEditorFrameProps): React.ReactElement {
    const { launch } = props;
    const frame = React.useRef<HTMLIFrameElement | null>(null);
    const handedOver = React.useRef(false);
    const latest = React.useRef(props);
    latest.current = props;
    const editorOrigin = new URL(launch.editorUrl).origin;
    React.useLayoutEffect(() => {
        const receive = (event: MessageEvent) => {
            const view = frame.current?.contentWindow;
            if (!view || event.source !== view) return;
            if (!handedOver.current) {
                if (event.origin !== window.origin || event.data?.type !== START_READY) return;
                handedOver.current = true;
                view.postMessage({ type: START_LAUNCH, launch }, window.origin);
                return;
            }
            if (event.origin === window.origin && event.data?.type === START_RETURNED) {
                latest.current.onClose();
                return;
            }
            if (event.origin !== editorOrigin) return;
            const message = readConnectedEditorMessage(event.data);
            if (message === 'frameReady') {
                view.postMessage(JSON.stringify({ MessageId: 'Host_PostmessageReady', SendTime: Date.now(), Values: {} }), editorOrigin);
            } else if (message === 'close') latest.current.onClose();
            else if (message) latest.current.onEvent({ kind: message, origin: event.origin });
        };
        window.addEventListener('message', receive);
        return () => window.removeEventListener('message', receive);
    }, [editorOrigin, launch]);
    return (
        <iframe ref={frame} src={`${resolveWebDeploymentBaseUrl()}${START_PATH}`} title={props.title} data-testid={props.testID}
            // The editor is another origin and needs its own storage and sockets; it can't navigate or act as the App.
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
            allow={`clipboard-read ${editorOrigin}; clipboard-write ${editorOrigin}; fullscreen ${editorOrigin}`}
            referrerPolicy="no-referrer" style={style}
            onLoad={() => {
                if (!handedOver.current) return;
                // The person pressed Open to type here: the keyboard goes along.
                frame.current?.focus();
                // Only the App's own start page can be read from here; it loads first and shows nothing.
                if (!frame.current?.contentDocument) props.onShown();
            }}
        />
    );
}

const START_PATH = '/document-editor-start.html';
const START_READY = 'happier.document-editor.ready';
const START_RETURNED = 'happier.document-editor.returned';
const START_LAUNCH = 'happier.document-editor.launch';
