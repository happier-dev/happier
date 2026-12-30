import type { NormalizedLocalServiceInventoryEntry } from './scanner';

export function resolveLocalServiceDialHost(address: NormalizedLocalServiceInventoryEntry['address']): string {
    const host = address.host.replace(/^\[|\]$/gu, '');
    if (address.kind === 'wildcard') {
        return address.family === 'ipv6' || host.includes(':') ? '::1' : '127.0.0.1';
    }
    return host;
}
