import { z } from 'zod/mini';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { isAccountIdForStorageKey, isBackupVaultStoragePrefixForAccount } from '@happier-dev/protocol/auth/accountIdForStorageKey';
import { normalizeServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { fetchWithConfiguredHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';
import type { BackupVaultTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';

const RefusalSchema = z.object({ error: z.enum([
  'vault_entitlement_required', 'vault_quota_exceeded', 'vault_unavailable',
  'terms_acceptance_required', 'present_user_required',
]) });

const ResponseSchema = z.strictObject({
  endpoint: z.url(), region: z.string().check(z.minLength(1)), bucket: z.string().check(z.minLength(1)),
  prefix: z.string().check(z.minLength(1)), accessKeyId: z.string().check(z.minLength(1)),
  secretAccessKey: z.string().check(z.minLength(1)), expiresAt: z.iso.datetime(),
  usageBytes: z.number(), storageBytes: z.nullable(z.number()),
  repositoryPrefix: z.optional(z.nullable(z.string())),
});

/** Acquire B2 access for this admitted requester, then let the existing S3 destination open it. */
export async function readBackupVaultAccessForHost(input: Readonly<{
  accountId: string; token: string; serverHttpBaseUrl: string; requestedBytes: number;
  operation?: 'prune' | 'recover';
  termsAcceptance?: BackupVaultTermsAcceptance;
  signal?: AbortSignal; fetchImpl?: typeof fetch;
}>) {
  if (!isAccountIdForStorageKey(input.accountId)) throw new Error('backup_vault_scope_invalid');
  const url = `${normalizeServerHttpBaseUrl(input.serverHttpBaseUrl)}/v1/account/backup-vault/credentials`;
  const response = await (input.fetchImpl ?? fetchWithConfiguredHomeTransport)(url, { method: 'POST', redirect: 'error',
    headers: { authorization: `Bearer ${input.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ requestedBytes: input.requestedBytes, operation: input.operation, termsAcceptance: input.termsAcceptance }), signal: input.signal });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const refusal = RefusalSchema.safeParse(body);
    const code = refusal.success ? refusal.data.error : 'vault_unavailable';
    throw new PluginError({ code, message: code, retryable: code === 'vault_unavailable' });
  }
  const parsed = ResponseSchema.parse(await response.json());
  const endpoint = new URL(parsed.endpoint);
  if (!isBackupVaultStoragePrefixForAccount(parsed.prefix, input.accountId) || endpoint.protocol !== 'https:'
    || !endpoint.hostname.endsWith('.backblazeb2.com') || endpoint.pathname !== '/'
    || !Number.isSafeInteger(parsed.usageBytes)
    || (parsed.storageBytes !== null && (!Number.isSafeInteger(parsed.storageBytes) || parsed.storageBytes <= 0))
    || parsed.usageBytes < 0 || new Date(parsed.expiresAt).getTime() <= Date.now()) {
    throw new Error('backup_vault_scope_invalid');
  }
  return { config: { endpoint: endpoint.origin, bucket: parsed.bucket, prefix: parsed.prefix,
      region: parsed.region, addressing: 'path' as const },
    accessKeyId: parsed.accessKeyId, secretAccessKey: parsed.secretAccessKey,
    expiresAt: parsed.expiresAt, usageBytes: parsed.usageBytes, storageBytes: parsed.storageBytes,
    repositoryPrefix: parsed.repositoryPrefix };
}
