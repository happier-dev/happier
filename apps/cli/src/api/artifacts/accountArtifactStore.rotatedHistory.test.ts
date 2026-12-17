import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { createTwiceReplacedRecoveryAccount } from '@/testkit/auth/rotatedRecoveryAccount';
import { readCarrierMutation } from './accountArtifactStore.testkit';

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_API_TOKEN']);
afterEach(() => { env.restore(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.resetModules(); });

const origin = 'https://rotated-home.test';
const homeId = 'srv_12345678901234567890123456789012';
const accountId = 'rotated-owner';
const token = (sid: string) => `e30.${Buffer.from(JSON.stringify({ sub: accountId, sid,
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.sig`;
const request = Object.assign(new Error('artifact request reached'), { code: 'test_artifact_request' });
const created = Object.assign(new Error('artifact create posted'), { code: 'test_artifact_created' });
const subjects = [{ kind: 'platformTarget', environmentId: 'env-api', targetLinkId: 'link-api' },
  { kind: 'platformTarget', environmentId: 'env-worker', targetLinkId: 'link-worker' }] as const;
const resolvedNotice = { accountId, source: { kind: 'plugin', pluginId: 'happier.triage', itemId: 'item-1' },
  title: 'Service recovered', type: 'decision', resolved: true } as const;
const openNotice = { ...resolvedNotice, source: { ...resolvedNotice.source, itemId: 'item-2' }, title: 'Service down', resolved: false } as const;

/** A terminal re-paired after the replacements, with real enrollment persistence, against one Home boundary. */
async function pairedHome(home: string) {
  env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: origin, HAPPIER_API_TOKEN: undefined });
  vi.resetModules();
  const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
  const { default: axios } = await import('axios');
  const { persistTerminalEnrollmentCredential } = await import('@/auth/persistTerminalEnrollmentCredential');
  const { readStoredCredentialsForServerId } = await import('@/persistence');
  const { configuration } = await import('@/configuration');
  const { createAccountArtifactStore } = await import('./accountArtifactStore');

  const boundary = {
    servedHome: homeId,
    historyStatus: 200,
    historyReads: 0,
    artifactIds: [] as string[][],
    /** Artifact row reads answer from here; unset ids throw the request sentinel. */
    rowReads: null as null | ((artifactId: string) => { status: number; data: unknown }),
    createdIds: [] as string[],
  };
  vi.stubGlobal('fetch', vi.fn(async (input: Parameters<typeof fetch>[0]) => {
    expect(new URL(String(input)).pathname).toBe('/v1/features/authenticated');
    return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: boundary.servedHome } } });
  }));
  vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
    const { pathname } = new URL(url);
    if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: account.currentness };
    if (pathname === '/v1/artifacts' && boundary.rowReads) return { status: 200, data: artifactListResponse(url, []) };
    const artifactId = pathname.split('/').at(-1)!;
    boundary.artifactIds.push([artifactId]);
    if (boundary.rowReads) return boundary.rowReads(artifactId);
    throw request;
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url: string, body: unknown) => {
    const { pathname } = new URL(url);
    if (pathname === ACCOUNT_RECOVERY_HISTORY_PATH_V1) {
      boundary.historyReads += 1;
      if (boundary.historyStatus !== 200 || (body as { homeId?: string }).homeId !== homeId) return { status: 404, data: {} };
      return { status: 200, data: account.history };
    }
    if (boundary.rowReads && pathname.startsWith('/v1/artifacts')) {
      boundary.createdIds.push(String(readCarrierMutation(body).id));
      throw created;
    }
    const ids = (body as { artifactIds?: string[] }).artifactIds;
    if (ids) boundary.artifactIds.push(ids);
    throw request;
  });

  await persistTerminalEnrollmentCredential({ token: token('paired'), runtimeOrigin: origin,
    opened: { type: 'rotatedContent', contentRoot: account.contentRoot, recoveryLocator: account.locator, authenticated: true } });
  const restored = await readStoredCredentialsForServerId(configuration.activeServerId);
  expect(restored?.encryption?.type).toBe('rotatedContent');
  const store = (credentials: NonNullable<typeof restored>) => createAccountArtifactStore({
    credentials, serverIdentityId: homeId, getAccountEncryptionMode: async () => 'e2ee' });
  return { account, boundary, restored: restored!, store,
    originalStore: store({ token: token('original'), encryption: { type: 'legacy', secret: account.original } }),
    pairedStore: store(restored!) };
}

describe('accountArtifactStore private source ids through the Home recovery history', () => {
  it('reaches the original Artifacts from a re-paired terminal after two replacements, with one history read per operation', async () => {
    await withTempDir('rotated-source-ids-', async home => {
      const { boundary, restored, store, originalStore, pairedStore } = await pairedHome(home);

      // Each operation derives its ids once; the original custody needs no history.
      const ids = async (target: ReturnType<typeof store>) => {
        boundary.artifactIds.length = 0;
        const sourceId = await target.resolvePrivateSourceId('approval-occurrence');
        await expect(target.writeNotice(resolvedNotice)).rejects.toBe(request);
        await target.readOpenServiceHealthNoticeKeys({ accountId, subjects: [...subjects] });
        return { sourceId, requests: boundary.artifactIds.map(batch => [...batch]) };
      };
      const before = await ids(originalStore);
      expect(boundary.historyReads).toBe(0);
      expect(before.requests.at(-1)).toHaveLength(2);
      await expect(ids(pairedStore)).resolves.toEqual(before);
      expect(boundary.historyReads).toBe(3);

      // No authorized original history: the typed cause, and no Artifact request.
      const refusals: Array<[string, () => void, typeof restored]> = [
        ['missing history', () => { boundary.historyStatus = 404; }, restored],
        ['another Home', () => { boundary.historyStatus = 200; boundary.servedHome = 'srv_00000000000000000000000000000000'; }, restored],
        ['an API token', () => { boundary.servedHome = homeId; }, Object.defineProperty({ ...restored }, 'credentialProvenance', { value: 'api_token' })],
      ];
      for (const [, arrange, credentials] of refusals) {
        arrange();
        boundary.artifactIds.length = 0;
        await expect(store(credentials).writeNotice(resolvedNotice)).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
        expect(boundary.artifactIds).toEqual([]);
      }
      expect(boundary.historyReads).toBe(5);
    });
  });

  it('creates an absent notice under the original id after a creation conflict, on one history read', async () => {
    await withTempDir('rotated-notice-create-', async home => {
      const { boundary, originalStore, pairedStore } = await pairedHome(home);
      await expect(originalStore.writeNotice(openNotice)).rejects.toBe(request);
      const [[originalId]] = boundary.artifactIds;

      // Absent when the operation reads it, present when creation checks it once, then absent again.
      const reads = new Map<string, number>();
      boundary.rowReads = artifactId => {
        const read = (reads.get(artifactId) ?? 0) + 1;
        reads.set(artifactId, read);
        return read === 2
          ? { status: 200, data: { id: artifactId, header: 'sealed', body: 'sealed', dataEncryptionKey: 'sealed',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, publicAudience: 'none',
            ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee' } }
          : { status: 404, data: {} };
      };
      boundary.artifactIds.length = 0;
      await expect(pairedStore.writeNotice(openNotice)).rejects.toBe(created);
      expect(reads.get(originalId!)).toBe(4);
      expect(new Set(boundary.artifactIds.flat())).toEqual(new Set([originalId]));
      expect(boundary.createdIds).toEqual([originalId]);
      expect(boundary.historyReads).toBe(1);
    });
  });
});
