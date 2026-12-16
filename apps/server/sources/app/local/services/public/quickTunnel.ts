import {
    openTemporaryRelayAccess,
    resolveCloudflaredExecutable,
    type CloudflaredExecutableAvailability,
} from '@happier-dev/cli-common/relayAccess';
import { relayAccessProviderDescriptorsById } from '@happier-dev/cli-common/relayAccess/descriptors';

import { log } from '@/utils/logging/log';

import { openLocalServicePublicRelayIngress } from './relayIngress';

/** Why a Home without a public address could not give one share its quick tunnel. */
export type LocalServicePublicRelayOriginFailureReason =
    | 'cloudflared_setup_required'
    | 'cloudflared_unsupported_platform'
    | 'cloudflared_install_conflict'
    | 'quick_tunnel_start_failed';

/** One share's public origin through the Home's quick tunnel. Closing it ends the tunnel. */
export type LocalServicePublicRelayOrigin = Readonly<{
    origin: string;
    /** Admits the tunnel's traffic for the share once the share exists. */
    bind(exposureId: string): void;
    close(): void;
    /** Settles when the tunnel has ended, for whatever reason. */
    ended: Promise<void>;
}>;

export type OpenLocalServicePublicRelayOrigin = (signal: AbortSignal | undefined) => Promise<
    | Readonly<{ ok: true; relay: LocalServicePublicRelayOrigin }>
    | Readonly<{ ok: false; reasonCode: LocalServicePublicRelayOriginFailureReason }>
>;

type RelayTarget = Parameters<typeof openLocalServicePublicRelayIngress>[0];

function closeQuietly(ingress: Readonly<{ close(): Promise<void> }>): Promise<void> {
    return ingress.close().catch((error: unknown) => {
        log({ module: 'local-service-public-preview', level: 'warn', error: String(error) }, 'Share relay listener cleanup failed');
    });
}

export function createLocalServicePublicQuickTunnelOpener(input: Readonly<{
    target: RelayTarget;
    env: NodeJS.ProcessEnv;
    /** The managed cloudflared this Home's computer has installed. */
    resolveCloudflared?: () => Promise<CloudflaredExecutableAvailability>;
}>): Readonly<{ open: OpenLocalServicePublicRelayOrigin; closeAll(): Promise<void> }> {
    const resolveCloudflared = input.resolveCloudflared ?? (() => resolveCloudflaredExecutable({ env: input.env }));
    const running = new Set<Readonly<{ close(): void; ended: Promise<void> }>>();
    const openOne: OpenLocalServicePublicRelayOrigin = async (signal) => {
        const ingress = await openLocalServicePublicRelayIngress(input.target).catch((error: unknown) => {
            log({ module: 'local-service-public-preview', level: 'warn', error: String(error) }, 'Share relay listener did not open');
            return null;
        });
        if (!ingress) return { ok: false, reasonCode: 'quick_tunnel_start_failed' };
        const lifetime = new AbortController();
        const opened = await openTemporaryRelayAccess({
            provider: relayAccessProviderDescriptorsById.cloudflareQuick.provider,
            ctx: { env: input.env, resolveCloudflared },
            ...(signal ? { signal } : {}),
            origin: { url: ingress.url, signal: lifetime.signal },
        }).catch(() => ({ kind: 'unavailable', reason: 'connector_start_failed' }) as const);
        if (opened.kind !== 'ready') {
            await closeQuietly(ingress);
            const reasonCode = opened.reason === 'cloudflared_setup_required' || opened.reason === 'cloudflared_unsupported_platform'
                || opened.reason === 'cloudflared_install_conflict' ? opened.reason : 'quick_tunnel_start_failed';
            return { ok: false, reasonCode };
        }
        const publicHost = new URL(opened.handle.route.url).host;
        // Cleanup never replaces the result: the share retires even if the socket directory lingers.
        const ended = opened.handle.settled.then(() => closeQuietly(ingress), () => closeQuietly(ingress));
        const tunnel = { close: () => { lifetime.abort(); }, ended };
        running.add(tunnel);
        void ended.then(() => { running.delete(tunnel); });
        return { ok: true, relay: {
            origin: new URL(opened.handle.route.url).origin,
            bind: (exposureId) => ingress.bind({ exposureId, publicHost }),
            close: tunnel.close,
            ended,
        } };
    };
    return {
        open: openOne,
        /** The Home is shutting down: no tunnel outlives it. */
        closeAll: async () => {
            const tunnels = [...running];
            for (const tunnel of tunnels) tunnel.close();
            await Promise.all(tunnels.map(tunnel => tunnel.ended));
        },
    };
}
