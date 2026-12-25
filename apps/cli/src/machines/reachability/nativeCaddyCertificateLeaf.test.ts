import { X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, getCACertificates, setDefaultCACertificates } from 'node:tls';
import { expect, it } from 'vitest';

import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { readNativeCaddyCertificateRenewal } from './nativeCaddyCertificateRenewal';

it('reports the validated listener leaf independently of the completed Caddy renewal', async () => {
    const hostname = 'domain-under-renewal.example.test';
    const fixture = await createEphemeralTlsServerFixture({ additionalDnsNames: [hostname] });
    const trusted = getCACertificates('default');
    const server = createServer({ key: await readFile(fixture.privateKeyPath), cert: await readFile(fixture.leafCertificatePath) });
    try {
        setDefaultCACertificates([...trusted, await readFile(fixture.caCertificatePath, 'utf8')]);
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('TLS TCP listener required');
        const leaf = new X509Certificate(await readFile(fixture.leafCertificatePath));
        const lastAttemptAt = 1797421210213;
        const input = {
            endpoint: { hostAddress: '127.0.0.1', hostPort: address.port, containerPort: 443 },
            signal: new AbortController().signal,
            async readLogs() {
                return { text: `${JSON.stringify({ logger: 'tls.renew', ts: lastAttemptAt / 1000,
                    msg: 'certificate renewed successfully', identifier: hostname })}\n`, truncated: false };
            },
        };
        const observed = await readNativeCaddyCertificateRenewal({ ...input, hostname });
        const currentLeaf = { fingerprint256: leaf.fingerprint256, notBefore: Date.parse(leaf.validFrom), notAfter: Date.parse(leaf.validTo) };
        expect(observed).toMatchObject({ kind: 'observed', observedAt: expect.any(Number), lastAttemptAt, failureCode: null, currentLeaf });
        expect(await readNativeCaddyCertificateRenewal({ ...input, hostname, readLogs: async () => null }))
            .toMatchObject({ kind: 'observed', lastAttemptAt: null, failureCode: null, currentLeaf });
        expect(await readNativeCaddyCertificateRenewal({ ...input, hostname: 'other.example.test' })).toEqual({ kind: 'unknown' });
    } finally {
        setDefaultCACertificates(trusted);
        await new Promise<void>(resolve => server.close(() => resolve()));
        await fixture.cleanup();
    }
});
