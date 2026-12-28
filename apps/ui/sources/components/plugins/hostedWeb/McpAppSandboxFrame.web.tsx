import * as React from 'react';

import { resolveWebSandboxPageUrl } from '@/utils/web/resolveWebDeploymentBaseUrl';

import type { McpAppFramePresentation } from './mcpAppFramePresentation';
import { connectMcpAppSandbox } from './mcpAppSandbox.web';

const style: React.CSSProperties = {
    border: 0,
    display: 'block',
    height: '100%',
    width: '100%',
    colorScheme: 'light dark',
};

/** The App's own opaque sandbox page owns the guest; only its exact WindowProxy reaches the host channel. */
export function McpAppSandboxFrame(props: Readonly<{
    title: string;
    testID: string;
    presentation: McpAppFramePresentation;
    onError?: () => void;
    onRetired?: () => void;
}>): React.ReactElement {
    const { presentation, onRetired } = props;
    const iframe = React.useRef<HTMLIFrameElement | null>(null);
    const bound = React.useRef<ReturnType<typeof connectMcpAppSandbox> | null>(null);
    const loaded = React.useRef(false);
    const connectedFrame = React.useRef<HTMLIFrameElement | null>(null);
    const [documentRevision, setDocumentRevision] = React.useState(0);
    React.useLayoutEffect(() => {
        // Hiding the screen ends the connection, and a sandbox page takes its document only once:
        // back on the same frame, or with another document for it, start a fresh one.
        if (iframe.current && connectedFrame.current === iframe.current) {
            setDocumentRevision(current => current + 1);
            return;
        }
        connectedFrame.current = iframe.current;
        loaded.current = false;
        const receive = (event: MessageEvent) => {
            const proxy = iframe.current?.contentWindow;
            if (!proxy || event.source !== proxy) return;
            bound.current ??= connectMcpAppSandbox({
                proxy, html: presentation.html, csp: presentation.csp,
                channel: presentation.channel, onRetired,
            });
            bound.current.receive(event);
        };
        // Message delivery is queued after this layout effect, including from a cached proxy.
        window.addEventListener('message', receive);
        return () => {
            window.removeEventListener('message', receive);
            bound.current?.dispose();
            bound.current = null;
        };
    }, [documentRevision, onRetired, presentation]);
    return (
        <iframe key={documentRevision} ref={iframe} src={resolveWebSandboxPageUrl(window.location.origin)} title={props.title} data-testid={props.testID}
            sandbox="allow-scripts" referrerPolicy="no-referrer" style={style}
            onError={props.onError}
            onLoad={() => {
                if (loaded.current) {
                    bound.current?.dispose();
                    onRetired?.();
                }
                loaded.current = true;
            }}
        />
    );
}
