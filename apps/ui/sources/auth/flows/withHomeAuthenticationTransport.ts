import { acquireHomeAuthenticationTransport, type HomeAuthenticationTransport } from '@/auth/enrollment/homeEnrollmentTransport';

import type { ResolvedHomeAuthenticationTarget } from './resolveHomeAuthenticationTarget';

/** Holds the way to a Home for one step of a page a mail link opened. */
export async function withHomeAuthenticationTransport<T>(
    target: ResolvedHomeAuthenticationTarget,
    use: (transport: Omit<HomeAuthenticationTransport, 'runtimeOrigin'> & Readonly<{ runtimeOrigin?: string }>) => Promise<T>,
    signal?: AbortSignal,
    certificateScope: 'home' | 'accountService' = 'home',
): Promise<T> {
    const { transport, close } = await acquireHomeAuthenticationTransport({
        serverIdentityId: target.serverIdentityId, canonicalServerUrl: target.canonicalServerUrl,
        savedAddress: target.endpointUrl, certificateScope, signal,
    });
    try {
        return await use({ ...transport, runtimeOrigin: transport.runtimeOrigin ?? undefined });
    } finally {
        await close();
    }
}
