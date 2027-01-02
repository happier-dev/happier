import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { describe, expect, it } from 'vitest';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { OLDER_HOME_CODE, OLDER_HOME_MESSAGE } from '@/features/serverFeaturesClient';
import { normalizeCliActionThrownError, projectCliActionFailure } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import { createSessionListActionDeps } from '@/session/actions/sessionListActionDependency';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { AccountEncryptionCurrentnessUnavailableError, fetchAccountEncryptionCurrentness, parseAccountEncryptionCurrentnessResponse } from './accountEncryptionCurrentness';
import { runWithServerHttpBaseUrl } from './serverHttpBaseUrl';
import { SavedHttpHomeUnavailableError } from './savedHttpHomeAnswer';

function refusalOf(response: Readonly<{ status: number; data: unknown }>) {
  try {
    parseAccountEncryptionCurrentnessResponse(response);
  } catch (error) {
    expect(error).toBeInstanceOf(AccountEncryptionCurrentnessUnavailableError);
    return parseActionExecuteFailure(error);
  }
  throw new Error('expected the read to be refused');
}

describe('Account encryption currentness refusals', () => {
  it("carries Home's typed refusal to the caller instead of a generic failure", () => {
    // The shape Home answers when a root's admitted routes don't include this read.
    expect(refusalOf({ status: 403, data: { error: 'credential_scope_denied' } })).toMatchObject({
      ok: false, errorCode: 'credential_scope_denied', effectAttempted: false,
    });
  });

  it('reports the older Home refusal and still opens an ordinary transcript through predecessor Account mode', async () => {
    const server = createServer((request, response) => {
      response.setHeader('content-type', 'application/json');
      if (request.url === '/v1/features/authenticated') {
        response.end(JSON.stringify({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_predecessor' } } }));
      } else if (request.url === '/v1/account/encryption') {
        response.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
      } else {
        response.writeHead(404).end('{}');
      }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Loopback HTTP address unavailable');
    const serverBaseUrl = `http://127.0.0.1:${address.port}`;
    const credentials = { token: 'predecessor-account', encryption: null };
    try {
      await expect(fetchAccountEncryptionCurrentness({ ...credentials, serverBaseUrl })).rejects.toMatchObject({
        errorCode: OLDER_HOME_CODE, message: OLDER_HOME_MESSAGE,
      });
      const session = createSessionRecordFixture({ id: 'sess_predecessor', encryptionMode: 'plain', metadata: '{}' });
      await expect(runWithServerHttpBaseUrl(serverBaseUrl, () => resolveSessionTransportContext({
        reason: 'session-control', usage: 'transcript-read', credentials, idOrPrefix: session.id, session,
      }))).resolves.toMatchObject({ ok: true, mode: 'plain', sessionId: session.id, accountEncryptionCurrentness: null });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it.each([
    ['DEPTH_ZERO_SELF_SIGNED_CERT', 'This computer doesn’t trust the Home’s own certificate'],
    ['CERT_HAS_EXPIRED', 'This computer doesn’t trust the Home’s own certificate'],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'This computer doesn’t trust the Home’s own certificate'],
    ['ECONNREFUSED', 'Can’t reach the selected Home. Check its address and your connection, then try again.'],
  ])('reports %s from the currentness transport', async (code, message) => {
    const cause = Object.assign(new Error('private transport diagnostic'), { code });
    const error = new Error('HTTP client error', { cause });
    const result = await fetchAccountEncryptionCurrentness({
      token: 'fixture-account', serverBaseUrl: 'https://home.example.test/private-path',
      request: async () => { throw error; },
    }).catch((failure: unknown) => failure);
    expect(result).toBeInstanceOf(AccountEncryptionCurrentnessUnavailableError);
    expect(result).toMatchObject({ cause: error });
    if (!(result instanceof Error)) throw new Error('Expected a failed read');
    expect(result.message).toContain(message);
    if (code !== 'ECONNREFUSED') {
      expect(result.message).toContain('https://home.example.test');
      expect(result.message).toContain('Ask the person who runs it.');
    }
    expect(result.message).not.toContain('private-path');
    expect(result.message).not.toContain('private transport diagnostic');
  });

  it('requires a network code at the end of the cause chain for reachability guidance', async () => {
    const error = Object.assign(new Error('Request wrapper', { cause: new Error('Other failure') }), {
      code: 'ECONNREFUSED',
    });
    await expect(fetchAccountEncryptionCurrentness({
      token: 'fixture-account', serverBaseUrl: 'https://home.example.test',
      request: async () => { throw error; },
    })).rejects.toMatchObject({ message: 'Account encryption currentness is unavailable', cause: error });
  });

  it('preserves a specific saved Home error through nested request failures', async () => {
    const savedHomeError = new SavedHttpHomeUnavailableError({
      status: 'server_unreachable',
      errorMessage: 'Home saved.example.test:3010 could not be reached.',
    });
    const error = new Error('HTTP client error', {
      cause: new Error('Request failed', { cause: savedHomeError }),
    });

    await expect(fetchAccountEncryptionCurrentness({
      token: 'fixture-account', serverBaseUrl: 'http://saved.example.test:3010',
      request: async () => { throw error; },
    })).rejects.toMatchObject({ message: savedHomeError.message });
  });

  it('puts the certificate guidance in the Session CLI failure for an untrusted Home', async () => {
    const certificate = await createEphemeralTlsServerFixture();
    const [key, cert] = await Promise.all([readFile(certificate.privateKeyPath), readFile(certificate.leafCertificatePath)]);
    const server = createHttpsServer({ key, cert }, (_request, response) => response.writeHead(500).end());
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Loopback HTTPS address unavailable');
      const origin = `https://127.0.0.1:${address.port}`;
      const credentials = { token: 'fixture-account', encryption: null };
      const session = createSessionRecordFixture({ id: 'sess_fixture', encryptionMode: 'plain', metadata: '{}' });
      const result = await runWithServerHttpBaseUrl(origin, () => resolveSessionTransportContext({
        reason: 'session-control', usage: 'transcript-read', credentials, idOrPrefix: session.id, session,
      })).catch((failure: unknown) => failure);
      const { failure } = normalizeCliActionThrownError(result);
      expect(projectCliActionFailure(failure)).toMatchObject({
        message: expect.stringContaining(origin),
      });
      expect(projectCliActionFailure(failure).message).toContain('Ask the person who runs it.');

      const { sessionList } = createSessionListActionDeps({ credentials, serverHttpBaseUrl: origin });
      const listFailure = await sessionList({ context: { surface: 'cli' } }).catch((failure: unknown) => failure);
      expect(projectCliActionFailure(normalizeCliActionThrownError(listFailure).failure).message)
        .toContain(`This computer doesn’t trust the Home’s own certificate at ${origin}.`);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await certificate.cleanup();
    }
  });

  it('returns only known currentness fields from a later Home', () => {
    const currentness = { mode: 'plain', version: 1, updatedAt: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null };
    expect(parseAccountEncryptionCurrentnessResponse({ status: 200, data: { ...currentness, laterHomeField: true } }))
      .toEqual(currentness);
  });

  it('leaves a failure without a typed refusal as unavailable', () => {
    expect(refusalOf({ status: 503, data: { error: 'unavailable' } })).toBeNull();
    expect(refusalOf({ status: 403, data: 'Forbidden' })).toBeNull();
  });
});
