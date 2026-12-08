import * as React from 'react';

import type { McpAppFramePresentation } from './mcpAppFramePresentation';
import { connectMcpAppSandbox, resolveMcpAppSandboxUrl } from './mcpAppSandbox.web';

const style: React.CSSProperties = {
    border: 0,
    display: 'block',
    height: '100%',
    width: '100%',
    colorScheme: 'light dark',
};

/** The outer trusted proxy owns the opaque child; only its exact WindowProxy reaches the host channel. */
export function McpAppSandboxFrame(props: Readonly<{
    title: string;
    testID: string;
    presentation: McpAppFramePresentation;
    onUnavailable?: () => void;
    onError?: () => void;
    onRetired?: () => void;
}>): React.ReactElement | null {
    const { presentation, onUnavailable, onRetired } = props;
    const iframe = React.useRef<HTMLIFrameElement | null>(null);
    const bound = React.useRef<ReturnType<typeof connectMcpAppSandbox> | null>(null);
    const loaded = React.useRef(false);
    const source = typeof window === 'undefined' ? null
        : resolveMcpAppSandboxUrl(process.env.EXPO_PUBLIC_MCP_APPS_SANDBOX_URL, window.location.origin);
    React.useLayoutEffect(() => {
        if (source === null) {
            onUnavailable?.();
            return;
        }
        const proxyOrigin = new URL(source).origin;
        const receive = (event: MessageEvent) => {
            const proxy = iframe.current?.contentWindow;
            if (!proxy || event.source !== proxy || event.origin !== proxyOrigin) return;
            bound.current ??= connectMcpAppSandbox({
                proxy, proxyOrigin, html: presentation.html, csp: presentation.csp,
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
    }, [onRetired, onUnavailable, presentation, source]);
    if (source === null) return null;
    return (
        <iframe ref={iframe} src={source} title={props.title} data-testid={props.testID}
            sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" style={style}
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
