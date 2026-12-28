import { randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { beforeEach, expect, it, vi } from 'vitest';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { SessionModelSelectionV2Schema } from '@happier-dev/protocol/providers/selection/v2';
import { readSessionModelSelectionV2FromMetadata } from '@happier-dev/agents/session/state/metadataReaders';

const { fetchSessionById, patchSessionMetadataEnvelopeTuple } = vi.hoisted(() => ({
  fetchSessionById: vi.fn(), patchSessionMetadataEnvelopeTuple: vi.fn(),
}));
// Substitute only the Home's HTTP transport; choice, encryption and version checks remain real.
vi.mock('@/session/transport/http/sessionsHttp', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
  fetchSessionById, fetchSessionByIdCompat: fetchSessionById, patchSessionMetadataEnvelopeTuple,
}));

import { encodeBase64 } from '@/api/encryption';
import axios from '@/api/client/credentialAxios';
import type { StoredCredentials } from '@/persistence';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { resolveExistingSessionAttachContext } from '@/daemon/sessionEncryption/resolveExistingSessionAttachContext';
import { createAccountEncryptionCurrentnessRequestFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { isSessionPoolTeamAccountCurrent, writeSessionPoolTeamAccount } from './writeSessionPoolTeamAccount';

const sessionId = 'c123456789012345678901234';
const agentTargetKey = 'agent:happier.agent.codex/codex';
const pool = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 10, ref: { source: 'connected_account',
  purpose: { consumer: { pluginId: 'acme.gateway', localId: 'gateway' }, purpose: 'upstream' },
  endpointTemplateId: 'api', agentTargetKey, modelId: 'example' } });
const binding = { v: 1, slot: { kind: 'provider_model' }, resourceId: 'team-account', teamId: 'team', expectedResourceRevision: 4,
  deliveryMode: 'brokered', providerModelSelection: { agentTargetKey, modelId: 'example', executionMachineId: 'machine' } } as const;

beforeEach(() => { vi.restoreAllMocks(); fetchSessionById.mockReset(); patchSessionMetadataEnvelopeTuple.mockReset(); });

it("knows the shared account the Home recorded, which names the model without this computer's own facts", () => {
  const recorded = { ...binding, providerModelSelection: { agentTargetKey, modelId: 'example' } };
  expect(isSessionPoolTeamAccountCurrent(recorded, binding)).toBe(true);
  expect(isSessionPoolTeamAccountCurrent({ ...recorded, providerModelSelection: { agentTargetKey, modelId: 'other' } }, binding)).toBe(false);
});

it.each(['plain', 'e2ee'] as const)('records and clears the shared account beside the chosen pool in a Session stored as %s', async mode => {
  const machineKey = new Uint8Array(32).fill(11);
  const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
  const encryptionKey = new Uint8Array(32).fill(4);
  const credentials: StoredCredentials = { token: 'token',
    encryption: mode === 'e2ee' ? { type: 'dataKey', publicKey: recipientPublicKey, machineKey } : null };
  const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
    credentials, accountEncryptionMode: mode, metadata: createTestMetadata({ flavor: 'codex', path: '/work', modelSelectionIntentV2: pool }),
    agentState: null,
    ...(mode === 'e2ee' ? { storedContentMode: mode, encryptionKey, encryptionVariant: 'dataKey' as const } : { storedContentMode: mode }) });
  vi.spyOn(axios, 'get').mockImplementation(createAccountEncryptionCurrentnessRequestFixture(credentials));
  let row = createSessionRecordFixture({ id: sessionId, encryptionMode: mode, metadataLayoutVersion: 1,
    dataEncryptionKey: mode === 'e2ee' ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: encryptionKey,
      recipientPublicKey, randomBytes }), 'base64') : null,
    metadata: fields.sharedMetadata.ciphertext, metadataVersion: 1, ownerMetadata: fields.ownerMetadata, agentState: null, agentStateVersion: 0 });
  fetchSessionById.mockImplementation(async () => row);
  patchSessionMetadataEnvelopeTuple.mockImplementation(async ({ patch }) => {
    row = { ...row, metadataVersion: row.metadataVersion + 1,
      ...(patch.sharedMetadata ? { metadata: patch.sharedMetadata.ciphertext } : {}),
      ...(patch.ownerMetadata ? { ownerMetadata: patch.ownerMetadata } : {}) };
    return { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: row.metadataVersion }, agentState: { version: 0 } };
  });
  const read = async () => {
    const attached = await resolveExistingSessionAttachContext({ token: 'token', sessionId, credentials });
    if (!attached.ok) throw new Error(attached.reason);
    return attached;
  };

  const { attachPayload: attach } = await read();
  const written = await writeSessionPoolTeamAccount({ credentials, sessionId, choice: pool, binding, attach });
  const recorded = patchSessionMetadataEnvelopeTuple.mock.calls[0]![0].patch;
  expect(recorded.teamCredentialBindings).toEqual([binding]);
  expect(recorded.ownerMetadata.t).toBe(mode === 'e2ee' ? 'encrypted' : 'plain');
  expect(readSessionModelSelectionV2FromMetadata((await read()).metadata)?.ref).toEqual(pool.ref);
  // The start continues on the version the Home just accepted.
  expect(written.attach.snapshot?.metadataVersion).toBe(row.metadataVersion);

  await writeSessionPoolTeamAccount({ credentials, sessionId, choice: written.choice, binding: null, attach: written.attach });
  expect(patchSessionMetadataEnvelopeTuple.mock.calls[1]![0].patch.teamCredentialBindings)
    .toEqual([{ v: 1, slot: { kind: 'provider_model' }, resourceId: null }]);
  expect(readSessionModelSelectionV2FromMetadata((await read()).metadata)?.ref).toEqual(pool.ref);
});
