import { isAbsolute } from 'node:path';

import { relayAccessProviderDescriptorsById } from '../../catalog.js';
import { createRelayAccessDiagnostic } from '../../diagnostics.js';
import type { RelayAccessProvider } from '../../types.js';

const descriptor = relayAccessProviderDescriptorsById.cloudflareQuick;

function connectorEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    // cloudflared recognizes environment settings for named mode, credentials,
    // origin selection and proxies. Pass OS and certificate settings only.
    const allowed = /^(?:path|systemroot|windir|temp|tmp|tmpdir|ssl_cert_file|ssl_cert_dir)$/iu;
    return Object.fromEntries(Object.entries(env).filter(([name]) => allowed.test(name)));
}

export const cloudflareQuickRelayAccessProvider: RelayAccessProvider = {
    descriptor,
    status: () => ({ state: 'disabled', details: { reason: 'temporary_route_handle_required' } }),
    async prepareTemporary({ origin, ctx }) {
        try {
            const executable = await ctx.resolveCloudflared?.();
            if (!executable) return { kind: 'unavailable', reason: 'cloudflared_setup_required' };
            if (!executable.ok) return { kind: 'unavailable', reason: executable.errorCode };
            if (!isAbsolute(executable.executablePath)) return { kind: 'unavailable', reason: 'cloudflared_install_conflict' };
            if (!origin) return { kind: 'available', connector: null };
            let url: string | undefined;
            let registered = false;
            return { kind: 'available', connector: {
                command: executable.executablePath,
                args: ['tunnel', '--no-autoupdate', '--url', origin.toString(), '--config=', '--metrics', '127.0.0.1:0'],
                env: connectorEnvironment(ctx.env),
                stderr: line => {
                    // cloudflared 2026.11.2 publishes the assigned URL before
                    // the connector registers its first edge connection.
                    url ??= /\bINF\s+\|\s+(https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.trycloudflare\.com)\s+\|$/u.exec(line)?.[1];
                    registered ||= /\bINF Registered tunnel connection\b/u.test(line);
                    return url && registered ? { kind: 'ready', url } : undefined;
                },
            } };
        } catch (error) {
            const diagnostic = createRelayAccessDiagnostic({ providerId: descriptor.id, phase: 'cloudflared.resolve', error });
            return { kind: 'unavailable', reason: diagnostic.code, diagnostic };
        }
    },
};
