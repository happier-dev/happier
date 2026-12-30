import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ConnectedPurposeCatalogV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { readAccountIdFromToken, readAccountSignInIdFromToken } from '@/cloud/decodeJwtPayload';
import { resolveServerHttpHomeIdentityBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { appendStoredEncryptionMaterial, readAccountE2eeCustody, type StoredCredentials } from '@/persistence';
import { daemonPost } from '@/daemon/controlHttp';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';

export const PURPOSE_CATALOG_START_CONTROL_PATH = '/connected-accounts/retained-start-purposes';
export const PurposeCatalogStartRequestSchema = z.strictObject({ identity: z.string().regex(/^[0-9a-f]{64}$/u) });
export const PurposeCatalogStartResponseSchema = z.nullable(z.strictObject({
  status: z.literal('ready'),
  revision: z.union([z.literal('absent'), z.number().int().nonnegative()]),
  record: z.strictObject({ key: z.literal('purposes'), value: ConnectedPurposeCatalogV1Schema }),
}));

export function connectedAccountStartIdentity(credentials: StoredCredentials): string {
  const accountId = readAccountIdFromToken(credentials.token);
  const signInId = readAccountSignInIdFromToken(credentials.token);
  const hash = createHash('sha256').update(JSON.stringify([
    resolveServerHttpHomeIdentityBaseUrl(),
    resolveAccountSettingsScopeKey(credentials),
    accountId && signInId ? [accountId, signInId] : credentials.token,
    readAccountE2eeCustody(credentials),
  ]));
  appendStoredEncryptionMaterial(hash, credentials.encryption);
  return hash.digest('hex');
}

export async function readDaemonRetainedStartPurposes(identity: string, signal?: AbortSignal) {
  const result: unknown = await daemonPost(PURPOSE_CATALOG_START_CONTROL_PATH, { identity }, { signal });
  signal?.throwIfAborted();
  const parsed = PurposeCatalogStartResponseSchema.safeParse(result);
  return parsed.success ? parsed.data : null;
}
