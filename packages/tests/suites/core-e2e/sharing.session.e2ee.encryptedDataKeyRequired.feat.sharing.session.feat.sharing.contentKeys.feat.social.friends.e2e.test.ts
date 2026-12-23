import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
  createSessionOwnerMetadataV1,
  deriveBoxPublicKeyFromSeed,
  FeaturesResponseSchema,
  openEncryptedDataKeyEnvelopeV1,
  projectSessionSharedMetadataV1,
  sealEncryptedDataKeyEnvelopeV1,
  sealSessionOwnerMetadataEnvelopeV1,
  V2SessionByIdResponseSchema,
} from '@happier-dev/protocol';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealPreparedSessionGrantRecipientV1 } from '@happier-dev/protocol/sessions/access/sessionRecipientEnvelopeBindingV1';

import { createRunDirs } from '../../src/testkit/runDir';
import { fetchJson } from '../../src/testkit/http';
import { createPqEnrolledTestAccount, createTestAuth } from '../../src/testkit/auth';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';
import { decryptDataKeyBase64, encryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { assertSharedSessionUsage } from '../../src/testkit/usageAnalytics';

const run = createRunDirs({ runLabel: 'core' });

const currentHeaders = buildAccountStoredContentCompatibilityHttpHeadersV1(
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
);

describe('core e2e: e2ee direct share requires encryptedDataKey', () => {
  let server: StartedServer | null = null;

  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  it('keeps an unenrolled recipient waiting, then lets the enrolled recipient open the Session until access is removed', async () => {
    const testDir = run.testDir('sharing-session-e2ee-encrypted-datakey-required');
    server = await startServerLight({
      testDir,
      extraEnv: {
        HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
        HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
      },
    });

    const owner = await createTestAuth(server.baseUrl);
    const unenrolledRecipient = await createTestAuth(server.baseUrl);

    const ownerId = await fetchAccountId(server.baseUrl, owner.token);
    const recipientId = await fetchAccountId(server.baseUrl, unenrolledRecipient.token);

    await setUsername(server.baseUrl, owner.token, 'owner_e2ee_share');
    await setUsername(server.baseUrl, unenrolledRecipient.token, 'recipient_e2ee_share');
    await addFriend(server.baseUrl, owner.token, recipientId);
    await addFriend(server.baseUrl, unenrolledRecipient.token, ownerId);

    const sessionKey = Uint8Array.from(randomBytes(32));
    const metadata = { path: '/tmp/direct-share-private-path', host: 'owner-device', name: 'Shared encrypted session' };
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata, agentState: null });
    const ownerProjection = createSessionOwnerMetadataV1({ metadata });
    if (!ownerProjection.ok) throw new Error('Unsupported owner metadata fixture');
    const ownerDataKey = Buffer.from(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session',
      suite: 'legacy',
      dataKey: sessionKey,
      recipientPublicKey: deriveBoxPublicKeyFromSeed(owner.accountMachineKey),
      randomBytes,
    })).toString('base64');

    const create = await fetchJson<{ session: { id: string; encryptionMode: string } }>(`${server.baseUrl}/v1/sessions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
        ...currentHeaders,
      },
      body: JSON.stringify({
        tag: 'e2e-share-e2ee',
        encryptionMode: 'e2ee',
        metadataLayoutVersion: 1,
        sharedMetadata: { ciphertext: encryptDataKeyBase64(sharedMetadata, sessionKey) },
        ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          material: { type: 'dataKey', machineKey: owner.accountMachineKey },
          ownerMetadata: ownerProjection.ownerMetadata,
          randomBytes,
        }),
        agentState: null,
        dataEncryptionKey: ownerDataKey,
      }),
      timeoutMs: 15_000,
    });
    expect(create.status).toBe(200);
    const sessionId = create.data?.session?.id;
    if (typeof sessionId !== 'string') throw new Error('Missing fixture Session');
    expect(create.data?.session?.encryptionMode).toBe('e2ee');

    const accessGrants = <T>(operation: 'set' | 'list' | 'remove', body: Record<string, unknown>) =>
      fetchJson<T>(`${server!.baseUrl}/v2/sessions/access-grants/${operation}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json', ...currentHeaders },
        body: JSON.stringify({ sessionId, ...body }),
        timeoutMs: 15_000,
      });
    const subject = { kind: 'account', accountId: recipientId } as const;
    const setGrant = (accountEnvelopeInput?: unknown) => accessGrants<{ error?: string; changed?: boolean }>('set', {
      subject, accessLevel: 'view', canApprovePermissions: false,
      ...(accountEnvelopeInput ? { accountEnvelopeInput } : {}),
    });
    const prepareRecipient = () => accessGrants<{ kind?: string; reason?: string }>('list', {
      recipientAccountId: recipientId, prepareRecipientEnvelope: true,
    });
    const readAsRecipient = (token: string) => fetchJson<unknown>(`${server!.baseUrl}/v2/sessions/${sessionId}`, {
      headers: { Authorization: `Bearer ${token}`, ...currentHeaders },
    });

    // The Account hasn't enrolled a current key. Access is granted and the key stays pending.
    expect((await prepareRecipient()).data).toMatchObject({ kind: 'unavailable', reason: 'encryption_setup_required' });
    const pending = await setGrant();
    expect(pending.status).toBe(200);
    expect(pending.data?.changed).toBe(true);
    const waiting = await readAsRecipient(unenrolledRecipient.token);
    expect(waiting.status).toBe(200);
    expect(V2SessionByIdResponseSchema.parse(waiting.data).session.dataEncryptionKey).toBeNull();

    const features = await fetchJson<unknown>(`${server.baseUrl}/v1/features`);
    const homeId = FeaturesResponseSchema.parse(features.data).capabilities.serverIdentity.serverIdentityId;
    if (!homeId) throw new Error('Missing Home identity');
    const { auth: recipient } = await createPqEnrolledTestAccount(server.baseUrl, homeId, unenrolledRecipient);

    const missing = await setGrant();
    expect(missing.status).toBe(400);
    expect(missing.data?.error).toBe('recipient_envelope_required');

    const invalid = await setGrant({ v: 1, encryptedDataKey: Buffer.from('x').toString('base64') });
    expect(invalid.status).toBe(400);

    const recipientEnvelope = await sealPreparedSessionGrantRecipientV1({
      prepared: (await prepareRecipient()).data, accountId: recipientId, homeId, dataKey: sessionKey, randomBytes,
    });
    if (!recipientEnvelope) throw new Error('The enrolled recipient has no prepared key');
    const ok = await setGrant(recipientEnvelope);
    expect(ok.status).toBe(200);
    expect(ok.data?.changed).toBe(true);

    const fetched = await readAsRecipient(recipient.token);
    expect(fetched.status).toBe(200);
    const projected = V2SessionByIdResponseSchema.parse(fetched.data).session;
    expect(projected.dataEncryptionKey).toBe(recipientEnvelope.encryptedDataKey);
    expect(projected.ownerMetadata).toBeUndefined();
    if (typeof projected.dataEncryptionKey !== 'string') throw new Error('Recipient envelope missing from projection');
    const opened = openEncryptedDataKeyEnvelopeV1({
      envelope: Buffer.from(projected.dataEncryptionKey, 'base64'), purpose: 'session', kem: await loadXWingDraft11(),
      recipient: await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recipient.accountSigningSeed))),
    });
    expect(opened).toEqual(sessionKey);
    if (!opened) throw new Error('Recipient could not open its projected Session key');
    expect(decryptDataKeyBase64(projected.metadata, opened)).toEqual(sharedMetadata);
    expect(openEncryptedDataKeyEnvelopeV1({
      envelope: Buffer.from(ownerDataKey, 'base64'),
      recipientSecretKeyOrSeed: recipient.accountMachineKey,
    })).toBeNull();

    await assertSharedSessionUsage({
      baseUrl: server.baseUrl,
      sessionId,
      ownerToken: owner.token,
      viewerToken: recipient.token,
      outsiderToken: (await createTestAuth(server.baseUrl)).token,
    });

    expect((await accessGrants('remove', { subject })).status).toBe(200);
    expect((await readAsRecipient(recipient.token)).status).toBe(404);
  }, 180_000);
});
