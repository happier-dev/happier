import { acquireHomeAuthenticationTransport, type HomeAuthenticationTransport } from '@/auth/enrollment/homeEnrollmentTransport';

import type { ResolvedHomeAuthenticationTarget } from './resolveHomeAuthenticationTarget';

export async function closeHomeAuthenticationTransport(close: () => Promise<void>): Promise<void> {
    try {
        await close();
    } catch {
        console.warn('[homeAuthentication] Could not release the Home transport');
    }
}

/** Holds the way to a Home for one authentication step. */
export async function withHomeAuthenticationTransport<T>(
    target: Pick<ResolvedHomeAuthenticationTarget, 'serverIdentityId' | 'canonicalServerUrl' | 'endpointUrl'> & HomeAuthenticationTransport,
    use: (transport: Omit<HomeAuthenticationTransport, 'runtimeOrigin'> & Readonly<{ runtimeOrigin?: string }>) => Promise<T>,
    signal?: AbortSignal,
    certificateScope: 'home' | 'accountService' = 'home',
): Promise<T> {
    const { transport, close } = await acquireHomeAuthenticationTransport({
        serverIdentityId: target.serverIdentityId, canonicalServerUrl: target.canonicalServerUrl,
        fallbackAddress: target.endpointUrl, certificateScope, signal,
    }, target);
    try {
        return await use({ ...transport, runtimeOrigin: transport.runtimeOrigin ?? undefined });
    } finally {
        await closeHomeAuthenticationTransport(close);
    }
}
