import { afterEach, describe, expect, it } from 'vitest';
import {
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  createPlainSessionOwnerMetadataEnvelopeV1,
  createSessionOwnerMetadataV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
  projectSessionSharedMetadataV1,
} from '@happier-dev/protocol';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { createRunDirs } from '../../src/testkit/runDir';
import { fetchJson } from '../../src/testkit/http';
import { createTestAuth } from '../../src/testkit/auth';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { assertSharedSessionUsage } from '../../src/testkit/usageAnalytics';

const run = createRunDirs({ runLabel: 'core' });
const currentHeaders = buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);

describe('core e2e: plaintext direct share roundtrip', () => {
  let server: StartedServer | null = null;

  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  it('shares plaintext sessions without encryptedDataKey and recipient can read plain messages', async () => {
    const testDir = run.testDir('encryption-plaintext-direct-share-roundtrip');
    server = await startServerLight({
      testDir,
      extraEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
        HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
        HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
      },
    });

    const owner = await createTestAuth(server.baseUrl, { allowPlain: true });
    const recipient = await createTestAuth(server.baseUrl, { allowPlain: true });

    const ownerId = await fetchAccountId(server.baseUrl, owner.token);
    const recipientId = await fetchAccountId(server.baseUrl, recipient.token);

    await setUsername(server.baseUrl, owner.token, 'owner_plain_share');
    await setUsername(server.baseUrl, recipient.token, 'recipient_plain_share');

    // Establish friendship (request + accept).
    await addFriend(server.baseUrl, owner.token, recipientId);
    await addFriend(server.baseUrl, recipient.token, ownerId);

    const currentMode = await fetchJson<{ mode: string }>(`${server.baseUrl}/v1/account/encryption`, {
      headers: { Authorization: `Bearer ${owner.token}` },
      timeoutMs: 15_000,
    });
    expect(currentMode.status).toBe(200);
    expect(currentMode.data?.mode).toBe('plain');

    const metadata = { name: 'Shared plain Session' };
    const ownerMetadata = createSessionOwnerMetadataV1({ metadata });
    if (!ownerMetadata.ok) throw new Error('Unsupported plain fixture Session metadata');
    const create = await fetchJson<{ session?: { id: string; encryptionMode: string } }>(`${server.baseUrl}/v1/sessions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
        ...currentHeaders,
      },
      body: JSON.stringify({
        tag: 'e2e-plaintext-direct-share',
        encryptionMode: 'plain',
        metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
        sharedMetadata: { ciphertext: JSON.stringify(projectSessionSharedMetadataV1({ metadata, agentState: null })) },
        ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata.ownerMetadata),
        agentState: null,
        dataEncryptionKey: null,
      }),
      timeoutMs: 15_000,
    });
    expect(create.status).toBe(200);
    const sessionId = create.data?.session?.id;
    if (typeof sessionId !== 'string') throw new Error('Missing fixture Session');
    expect(create.data?.session?.encryptionMode).toBe('plain');

    const localId = 'm-local-share-plain-1';
    const commit = await fetchJson<any>(`${server.baseUrl}/v2/sessions/${sessionId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': localId,
        ...currentHeaders,
      },
      body: JSON.stringify({
        localId,
        content: {
          t: 'plain',
          v: { role: 'user', content: { type: 'text', text: 'hello direct share' } },
        },
      }),
      timeoutMs: 15_000,
    });
    expect(commit.status).toBe(200);
    expect(commit.data?.didWrite).toBe(true);

    const share = await fetchJson<any>(`${server.baseUrl}/v2/sessions/access-grants/set`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
        ...currentHeaders,
      },
      body: JSON.stringify({
        sessionId,
        subject: { kind: 'account', accountId: recipientId },
        accessLevel: 'view',
        canApprovePermissions: false,
      }),
      timeoutMs: 15_000,
    });
    expect(share.status).toBe(200);
    expect(share.data?.changed).toBe(true);

    const messages = await fetchJson<any>(`${server.baseUrl}/v1/sessions/${sessionId}/messages?limit=10`, {
      headers: { Authorization: `Bearer ${recipient.token}`, ...currentHeaders },
      timeoutMs: 15_000,
    });
    expect(messages.status).toBe(200);
    expect(Array.isArray(messages.data?.messages)).toBe(true);
    const anyPlain = (messages.data?.messages ?? []).some((row: any) => row?.content?.t === 'plain' && row?.content?.v?.content?.text === 'hello direct share');
    expect(anyPlain).toBe(true);

    await assertSharedSessionUsage({
      baseUrl: server.baseUrl,
      sessionId,
      ownerToken: owner.token,
      viewerToken: recipient.token,
      outsiderToken: (await createTestAuth(server.baseUrl, { allowPlain: true })).token,
    });
  }, 180_000);
});
