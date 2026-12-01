import { createHash } from 'node:crypto';

export const managedProviderRequestOutages = [
    'plugin_managed_server_connection_lost',
    'plugin_managed_server_request_cancelled',
] as const;

export type ManagedProviderRequestOutage = typeof managedProviderRequestOutages[number];
export type ManagedProviderRequestOutageReport = Readonly<{
    bindingProof: string;
    reason: ManagedProviderRequestOutage;
}>;

/** The shared child renders a fresh consumer credential for every claim. */
export function proveManagedProviderRequestBinding(headers: Readonly<Record<string, string>>): string {
    return createHash('sha256').update(JSON.stringify(Object.entries(headers).sort())).digest('hex');
}

/** Classify the rejected HTTP exchange, rather than the upstream response status. */
export function classifyManagedProviderRequestOutage(
    error: unknown,
    cancelled: boolean,
): ManagedProviderRequestOutage | undefined {
    if (cancelled) return 'plugin_managed_server_request_cancelled';
    // Node HTTP exposes the socket error directly. Fetch wraps it as a cause.
    const cause = error instanceof Error ? error.cause : undefined;
    for (const candidate of [error, cause]) {
        if (!candidate || typeof candidate !== 'object' || !('code' in candidate)) continue;
        switch (candidate.code) {
            case 'ECONNREFUSED':
            case 'ECONNRESET':
            case 'EOF':
            case 'UND_ERR_SOCKET':
                return 'plugin_managed_server_connection_lost';
        }
    }
    return undefined;
}
