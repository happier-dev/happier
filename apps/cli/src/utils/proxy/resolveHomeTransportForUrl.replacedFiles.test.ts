import { X509Certificate } from 'node:crypto';
import { copyFile, readFile, rename } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates, TLSSocket } from 'node:tls';
import { expect, it, vi } from 'vitest';

import axios from '@/api/client/credentialAxios';
import { reloadConfiguration } from '@/configuration';
import { addServerProfile } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { closeIdleHomeConnections, fetchHomeConnectionObservation, fetchWithConfiguredHomeTransport } from './resolveHomeTransportForUrl';

it('uses replaced certificate files from the next request on and lets the request in progress finish', async () => {
  const [serverIdentity, first, second] = await Promise.all([
    createEphemeralTlsServerFixture(), createEphemeralTlsServerFixture({ usage: 'client' }), createEphemeralTlsServerFixture({ usage: 'client' }),
  ]);
  const [key, cert, serverCa, firstLeaf, secondLeaf, ...ca] = await Promise.all([
    readFile(serverIdentity.privateKeyPath), readFile(serverIdentity.leafCertificatePath), readFile(serverIdentity.caCertificatePath, 'utf8'),
    readFile(first.leafCertificatePath), readFile(second.leafCertificatePath),
    readFile(first.caCertificatePath), readFile(second.caCertificatePath),
  ]);
  const name = (leaf: Buffer) => new X509Certificate(leaf).fingerprint256;
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
    'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'NO_PROXY']);
  const trusted = getCACertificates('default');
  let held: ServerResponse | undefined;
  const connectionPorts: number[] = [];
  const gateway = createServer({ key, cert, ca, requestCert: true, rejectUnauthorized: true }, (request, response) => {
    if (request.url === '/held') { held = response; return; }
    if (request.socket.remotePort) connectionPorts.push(request.socket.remotePort);
    response.end((request.socket as TLSSocket).getPeerX509Certificate()?.fingerprint256);
  });
  try {
    await withTempDir('happier-replaced-certificate-', async homeDir => {
      await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve));
      const origin = `https://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
      const certificatePath = join(homeDir, 'client.crt');
      const keyPath = join(homeDir, 'client.key');
      const install = async (identity: typeof first) => {
        await copyFile(identity.leafCertificatePath, `${certificatePath}.new`);
        await copyFile(identity.privateKeyPath, `${keyPath}.new`);
        await Promise.all([rename(`${certificatePath}.new`, certificatePath), rename(`${keyPath}.new`, keyPath)]);
      };
      await install(first);
      setDefaultCACertificates([...trusted, serverCa]);
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined, NO_PROXY: '127.0.0.1' });
      reloadConfiguration();
      await addServerProfile({ name: 'Certificate Home', serverUrl: origin, webappUrl: origin, use: true,
        clientCertificate: { origin, certificatePath, keyPath } });
      reloadConfiguration();

      expect((await axios.get(`${origin}/who`)).data).toBe(name(firstLeaf));
      expect((await axios.get(`${origin}/who`)).data).toBe(name(firstLeaf));
      expect(connectionPorts[0]).toBe(connectionPorts[1]);

      const inProgress = axios.get(`${origin}/held`).then(response => response.data, error => error);
      await vi.waitFor(() => expect(held).toBeDefined());
      expect((await axios.get(`${origin}/who`)).data).toBe(name(firstLeaf));
      expect(connectionPorts[2]).not.toBe(connectionPorts[1]);

      closeIdleHomeConnections(origin);
      expect(await (await fetchHomeConnectionObservation(`${origin}/who`)).text()).toBe(name(firstLeaf));
      expect((await axios.get(`${origin}/who`)).data).toBe(name(firstLeaf));
      expect(new Set(connectionPorts).size).toBe(4);

      expect(await (await fetchWithConfiguredHomeTransport(`${origin}/who`)).text()).toBe(name(firstLeaf));
      const firstFetchPort = connectionPorts.at(-1);
      await install(second);
      expect(await (await fetchWithConfiguredHomeTransport(`${origin}/who`)).text()).toBe(name(secondLeaf));
      expect(connectionPorts.at(-1)).not.toBe(firstFetchPort);
      expect((await axios.get(`${origin}/who`)).data).toBe(name(secondLeaf));
      held!.end('finished');
      expect(await inProgress).toBe('finished');
    });
  } finally {
    setDefaultCACertificates(trusted);
    env.restore();
    reloadConfiguration();
    gateway.closeAllConnections();
    await new Promise<void>(resolve => gateway.close(() => resolve()));
    await Promise.all([serverIdentity, first, second].map(identity => identity.cleanup?.()));
  }
}, 60_000);
