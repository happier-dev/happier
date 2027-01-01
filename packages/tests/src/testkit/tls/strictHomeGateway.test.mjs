import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { request } from 'node:https';
import { X509Certificate } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { io } from 'socket.io-client';
import { expect, test } from 'vitest';

import { waitFor } from '../timing';
import { createStrictHomeGatewayFixture } from './strictHomeGateway';
import { createStrictHomeGatewayPki } from './strictHomeGatewayPki';

// The reference Socket.IO server uses the same server dependency as the real Home.
const { Server } = createRequire(new URL('../../../../../apps/server/package.json', import.meta.url))('socket.io');

test('client certificates from two fixtures can be stored on one device', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'home-gateway-pki-'));
  try {
    const identities = await Promise.all(['first', 'second'].map(async (name) => {
      await mkdir(join(directory, name));
      return (await createStrictHomeGatewayPki(join(directory, name), 'localhost')).identities;
    }));
    // A keychain holds one certificate per issuer and serial number, and every fixture has the same issuer name.
    const keys = await Promise.all(identities.flatMap(({ A, B, expired }) => [A, B, expired]).map(async ({ chainPath }) => {
      const { issuer, serialNumber } = new X509Certificate(await readFile(chainPath));
      return `${issuer} ${serialNumber}`;
    }));
    expect(new Set(keys).size).toBe(6);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);

test('a P-384 fixture uses P-384 for every authority and certificate', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'home-gateway-pki-'));
  try {
    const { gatewayDirectory, identities, serverCaPath } = await createStrictHomeGatewayPki(directory, 'localhost', false, 'P-384');
    const files = [serverCaPath, join(gatewayDirectory, 'server.pem'), join(gatewayDirectory, 'client-ca.pem'),
      ...Object.values(identities).map(({ chainPath }) => chainPath)];
    const certificates = (await Promise.all(files.map((file) => readFile(file, 'utf8'))))
      .flatMap((text) => text.match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/gu));
    // Three authorities and servers, and five people of whom four carry their issuing authority.
    expect(certificates.map((pem) => new X509Certificate(pem).publicKey.asymmetricKeyDetails.namedCurve))
      .toEqual(Array(12).fill('secp384r1'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);

test.each(['nginx', 'caddy', 'traefik', 'nginx-legacy'])(
  '%s verifies the client chain, forwards its real format and carries a polling-to-WebSocket round trip',
  async (kind) => {
    const forwarded = [];
    const legacy = kind === 'nginx-legacy';
    const upstream = createServer((req, res) => {
      const field = {
        nginx: 'x-happier-client-cert',
        caddy: 'client-cert',
        traefik: 'x-forwarded-tls-client-cert',
        'nginx-legacy': 'x-happier-client-cert-subject',
      }[kind];
      const certificate = req.headers[field];
      forwarded.push({ path: req.url ?? '', certificate: typeof certificate === 'string' ? certificate : undefined });
      res.end('source');
    });
    const sockets = new Server(upstream, { path: '/v1/updates' });
    sockets.on('connection', (socket) => socket.on('round-trip', (body, reply) => reply(body)));
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const address = upstream.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture upstream address');

    let gateway;
    let client;
    try {
      gateway = await createStrictHomeGatewayFixture({
        kind: legacy ? 'nginx' : kind,
        ...(legacy ? { nginxForwardedFormat: 'legacy_headers' } : {}),
        homeUrl: `http://127.0.0.1:${address.port}`,
        ordinaryHomeUrl: `http://127.0.0.1:${address.port}`,
      });
      const ca = await readFile(gateway.serverCaPath);
      const tlsFor = async (label) => ({
        ca,
        cert: await readFile(gateway.identities[label].chainPath),
        key: await readFile(gateway.identities[label].keyPath),
      });
      const status = (url, tls) =>
        new Promise((resolve) => {
          request(url, { signal: AbortSignal.timeout(5_000), ...tls }, (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          }).on('error', () => resolve('tls_error')).end();
        });

      expect(await status(`${gateway.origins.ordinary}/health`, { ca })).toBe(200);
      expect(forwarded.pop()).toEqual({ path: '/health', certificate: undefined });
      expect(await status(`${gateway.origins.ordinary}/health`, { ca, maxVersion: 'TLSv1.2' })).toBe(200);
      expect(forwarded.pop()).toEqual({ path: '/health', certificate: undefined });
      expect(await status(`${gateway.origins.protected}/home/health`, {
        ...await tlsFor('A'), maxVersion: 'TLSv1.2',
      })).toBe('tls_error');
      expect(forwarded).toHaveLength(0);

      for (const tls of [{ ca }, await tlsFor('rejected'), await tlsFor('expired')]) {
        expect([400, 'tls_error']).toContain(await status(`${gateway.origins.protected}/home/health`, tls));
        expect(forwarded).toHaveLength(0);
      }

      for (const label of ['A', 'B']) {
        expect(await status(`${gateway.origins.protected}/home/health`, await tlsFor(label))).toBe(200);
        const observed = forwarded.pop();
        expect(observed?.path).toBe('/health');
        const field = observed?.certificate ?? '';
        const leaf = new X509Certificate(await readFile(gateway.identities[label].chainPath));
        if (legacy) {
          expect(field).toBe(`CN=${label}`);
        } else if (kind === 'nginx') {
          expect(new X509Certificate(decodeURIComponent(field)).fingerprint256).toBe(leaf.fingerprint256);
        } else {
          if (kind === 'caddy') expect(field.startsWith(':') && field.endsWith(':')).toBe(true);
          const parts = kind === 'caddy' ? [field.slice(1, -1)] : field.split(',');
          const certificates = parts.map(der => new X509Certificate(Buffer.from(der, 'base64')));
          expect(certificates[0].fingerprint256).toBe(leaf.fingerprint256);
          if (kind === 'traefik') {
            const chain = await readFile(gateway.identities[label].chainPath, 'utf8');
            const issuer = new X509Certificate(chain.slice(chain.indexOf('-----END CERTIFICATE-----') + '-----END CERTIFICATE-----'.length));
            expect(certificates.map(certificate => certificate.fingerprint256)).toEqual([leaf.fingerprint256, issuer.fingerprint256]);
          }
        }
      }

      expect(await status(`${gateway.origins.optional}/health`, { ca })).toBe(200);
      expect(forwarded.pop()).toEqual({ path: '/health', certificate: undefined });

      client = io(gateway.origins.protected, {
        ...await tlsFor('A'),
        path: '/home/v1/updates',
        transports: ['polling', 'websocket'],
        autoConnect: false,
        reconnection: false,
        timeout: 5_000,
      });
      client.connect();
      const engine = client.io.engine;
      expect(engine.transport.name).toBe('polling');
      let connectError;
      client.once('connect_error', error => { connectError = error; });
      await waitFor(() => {
        if (connectError) throw connectError;
        return client.connected && engine.transport.name === 'websocket';
      }, { failFast: true, context: `${kind} reference WebSocket upgrade` });
      expect(engine.transport.name).toBe('websocket');
      const payload = Buffer.from('strict-gateway-application-round-trip');
      expect(await client.timeout(5_000).emitWithAck('round-trip', payload)).toEqual(payload);
      client.close();
      client = undefined;

      if (kind === 'nginx') {
        await expect.poll(() => gateway?.observations()).toEqual(expect.arrayContaining([
          expect.objectContaining({ peer: 'A', transport: 'polling', status: 200 }),
          expect.objectContaining({ peer: 'A', transport: 'websocket', status: 101 }),
        ]));
      }
    } finally {
      client?.close();
      try {
        await gateway?.stop();
      } finally {
        await sockets.close();
      }
    }
  },
  60_000,
);
