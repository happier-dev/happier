import { describe, expect, it, vi } from 'vitest';

import { createAuthenticatedTestApp } from '../../../server/sources/app/api/testkit/sqliteFastify';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createAccountArtifactStore } from '../../src/api/artifacts/accountArtifactStore';

const artifactId = '00000000-0000-4000-8000-000000000011';

// These cases stop at the HTTP boundary; revoking a public link runs against real storage in the Server's
// storedContentPublicShare.sqlite.composed.integration.spec.ts.
vi.mock('../../../server/sources/storage/db', () => ({ db: {} }));

describe('Account Artifact HTTP transport', () => {
  it('preserves JSON serialization for the neighboring body-bearing grant DELETE', async () => {
    const app = createAuthenticatedTestApp();
    const input = { artifactId: artifactId, principal: { kind: 'account' as const, accountId: 'recipient' } };
    let received: unknown;
    app.delete(`/v1/artifacts/${input.artifactId}/access/grants`, async (request: { body: unknown; headers: Record<string, unknown> }) => {
      received = { body: request.body, contentType: request.headers['content-type'], authorization: request.headers.authorization };
      return { artifactId: input.artifactId, ownerAccountId: 'owner', access: null, grants: [], changed: true };
    });
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
      await runWithServerHttpBaseUrl(baseUrl, () => store.accessGrants.remove(input));
      expect(received).toEqual({ body: input, contentType: 'application/json', authorization: 'Bearer token' });
    } finally {
      await app.close();
    }
  });

  it('also sends the ordinary Artifact DELETE without a JSON body claim', async () => {
    const app = createAuthenticatedTestApp();
    let received: unknown;
    app.delete(`/v1/artifacts/${artifactId}`, async (request: { body: unknown; headers: Record<string, unknown> }) => {
      received = { body: request.body, contentType: request.headers['content-type'] };
      return { success: true };
    });
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      const store = createAccountArtifactStore({ credentials: { token: 'token', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
      await expect(runWithServerHttpBaseUrl(baseUrl, () => store.delete(artifactId))).resolves.toEqual({ ok: true });
      expect(received).toEqual({ body: undefined, contentType: undefined });
    } finally {
      await app.close();
    }
  });
});
