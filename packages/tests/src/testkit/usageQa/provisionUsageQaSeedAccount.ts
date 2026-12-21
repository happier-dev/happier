import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { AccountEncryptionModeResponseSchema } from '@happier-dev/protocol/account/encryptionMode';

import { readAccountIdFromToken } from '../../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createPqEnrolledTestAccount, createTestAuth } from '../auth';
import { fetchJson } from '../http';

/** Provision a fresh Account for the seed command or a test-owned Home. */
export async function provisionUsageQaSeedAccount(
  baseUrl: string,
  beforeProvision?: (seed: Uint8Array) => Promise<void>,
) {
  const created = await createTestAuth(baseUrl, { allowPlain: true, beforeProvision });
  const accountId = readAccountIdFromToken(created.token);
  if (!accountId) throw new Error('Usage QA provisioning omitted the Account identity');

  const headers = { Authorization: `Bearer ${created.token}` };
  const encryption = await fetchJson<unknown>(baseUrl + '/v1/account/encryption', { headers, redirect: 'error' });
  if (encryption.status !== 200) throw new Error(`Usage QA Account mode read failed (status=${encryption.status})`);
  if (AccountEncryptionModeResponseSchema.parse(encryption.data).mode === 'plain') return { auth: created, accountId };
  if (!('accountMachineKey' in created)) throw new Error('Usage QA missing Account content key');

  const features = await fetchJson<unknown>(baseUrl + '/v1/features', { headers, redirect: 'error' });
  if (features.status !== 200) throw new Error(`Usage QA Home identity read failed (status=${features.status})`);
  const serverId = FeaturesResponseSchema.parse(features.data).capabilities.serverIdentity.serverIdentityId;
  if (!serverId) throw new Error('Usage QA Home did not return its identity');
  const { auth } = await createPqEnrolledTestAccount(baseUrl, serverId, created);
  return { auth, accountId };
}
