import type { McpAppDocumentChannel } from '../../ui/surfaces/hostedHtml/mcpAppChannel';
import { resolveMcpAppFrameCsp, type McpAppSandboxCsp } from './mcpAppFramePresentation';

const SANDBOX_PREFIX = 'ui/notifications/sandbox-';
const PROXY_READY = SANDBOX_PREFIX + 'proxy-ready';
const RESOURCE_READY = SANDBOX_PREFIX + 'resource-ready';
const DOCUMENT_RETIRED = SANDBOX_PREFIX + 'document-retired';

export function resolveMcpAppSandboxUrl(configuredUrl: string | undefined, hostOrigin: string): string | null {
    if (!configuredUrl || hostOrigin === 'null') return null;
    try {
        const url = new URL(configuredUrl);
        if (url.protocol !== 'https:' || url.username || url.password || url.origin === hostOrigin) return null;
        url.hash = new URLSearchParams({ hostOrigin }).toString();
        return url.href;
    } catch {
        return null;
    }
}

export function connectMcpAppSandbox(input: Readonly<{
    proxy: Pick<Window, 'postMessage'>;
    proxyOrigin: string;
    html: string;
    csp: McpAppSandboxCsp;
    channel: McpAppDocumentChannel;
    onRetired?: () => void;
}>) {
    let active = true;
    let detach: (() => void) | null = null;
    const send = (message: unknown) => {
        if (active) input.proxy.postMessage(message, input.proxyOrigin);
    };
    const dispose = () => {
        active = false;
        detach?.();
        detach = null;
    };
    const receive = (event: Readonly<{ source: unknown; origin: string; data: unknown }>) => {
        if (!active || event.source !== input.proxy || event.origin !== input.proxyOrigin) return;
        const data = event.data;
        if (!data || typeof data !== 'object' || Reflect.get(data, 'jsonrpc') !== '2.0') return;
        const method = Reflect.get(data, 'method');
        if (detach === null) {
            if (method !== PROXY_READY) return;
            detach = input.channel.attach(send);
            const { csp, policy } = resolveMcpAppFrameCsp(input.csp);
            send({
                jsonrpc: '2.0', method: RESOURCE_READY,
                params: { html: input.html, csp, _meta: { contentSecurityPolicy: policy } },
            });
        } else if (method === DOCUMENT_RETIRED) {
            dispose();
            input.onRetired?.();
        } else if (typeof method !== 'string' || !method.startsWith(SANDBOX_PREFIX)) {
            input.channel.receive(data);
        }
    };
    return { receive, dispose };
}
