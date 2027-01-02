import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { OLDER_HOME_CODE, OLDER_HOME_MESSAGE } from '@/features/serverFeaturesClient';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { AccountEncryptionCurrentnessUnavailableError, fetchAccountEncryptionCurrentness, parseAccountEncryptionCurrentnessResponse } from './accountEncryptionCurrentness';
import { runWithServerHttpBaseUrl } from './serverHttpBaseUrl';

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
