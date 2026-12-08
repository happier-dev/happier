import { expect, it, vi } from 'vitest';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { readBackupVaultAccessForHost } from './vaultAccess';

const accountId = '91af2c4a-0fda-4a80-b770-1d42289634c0';
const valid = { endpoint: 'https://s3.us-east-005.backblazeb2.com', region: 'us-east-005', bucket: 'vault-fixture',
  prefix: `accounts/${accountId}/vault`, accessKeyId: 'scoped-id', secretAccessKey: 'scoped-key',
  usageBytes: 10, storageBytes: 100, expiresAt: new Date(Date.now() + 3_600_000).toISOString() };

it('acquires only the requester Account scoped B2 destination without persisting credentials', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async () => Response.json(valid));
  const access = await readBackupVaultAccessForHost({ accountId, token: 'requester-token',
    serverHttpBaseUrl: 'https://home.example.test', requestedBytes: 1, fetchImpl });
  expect(access).toMatchObject({ config: { endpoint: valid.endpoint, bucket: valid.bucket, prefix: valid.prefix,
    region: valid.region, addressing: 'path' }, accessKeyId: valid.accessKeyId, secretAccessKey: valid.secretAccessKey });
  expect(fetchImpl).toHaveBeenCalledWith('https://home.example.test/v1/account/backup-vault/credentials',
    expect.objectContaining({ method: 'POST', redirect: 'error',
      headers: expect.objectContaining({ authorization: 'Bearer requester-token' }),
      body: JSON.stringify({ requestedBytes: 1 }) }));
});

it('accepts operator-managed self-hosted storage without a byte quota', async () => {
  const access = await readBackupVaultAccessForHost({ accountId, token: 'requester-token',
    serverHttpBaseUrl: 'https://home.example.test', requestedBytes: 1,
    fetchImpl: vi.fn<typeof fetch>(async () => Response.json({ ...valid, storageBytes: null })) });
  expect(access.storageBytes).toBeNull();
  expect(access.config.prefix).toBe(`accounts/${accountId}/vault`);
});

it('uses the requester’s Vault consent at credential admission and preserves the Home refusal', async () => {
  const termsAcceptance = { version: HAPPIER_CLOUD_TERMS_VERSION };
  const fetchImpl = vi.fn<typeof fetch>(async (_url, request) => {
    const body = JSON.parse(String(request?.body));
    if (body.termsAcceptance?.version !== termsAcceptance.version) {
      return Response.json({ error: 'terms_acceptance_required' }, { status: 403 });
    }
    return Response.json({ error: 'present_user_required' }, { status: 403 });
  });
  await expect(readBackupVaultAccessForHost({ accountId, token: 'requester-token',
    serverHttpBaseUrl: 'https://home.example.test', requestedBytes: 1, termsAcceptance, fetchImpl }))
    .rejects.toThrow('present_user_required');
});

it('refuses another Account prefix or a failed Home admission', async () => {
  await expect(readBackupVaultAccessForHost({ accountId, token: 'requester-token',
    serverHttpBaseUrl: 'https://home.example.test', requestedBytes: 0,
    fetchImpl: vi.fn<typeof fetch>(async () => Response.json({ ...valid, prefix: 'accounts/c12345678901234567891/vault' })) }))
    .rejects.toThrow('backup_vault_scope_invalid');
  await expect(readBackupVaultAccessForHost({ accountId, token: 'requester-token',
    serverHttpBaseUrl: 'https://home.example.test', requestedBytes: 0,
    fetchImpl: vi.fn<typeof fetch>(async () => Response.json({ error: 'vault_entitlement_required' }, { status: 403 })) }))
    .rejects.toThrow('vault_entitlement_required');
  await expect(readBackupVaultAccessForHost({ accountId, token: 'requester-token',
    serverHttpBaseUrl: 'https://home.example.test', requestedBytes: 1,
    fetchImpl: vi.fn<typeof fetch>(async () => Response.json({ error: 'vault_quota_exceeded', usageBytes: 100,
      storageBytes: 100 }, { status: 409 })) }))
    .rejects.toThrow('vault_quota_exceeded');
});
