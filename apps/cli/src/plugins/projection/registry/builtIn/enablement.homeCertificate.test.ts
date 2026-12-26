import { readFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates, TLSSocket } from 'node:tls';
import { afterEach, expect, it } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { addServerProfile } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createEphemeralTlsServerFixture } from '../../../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { describeUnavailableAgentPlugin } from './enablement';
import { readCurrentBundledPluginEnablement } from './snapshot';

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
  'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'NO_PROXY']);
afterEach(() => { env.restore(); reloadConfiguration(); });

it.each([
  { files: 'unverified', text: 'The Home gateway refused the connection (HTTP 400)' },
  { files: 'gone', text: 'The configured Home certificate or private key file is missing.' },
  { files: 'dropped', text: 'The Home gateway closed the connection' },
  { files: 'accepted', text: 'The Home gateway refused the connection (HTTP 400)' },
  { files: 'marked', text: 'Account plugin availability could not be checked.' },
] as const)('reports the evidence available to the plugin census: $files files', async ({ files, text }) => {
  const [server, accepted, refused] = await Promise.all([createEphemeralTlsServerFixture(),
    createEphemeralTlsServerFixture({ usage: 'client' }), createEphemeralTlsServerFixture({ usage: 'client' })]);
  const [key, cert, ca, serverCa] = await Promise.all([readFile(server.privateKeyPath), readFile(server.leafCertificatePath),
    readFile(accepted.caCertificatePath), readFile(server.caCertificatePath, 'utf8')]);
  // A gateway such as nginx completes the handshake and answers every request without an accepted certificate with 400.
  // Behind it this Home answers the plugin read with 400 too, which says nothing about the certificate.
  const paths: string[] = [];
  const gateway = createServer({ key, cert, ca, requestCert: true, rejectUnauthorized: false }, (request, response) => {
    paths.push(request.url ?? '');
    const admitted = request.socket instanceof TLSSocket && request.socket.authorized;
    if (files === 'dropped') request.socket.destroy();
    else if (files === 'marked' && admitted) response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'present_user_required' }));
    else response.writeHead(admitted && request.method === 'GET' ? 503 : 400).end();
  });
  const trusted = getCACertificates('default');
  try {
    await withTempDir('happier-census-certificate-', async homeDir => {
      await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve));
      const origin = `https://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
      setDefaultCACertificates([...trusted, serverCa]);
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined, NO_PROXY: '127.0.0.1' });
      reloadConfiguration();
      const identity = files === 'unverified' ? refused : accepted;
      await addServerProfile({ name: 'Certificate Home', serverUrl: origin, webappUrl: origin, use: true,
        clientCertificate: files === 'gone' ? { origin, certificatePath: join(homeDir, 'gone.crt'), keyPath: join(homeDir, 'gone.key') }
          : { origin, certificatePath: identity.leafCertificatePath, keyPath: identity.privateKeyPath } });
      reloadConfiguration();
      const facts = await readCurrentBundledPluginEnablement({ machineEnabledById: {}, accountStorageDependencies: {
        readCredentials: async () => ({ token: 'fixture', encryption: null }), resolveBaseUrl: () => origin } });
      const fact = facts['happier.agent.pi']!;
      expect(fact.unavailableCode).toBe('plugin_account_census_failed');
      const description = describeUnavailableAgentPlugin({ ...fact, code: 'plugin_account_census_failed' }, 'switched off');
      expect(description).toContain(text);
      if (files === 'unverified' || files === 'accepted') {
        expect(description).toContain('The reason is unknown');
        expect(description).toContain('Check this computer’s client certificate');
      }
      if (files === 'marked') expect(fact.unavailableCause?.errorCode).toBe('present_user_required');
      expect(paths.some(path => path.endsWith('/v1/features'))).toBe(false);
      // A gateway that only drops the connection says nothing against the files, so nobody is sent to replace them.
      expect(description.includes('--client-certificate')).toBe(files === 'gone');
    });
  } finally {
    setDefaultCACertificates(trusted);
    gateway.closeAllConnections();
    await new Promise(resolve => gateway.close(resolve));
    await Promise.all([server.cleanup(), accepted.cleanup(), refused.cleanup()]);
  }
}, 60_000);
