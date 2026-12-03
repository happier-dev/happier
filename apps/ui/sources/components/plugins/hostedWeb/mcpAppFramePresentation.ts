import type { McpAppDocumentChannel } from '../../ui/surfaces/hostedHtml/mcpAppChannel';
import { UiSurfaceNetworkOriginV1Schema } from '@happier-dev/protocol/plugins/contributions/ui/hostedHtmlCapabilitiesV1';

export type McpAppSandboxCsp = Readonly<{
    connectDomains?: readonly string[];
    resourceDomains?: readonly string[];
}>;

export type McpAppFramePresentation = Readonly<{
    html: string;
    csp: McpAppSandboxCsp;
    channel: McpAppDocumentChannel;
}>;

function declaredOrigins(domains: readonly string[] | undefined): string[] {
    const origins = new Set<string>();
    for (const domain of domains ?? []) {
        const origin = UiSurfaceNetworkOriginV1Schema.safeParse(domain);
        if (origin.success) origins.add(origin.data);
    }
    return [...origins];
}

/** Separate connect and resource grants. Empty declarations inherit the network-none policy. */
export function resolveMcpAppFrameCsp(csp: McpAppSandboxCsp) {
    const connectDomains = declaredOrigins(csp.connectDomains);
    const resourceDomains = declaredOrigins(csp.resourceDomains);
    const resources = resourceDomains.length > 0 ? ' ' + resourceDomains.join(' ') : '';
    const policy = [
        "default-src 'none'",
        "script-src 'unsafe-inline' data:" + resources,
        "style-src 'unsafe-inline' data:" + resources,
        'img-src data:' + resources,
        'media-src data:' + resources,
        'font-src data:' + resources,
        'connect-src ' + (connectDomains.length > 0 ? connectDomains.join(' ') : "'none'"),
        "frame-src 'none'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "worker-src 'none'",
    ].join('; ');
    return { csp: { connectDomains, resourceDomains }, policy };
}
