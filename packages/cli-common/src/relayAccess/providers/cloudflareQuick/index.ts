import { writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

import { relayAccessProviderDescriptorsById } from '../../catalog.js';
import { createRelayAccessDiagnostic } from '../../diagnostics.js';
import type { RelayAccessProvider } from '../../types.js';

const descriptor = relayAccessProviderDescriptorsById.cloudflareQuick;

function connectorEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    // cloudflared recognizes environment settings for named mode, credentials,
    // origin selection and proxies. Pass OS and certificate settings only,
    // and the mark by which Happier finds its own process again.
    const allowed = /^(?:happier_process_owner|path|systemroot|windir|temp|tmp|tmpdir|ssl_cert_file|ssl_cert_dir)$/iu;
    return Object.fromEntries(Object.entries(env).filter(([name]) => allowed.test(name)));
}

/**
 * cloudflared starts a quick tunnel only when `--url` is set, and `--url` outranks `--unix-socket`.
 * A config file's ingress rules replace the `--url` origin, so a Unix socket origin is given as a
 * one-rule config beside the socket, in the caller's private directory. `--config=` keeps any
 * other cloudflared config on the computer out of the tunnel.
 */
async function originArgs(origin: URL): Promise<string[]> {
    if (origin.protocol !== 'unix:') return ['--url', origin.toString(), '--config='];
    const socketPath = decodeURIComponent(origin.pathname);
    const configPath = join(dirname(socketPath), 'cloudflared.json');
    // JSON is YAML; the private directory is removed with the socket.
    await writeFile(configPath, JSON.stringify({ ingress: [{ service: `unix:${socketPath}` }] }), { mode: 0o600 });
    // Required to start a quick tunnel; the config's ingress replaces it. A name that never
    // resolves, so if the config were ignored visitors would reach nothing, not a local port.
    return ['--url', 'http://quick-tunnel-origin.invalid', '--config', configPath];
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
                args: ['tunnel', '--no-autoupdate', ...await originArgs(origin), '--metrics', '127.0.0.1:0'],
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
