import { readFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { writeCredentialsTokenOnly } from '@/persistence';
import { describeHomeCertificateFailure, describeHomeGatewayRefusal } from '@/server/homeClientCertificateFiles';
import { addServerProfile } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleJsonOutput, captureConsoleText } from '@/testkit/logger/captureOutput';
import { createEphemeralTlsServerFixture } from '../../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';

it.each([
  { name: 'expired certificate', reason: 'expired', configured: true },
  { name: 'HTTP 400 with a valid certificate', reason: undefined, configured: true },
  ...([400, 401, 403] as const).map(status => ({
    name: `HTTP ${status} reading Account currentness for a full Session ID`,
    reason: undefined, configured: true, status, fullId: true,
  } as const)),
  { name: 'HTTP 401 with a valid certificate', reason: undefined, configured: true, status: 401 },
  { name: 'HTTP 403 with a valid certificate', reason: undefined, configured: true, status: 403 },
  { name: 'HTTP 401 without a configured certificate', reason: undefined, configured: false, status: 401 },
  { name: 'HTTP 403 from the Home', reason: undefined, configured: true, status: 403, marked: true },
  { name: 'HTTP 400 without a configured certificate', reason: undefined, configured: false },
  { name: 'HTTP 400 from the Home', reason: undefined, configured: true, marked: true },
  { name: 'HTTP 400 from a Home route that names only a reason code', reason: undefined, configured: true, reasonCode: true },
] as const)('reports the failure from Session send with $name', async scenario => {
  const { reason, configured } = scenario;
  const status = ('status' in scenario ? scenario.status : undefined) ?? 400;
  const marked = 'marked' in scenario;
  const fromHome = marked || 'reasonCode' in scenario;
  const server = await createEphemeralTlsServerFixture();
  const clock = reason === 'expired' ? vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2020, 0, 1)) : undefined;
  const identity = await createEphemeralTlsServerFixture({ usage: 'client' }).finally(() => clock?.mockRestore());
  const [key, cert, ca, clientCa] = await Promise.all([readFile(server.privateKeyPath),
    readFile(server.leafCertificatePath), readFile(server.caCertificatePath, 'utf8'), readFile(identity.caCertificatePath)]);
  const paths: string[] = [];
  const homePath = '/happier';
  const featuresPath = `${homePath}/v1/features`;
  const sessionId = 'cm12345678901234567890123';
  const currentnessPath = `${homePath}${ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1}`;
  // Hold Session detail valid so the full-ID cases isolate the parallel Account read.
  const gateway = createServer({ key, cert, ca: clientCa, requestCert: true, rejectUnauthorized: configured }, (request, response) => {
    const path = request.url ?? '';
    paths.push(path);
    if ('fullId' in scenario && path === `${homePath}/v2/sessions/${sessionId}`) {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ session: {
        id: sessionId, seq: 1, createdAt: 1, updatedAt: 2, active: true, activeAt: 1, archivedAt: null,
        encryptionMode: 'plain', metadataVersion: 0, agentState: null, agentStateVersion: 0,
        pendingCount: 0, pendingVersion: 0, share: null, metadata: '{}', dataEncryptionKey: null,
      } }));
      return;
    }
    if (fromHome) response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(
      marked ? { error: 'present_user_required' } : { ok: false, reasonCode: 'invalid_request' }));
    else response.writeHead(path === featuresPath || !path.endsWith('/v1/features') ? status : 404,
      { 'content-type': 'text/html' }).end(`<h1>Gateway returned ${status}</h1>`);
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
        ...(configured ? { clientCertificate: { origin, certificatePath: identity.leafCertificatePath, keyPath: identity.privateKeyPath } } : {}) });
      reloadConfiguration();
      await writeCredentialsTokenOnly({ token: 'fixture-token' });

      const { handleSessionCommand } = await import('./index');
      const argv = ['send', 'fullId' in scenario ? sessionId : 'sess_certificate_test', 'x'];
      const expected = reason ? describeHomeCertificateFailure(reason, profile.id)
        : marked ? 'Review and approve this Action in the Happier app.'
          : configured && !fromHome ? describeHomeGatewayRefusal(status) : `HTTP ${status}`;
      const output = captureConsoleText();
      try {
        await handleSessionCommand(argv);
        expect(output.text()).toContain(expected);
        if (!reason && configured && !fromHome) {
          expect(output.text()).toContain('The Home gateway refused');
          expect(output.text()).toContain('The reason is unknown');
          expect(output.text()).toContain('Check this computer’s client certificate');
        } else if (fromHome) {
          expect(output.text()).not.toContain('Check this computer’s client certificate');
        }
      } finally {
        output.restore();
      }

      const json = captureConsoleJsonOutput();
      try {
        await handleSessionCommand([...argv, '--json']);
        expect(json.json()).toMatchObject({ ok: false, kind: 'session_send', error: reason ? {
          code: 'client_certificate_unavailable', message: expected,
          failureCause: { errorCode: 'client_certificate_unavailable', nativeErrorReason: reason,
            httpStatus: null },
        } : configured && !fromHome ? {
          failureCause: { errorCode: 'home_readiness_refused', nativeErrorReason: 'gateway_refusal', httpStatus: status },
        } : marked ? { code: 'present_user_required', message: expected }
          : { failureCause: { httpStatus: status } } });
      } finally {
        json.restore();
      }
      if ('fullId' in scenario) expect(paths).toContain(currentnessPath);
      const readinessPaths = paths.filter(path => path.endsWith('/v1/features'));
      if (reason === 'expired') expect(paths).toEqual([]);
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
