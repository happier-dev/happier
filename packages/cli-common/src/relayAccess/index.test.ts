import os from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { relayAccessProviderDescriptors as catalogDescriptors, relayAccessProviderIds as catalogIds } from './catalog';

import {
    readCaddyGeneratedAddressOffer,
    readCaddyWildcardAddressOffer,
    relayAccessProviderDescriptors,
    relayAccessProviderIds,
    relayAccessProviders,
} from './index.js';

describe('relayAccess public entrypoint', () => {
    it('offers a temporary name that sslip.io cannot read as an IPv6 address', () => {
        const interfaces = vi.spyOn(os, 'networkInterfaces').mockReturnValue({ eth0: [
            { address: '93.184.216.34', family: 'IPv4', internal: false, netmask: '255.255.255.0', mac: '', cidr: '93.184.216.34/24' },
        ] });
        try {
            const offer = readCaddyGeneratedAddressOffer();
            const hostname = offer.status === 'available' ? offer.choices[0]!.hostname : '';
            expect(hostname).toMatch(/^[a-z0-9]+\.93-184-216-34\.sslip\.io$/u);
            // sslip.io answers a label of exactly 32 hexadecimal characters with that IPv6 address, which is a stranger's.
            expect(hostname.split('.')[0]).not.toMatch(/^[a-f0-9]{32}$/u);
        } finally { interfaces.mockRestore(); }
    });

    it('exposes provider metadata and providers from the root export', () => {
        expect(relayAccessProviderIds).toEqual([
            'localOnly',
            'lan',
            'tailscaleServe',
            'tailscaleFunnel',
            'cloudflareQuick',
            'cloudflareNamed',
            'tailscale',
            'caddy',
        ]);
        expect(relayAccessProviderDescriptors.map((descriptor) => descriptor.id)).toEqual(relayAccessProviderIds);
        expect(relayAccessProviders.map((provider) => provider.descriptor.id)).toEqual(relayAccessProviderIds);
        expect(catalogIds).toEqual(relayAccessProviderIds);
        expect(catalogDescriptors.map((descriptor) => descriptor.id)).toEqual(relayAccessProviderIds);
    });

    it('offers a DNS child of the supplied wildcard even without a public interface address', async () => {
        const interfaces = vi.spyOn(os, 'networkInterfaces').mockReturnValue({});
        try {
            expect(readCaddyGeneratedAddressOffer()).toEqual({ status: 'unavailable', reason: 'ingress_ipv4_unavailable' });
            await expect(readCaddyWildcardAddressOffer('*.Preview.Example.Test')).resolves.toEqual({
                status: 'available', audience: 'public', lifetime: 'temporary',
                choices: [{ hostname: expect.stringMatching(/^[a-z0-9]+\.preview\.example\.test$/u), addressKind: 'wildcardChild' }],
            });
            await expect(readCaddyWildcardAddressOffer('https://preview.example.test/path')).resolves.toEqual({
                status: 'unavailable', reason: 'invalid_wildcard_suffix',
            });
        } finally { interfaces.mockRestore(); }
    });
});
