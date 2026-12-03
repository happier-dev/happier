import { resolveMcpAppFrameCsp, type McpAppFramePresentation } from './mcpAppFramePresentation';

export const NATIVE_MCP_APP_DOCUMENT_RETIRED = 'ui/notifications/sandbox-document-retired';

/**
 * The registered native main frame is host-owned. A child WindowProxy gives
 * the ordinary Apps SDK parent semantics and keeps raw HTML away from the
 * registered main frame and its main-frame-only native message interface.
 */
export function buildNativeMcpAppSandbox({ html, csp }: McpAppFramePresentation): string {
    const { policy } = resolveMcpAppFrameCsp(csp);
    const guest = JSON.stringify(`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">${html}`)
        .replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
    return `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' data: https:; style-src 'unsafe-inline' data: https:; img-src data: https:; font-src data: https:; media-src data: https:; connect-src https:; frame-src 'none'; object-src 'none'; form-action 'none'; worker-src 'none'; base-uri 'none'">
<style>html,body,iframe{border:0;display:block;height:100%;margin:0;width:100%}body{overflow:hidden}</style>
<body><script>
(() => {
    const native = window.ReactNativeWebView;
    if (!native || typeof native.postMessage !== 'function') return;
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.title = 'MCP App';
    frame.referrerPolicy = 'no-referrer';
    frame.srcdoc = ${guest};
    let active = true;
    let loaded = false;
    frame.onload = () => {
        if (loaded) {
            active = false;
            frame.remove();
            native.postMessage(JSON.stringify({ jsonrpc: '2.0', method: '${NATIVE_MCP_APP_DOCUMENT_RETIRED}' }));
        }
        loaded = true;
    };
    addEventListener('message', ({ source, origin, data }) => {
        if (!active) return;
        if (source === frame.contentWindow && origin === 'null') {
            if (!data || typeof data !== 'object' || data.jsonrpc !== '2.0'
                || (typeof data.method === 'string' && data.method.startsWith('ui/notifications/sandbox-'))) return;
            native.postMessage(JSON.stringify(data));
        } else if (source === null && typeof data === 'string') {
            try { frame.contentWindow?.postMessage(JSON.parse(data), '*'); } catch { }
        }
    });
    document.body.append(frame);
})();
</script></body>`;
}
