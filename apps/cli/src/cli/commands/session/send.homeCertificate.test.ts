import { readFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { writeCredentialsTokenOnly } from '@/persistence';
import { describeHomeCertificateFailure } from '@/server/homeClientCertificateFiles';
import { addServerProfile } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleJsonOutput, captureConsoleText } from '@/testkit/logger/captureOutput';
import { createEphemeralTlsServerFixture } from '../../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';

it.each([
  { name: 'expired certificate', reason: 'expired' },
  { name: 'rejected certificate', reason: 'rejected' },
  { name: 'HTTP 400 without a configured certificate', reason: undefined },
] as const)('reports the failure from Session send with $name', async ({ reason }) => {
  const server = await createEphemeralTlsServerFixture();
  const clock = reason === 'expired' ? vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2020, 0, 1)) : undefined;
  const identity = await createEphemeralTlsServerFixture({ usage: 'client' }).finally(() => clock?.mockRestore());
  const [key, cert, ca] = await Promise.all([readFile(server.privateKeyPath),
    readFile(server.leafCertificatePath), readFile(server.caCertificatePath, 'utf8')]);
  const paths: string[] = [];
  const homePath = '/happier';
  const featuresPath = `${homePath}/v1/features`;
  // The gateway finishes TLS and sends an HTTP 400 before the request can reach the Home.
  const gateway = createServer({ key, cert, requestCert: true, rejectUnauthorized: false }, (request, response) => {
    const path = request.url ?? '';
    paths.push(path);
    response.writeHead(path === featuresPath || !path.endsWith('/v1/features') ? 400 : 404).end();
  });
  const trusted = getCACertificates('default');
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
    'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'NO_PROXY']);
  const previousExitCode = process.exitCode;
  try {
    await withTempDir('happier-session-send-certificate-', async homeDir => {
      await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve));
      const origin = `https://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
      setDefaultCACertificates([...trusted, ca]);
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined, NO_PROXY: '127.0.0.1' });
      reloadConfiguration();
      const profile = await addServerProfile({ name: 'Certificate Home', serverUrl: `${origin}${homePath}`, webappUrl: origin, use: true,
        ...(reason ? { clientCertificate: { origin, certificatePath: identity.leafCertificatePath, keyPath: identity.privateKeyPath } } : {}) });
      reloadConfiguration();
      await writeCredentialsTokenOnly({ token: 'fixture-token' });

      const { handleSessionCommand } = await import('./index');
      const argv = ['send', 'sess_certificate_test', 'x'];
      const expected = reason ? describeHomeCertificateFailure(reason, profile.id) : 'HTTP 400';
      const output = captureConsoleText();
      try {
        await handleSessionCommand(argv);
        expect(output.text()).toContain(expected);
      } finally {
        output.restore();
      }

      const json = captureConsoleJsonOutput();
      try {
        await handleSessionCommand([...argv, '--json']);
        expect(json.json()).toMatchObject({ ok: false, kind: 'session_send', error: reason ? {
          code: 'client_certificate_unavailable', message: expected,
          failureCause: { errorCode: 'client_certificate_unavailable', nativeErrorReason: reason,
            httpStatus: reason === 'rejected' ? 400 : null },
        } : { code: 'action_failed', failureCause: { httpStatus: 400 } } });
      } finally {
        json.restore();
      }
      const readinessPaths = paths.filter(path => path.endsWith('/v1/features'));
      if (reason === 'expired') expect(paths).toEqual([]);
      else if (reason === 'rejected') expect([...new Set(readinessPaths)]).toEqual([featuresPath]);
      else expect(readinessPaths).toEqual([]);
    });
  } finally {
    process.exitCode = previousExitCode;
    env.restore();
    reloadConfiguration();
    setDefaultCACertificates(trusted);
    gateway.closeAllConnections();
    await new Promise(resolve => gateway.close(resolve));
    await Promise.all([server.cleanup(), identity.cleanup()]);
  }
});
