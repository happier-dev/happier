import { randomUUID } from 'node:crypto';
import { get } from 'node:http';

import { StoredContentPublicShareReadResponseV1Schema } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { afterEach, describe, expect, it } from 'vitest';

import { createRunDirs } from '../../src/testkit/runDir';
import { fetchJson } from '../../src/testkit/http';
import { createPlainSession, currentSessionContentHeaders } from '../../src/testkit/sessions';
import { createTestAuth } from '../../src/testkit/auth';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: plaintext public share roundtrip', () => {
  let server: StartedServer | null = null;

  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  it('creates a public share without encryptedDataKey for plaintext sessions and reads plain messages', async () => {
    const testDir = run.testDir('encryption-plaintext-public-share-roundtrip');
    server = await startServerLight({
      testDir,
      extraEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
        HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
        HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'preview.example.org',
        HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_CHECKER: 'fixed_window',
      },
    });

    const auth = await createTestAuth(server.baseUrl);

    const sessionId = await createPlainSession({
      baseUrl: server.baseUrl,
      token: auth.token,
      tag: 'e2e-plaintext-public-share',
      metadata: { path: '/tmp', flavor: 'claude' },
    });

    const localId = 'm-local-ps-1';
    const commit = await fetchJson<any>(`${server.baseUrl}/v2/sessions/${sessionId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${auth.token}`,
        'Content-Type': 'application/json',
        ...currentSessionContentHeaders,
        'Idempotency-Key': localId,
      },
      body: JSON.stringify({
        localId,
        content: {
          t: 'plain',
          v: { role: 'user', content: { type: 'text', text: 'hello public' } },
        },
      }),
      timeoutMs: 15_000,
    });
    expect(commit.status).toBe(200);
    expect(commit.data?.didWrite).toBe(true);

    const lookupId = randomUUID();
    const createShare = await fetchJson<{ viewerOrigin: string; publicShare: { token: string } }>(
      `${server.baseUrl}/v1/sessions/${sessionId}/public-share`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
          ...currentSessionContentHeaders,
        },
        body: JSON.stringify({ lookupId, isConsentRequired: false }),
        timeoutMs: 15_000,
      },
    );
    expect(createShare.status).toBe(200);
    expect(createShare.data.publicShare.token).toBe(lookupId);

    // Connect to the test Home while presenting the issued viewer hostname.
    const host = new URL(createShare.data.viewerOrigin).host;
    const url = `${server.baseUrl}/v1/public-shares/${lookupId}/content`;
    const access = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      get(url, { headers: { host }, signal: AbortSignal.timeout(15_000) }, async (response) => {
        try {
          response.setEncoding('utf8');
          let body = '';
          for await (const chunk of response) body += chunk;
          resolve({ status: response.statusCode, body });
        } catch (error) {
          reject(error);
        }
      }).on('error', reject);
    });
    expect(access.status).toBe(200);
    const shared = StoredContentPublicShareReadResponseV1Schema.parse(JSON.parse(access.body));
    expect(shared.subject).toEqual({ kind: 'session', id: sessionId });
    expect(shared.encryptionMode).toBe('plain');
    expect(shared.encryptedDataKey).toBeNull();
    expect(shared.content).toMatchObject({
      kind: 'session',
      messages: [{ content: { t: 'plain', v: { content: { text: 'hello public' } } } }],
    });
  }, 180_000);
});
