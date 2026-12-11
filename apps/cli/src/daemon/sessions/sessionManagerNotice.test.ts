import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import fastify from 'fastify';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { expect, it } from 'vitest';

import { createCredentialAccountEncryptionCurrentness, registerConnectedAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createSessionNotificationContextFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';

import { reconcileSessionManagerNotice } from './sessionManagerNotice';

it.each(['plain', 'e2ee'] as const)('reuses the connected Account observation when confirming an already delivered manager notice (%s)', async mode => {
  const serverBaseUrl = 'https://manager-home.test';
  const accountId = 'manager-account';
  const machineId = 'child-machine';
  const sessionId = 'c111111111111111111111111';
  const managerId = 'c222222222222222222222222';
  const secret = new Uint8Array(32).fill(17);
  const credentials: StoredCredentials = {
    token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`,
    encryption: mode === 'plain' ? null : { type: 'legacy', secret },
  };
  const fields = buildSessionMetadataEnvelopeFields({
    writePolicy: admitAccountWritePolicy({ mode: mode, accountScopedWriteV2At: null }),
    credentials, accountEncryptionMode: mode,
    ...(mode === 'plain' ? { storedContentMode: mode } : { storedContentMode: mode, encryptionKey: secret, encryptionVariant: 'legacy' }),
    metadata: { path: '/workspace', host: 'host', machineId, lastNotifiedManagerSessionId: managerId },
    agentState: null,
  });
  const child = { ...createSessionNotificationContextFixture(sessionId), ...createSessionRecordFixture({
    id: sessionId, ownerAccountId: accountId, encryptionMode: mode, metadataLayoutVersion: 1,
    metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
    dataEncryptionKey: null, active: true, archivedAt: null, manager: { sessionId: managerId },
  }) };
  const sessionResponse = V2SessionByIdResponseSchema.parse({ session: child });
  const app = fastify();
  let currentnessReads = 0;
  let sessionReads = 0;
  app.get('/v1/account/encryption/currentness', async () => {
    currentnessReads++;
    return { mode, version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null };
  });
  app.get(`/v2/sessions/${sessionId}`, async () => {
    sessionReads++;
    return sessionResponse;
  });
  const restoreHttp = installAxiosFastifyAdapter({ app, origin: serverBaseUrl });
  const held = createCredentialAccountEncryptionCurrentness({ accountId, serverBaseUrl, readToken: () => credentials.token });
  held.connected({ refresh: false });
  const unregister = registerConnectedAccountEncryptionCurrentness({ accountId, serverBaseUrl, token: credentials.token }, held);
  try {
    await held.readWitness();
    expect(currentnessReads).toBe(1);
    await expect(runWithServerHttpBaseUrl(serverBaseUrl, () => reconcileSessionManagerNotice({
      credentials, sessionId, machineId, signal: new AbortController().signal,
      machineAdmissionTransport: async () => { throw new Error('Already delivered notices must stay settled'); },
    }))).resolves.toBe('settled');
    expect(sessionReads).toBe(1);
    expect(currentnessReads).toBe(1);
  } finally {
    unregister();
    held.disconnected();
    restoreHttp();
    await app.close();
  }
});
