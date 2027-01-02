import { randomBytes } from 'node:crypto';
import { get } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { deriveBoxPublicKeyFromSeed, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { openPublicShareDataKeyV1, sealPublicShareDataKeyV1 } from '@happier-dev/protocol/crypto/publicShareEncryptedDataKeyEnvelopeV0';
import {
  generateStoredContentPublicShareMaterialV1,
  StoredContentPublicShareReadResponseV1Schema,
} from '@happier-dev/protocol/sharing/storedContentPublicShareV1';

import { createRunDirs } from '../../src/testkit/runDir';
import { fetchJson } from '../../src/testkit/http';
import { createTestAuth } from '../../src/testkit/auth';
import { createSessionWithMetadata, currentSessionContentHeaders } from '../../src/testkit/sessions';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: e2ee public share requires encryptedDataKey', () => {
  let server: StartedServer | null = null;

  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  it('rejects missing encryptedDataKey for e2ee public shares and returns encryptedDataKey for valid shares', async () => {
    const testDir = run.testDir('sharing-public-e2ee-encrypted-datakey-required');
    server = await startServerLight({
      testDir,
      extraEnv: {
        HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
        HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'preview.example.org',
        HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_CHECKER: 'fixed_window',
      },
    });
    const baseUrl = server.baseUrl;
    const auth = await createTestAuth(baseUrl);
    const sessionKey = randomBytes(32);
    const sessionId = await createSessionWithMetadata({
      baseUrl, token: auth.token, tag: 'e2e-public-share-e2ee', metadata: { name: 'Encrypted public Session' },
    }, {
      dataKey: sessionKey,
      dataEncryptionKeyBase64: Buffer.from(sealEncryptedDataKeyEnvelopeV1({
        purpose: 'session',
        suite: 'legacy',
        dataKey: sessionKey,
        recipientPublicKey: deriveBoxPublicKeyFromSeed(auth.accountMachineKey),
        randomBytes,
      })).toString('base64'),
      material: { type: 'dataKey', machineKey: auth.accountMachineKey },
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
    });

    const { lookupId, secret } = generateStoredContentPublicShareMaterialV1(randomBytes);
    const publish = (encryptedDataKey?: string) =>
      fetchJson<{ error?: string; viewerOrigin?: string; publicShare?: { token: string } }>(
        `${baseUrl}/v1/sessions/${sessionId}/public-share`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${auth.token}`,
            'Content-Type': 'application/json',
            ...currentSessionContentHeaders,
          },
          body: JSON.stringify({ lookupId, keyDerivation: 'fragment_v1', encryptedDataKey, isConsentRequired: false }),
          timeoutMs: 15_000,
        },
      );

    const missing = await publish();
    expect(missing.status).toBe(400);
    expect(missing.data?.error).toBe('encryptedDataKey required');

    const genericBox = await publish(Buffer.alloc(105, 1).toString('base64'));
    expect(genericBox.status).toBe(400);
    expect(genericBox.data?.error).toBe('Invalid encryptedDataKey');

    const encryptedDataKey = sealPublicShareDataKeyV1({ dataKey: sessionKey, secret, randomBytes });
    const createShare = await publish(encryptedDataKey);
    expect(createShare.status).toBe(200);
    expect(createShare.data?.publicShare?.token === lookupId).toBe(true);
    if (!createShare.data?.viewerOrigin) throw new Error('Public link did not return a viewer origin');

    // Connect to the test Home while presenting the issued viewer hostname.
    const host = new URL(createShare.data.viewerOrigin).host;
    const url = `${baseUrl}/v1/public-shares/${encodeURIComponent(lookupId)}/content`;
    const access = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      get(url, { headers: { host }, signal: AbortSignal.timeout(15_000) }, (response) => {
        response.setEncoding('utf8');
        let body = '';
        response.on('data', (chunk) => { body += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, body }));
        response.on('error', reject);
      }).on('error', reject);
    });
    expect(access.status).toBe(200);
    const shared = StoredContentPublicShareReadResponseV1Schema.parse(JSON.parse(access.body));
    expect(shared.subject).toEqual({ kind: 'session', id: sessionId });
    expect(shared.encryptionMode).toBe('e2ee');
    expect(shared.encryptedDataKey === encryptedDataKey).toBe(true);
    const openedKey = openPublicShareDataKeyV1({ encryptedDataKey, secret });
    expect(openedKey !== null && sessionKey.equals(openedKey)).toBe(true);
  }, 180_000);
});
