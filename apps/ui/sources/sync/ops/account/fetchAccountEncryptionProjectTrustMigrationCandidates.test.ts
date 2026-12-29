import { describe, expect, it } from 'vitest';
import { admitAccountWritePolicy, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { fetchAccountEncryptionProjectTrustMigrationCandidates } from './fetchAccountEncryptionProjectTrustMigrationCandidates';
import { buildAccountEncryptionProjectTrustDirective } from './buildAccountEncryptionProjectTrustDirective';

const material = resolveAccountScopedCryptoMaterialFromCredentials({ token: 't', secret: Buffer.from(new Uint8Array(32).fill(31)).toString('base64url') });
const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
const encryptedStorage = { mode: 'e2ee' as const, material, writePolicy };
const plainStorage = { mode: 'plain' as const, material: null, writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }) };
const randomBytes = (length: number) => new Uint8Array(length);
const project = { serverId: 'home', projectId: 'project' };
const value = { project, reviewedEffectDigest: 'private-effect', approvedAtMs: 1 };
const encrypted = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ writePolicy, kind: 'project_setup_trust', material, payload: value, randomBytes }) };

describe('Project Trust Account-mode conversion', () => {
  it.each(['plain', 'e2ee'] as const)('opens the captured Home census, ignores tombstones and preserves qualified identity/revision (%s)', async mode => {
    const candidates = await fetchAccountEncryptionProjectTrustMigrationCandidates({ storage: mode === 'plain' ? plainStorage : encryptedStorage,
      request: async (path, init) => {
        expect(path).toBe('/v1/account/project-trust/list?purpose=all');
        expect(JSON.parse(String(init?.body))).toEqual({});
        return Response.json({ rows: [{ project, revision: 4, content: mode === 'plain' ? { t: 'plain', v: value } : encrypted },
          { project: { ...project, projectId: 'revoked' }, revision: 2, content: null }] });
      },
    });
    expect(candidates).toEqual([{ project, revision: 4, value }]);
    const directive = buildAccountEncryptionProjectTrustDirective({ candidates, target: { mode: 'plain' } });
    expect(directive).toEqual({ items: [{ project, expectedRevision: 4, content: { t: 'plain', v: value } }] });
  });

  it('fails closed on missing E2EE keys, typed unavailable transport, mode mismatch, and opened cross-Project binding', async () => {
    // Without its keys this device opens none of the stored approvals, so nothing is converted.
    const missingKeys = { ...encryptedStorage, material: null } as unknown as typeof encryptedStorage;
    await expect(fetchAccountEncryptionProjectTrustMigrationCandidates({ storage: missingKeys,
      request: async () => Response.json({ rows: [{ project, revision: 4, content: encrypted }] }) })).rejects.toThrow('project_trust_encryption_material_unavailable');
    await expect(fetchAccountEncryptionProjectTrustMigrationCandidates({ storage: plainStorage, request: async () => Response.json({ error: 'project_trust_storage_unavailable' }, { status: 503 }) })).rejects.toThrow();
    for (const content of [{ t: 'plain', v: value }, encrypted]) {
      await expect(fetchAccountEncryptionProjectTrustMigrationCandidates({ storage: encryptedStorage,
        request: async () => Response.json({ rows: [{ project: { ...project, serverId: 'other' }, revision: 4, content }] }),
      })).rejects.toThrow();
    }
  });

  it('converts setup and Workflow approvals for the same Project independently in both directions', async () => {
    const path = '.happier/workflows/private-build.yaml';
    const workflow = { project, digestsByPath: { [path]: 'a'.repeat(64) },
      earlierDigestsByPath: { [path]: ['b'.repeat(64)] } };
    const candidates = await fetchAccountEncryptionProjectTrustMigrationCandidates({ storage: plainStorage,
      request: async () => Response.json({ rows: [
        { project, revision: 4, content: { t: 'plain', v: value } },
        { project, purpose: 'workflows', revision: 2, content: { t: 'plain', v: workflow } },
      ] }),
    });
    expect(candidates).toEqual([{ project, revision: 4, value }, { project, purpose: 'workflows', revision: 2, value: workflow }]);
    const e2ee = buildAccountEncryptionProjectTrustDirective({ candidates, target: { mode: 'e2ee', material, writePolicy, randomBytes } });
    expect(JSON.stringify(e2ee)).not.toContain('.happier/workflows/private-build.yaml');
    expect(e2ee?.items.map(({ content }) => content.t === 'encrypted'
      ? openAccountScopedBlobCiphertext({ kind: 'project_setup_trust', material, ciphertext: content.c })?.value : undefined)).toEqual([value, workflow]);
    const reopened = await fetchAccountEncryptionProjectTrustMigrationCandidates({ storage: encryptedStorage,
      request: async () => Response.json({ rows: e2ee?.items.map(({ expectedRevision, ...item }) => ({ ...item, revision: expectedRevision + 1 })) }),
    });
    expect(buildAccountEncryptionProjectTrustDirective({ candidates: reopened, target: { mode: 'plain' } })).toEqual({ items: [
      { project, expectedRevision: 5, content: { t: 'plain', v: value } },
      { project, purpose: 'workflows', expectedRevision: 3, content: { t: 'plain', v: workflow } },
    ] });
  });
});
