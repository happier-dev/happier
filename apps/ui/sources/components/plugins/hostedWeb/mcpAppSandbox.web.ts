import type { McpAppDocumentChannel } from '../../ui/surfaces/hostedHtml/mcpAppChannel';
import { resolveMcpAppFrameCsp, type McpAppSandboxCsp } from './mcpAppFramePresentation';

const SANDBOX_PREFIX = 'ui/notifications/sandbox-';
const PROXY_READY = SANDBOX_PREFIX + 'proxy-ready';
const RESOURCE_READY = SANDBOX_PREFIX + 'resource-ready';
const DOCUMENT_RETIRED = SANDBOX_PREFIX + 'document-retired';

export function connectMcpAppSandbox(input: Readonly<{
    proxy: Pick<Window, 'postMessage'>;
    html: string;
    csp: McpAppSandboxCsp;
    channel: McpAppDocumentChannel;
    onRetired?: () => void;
}>) {
    let active = true;
    let detach: (() => void) | null = null;
    const send = (message: unknown) => {
        // An opaque page has no origin to address; only this exact window receives it.
        if (active) input.proxy.postMessage(message, '*');
    };
    const dispose = () => {
        active = false;
        detach?.();
        detach = null;
    };
    const receive = (event: Readonly<{ source: unknown; origin: string; data: unknown }>) => {
        if (!active || event.source !== input.proxy || event.origin !== 'null') return;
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
