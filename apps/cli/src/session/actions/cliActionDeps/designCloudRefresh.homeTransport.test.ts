import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1, buildAccountDirectoryLinkHttpPathV1 } from '@happier-dev/protocol/auth/accountDirectory';

import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createCliAccountServiceSessionOwner } from '@/auth/accountService/cliAccountServiceSession';
import { HOME_CARRIER_ADMISSION_HEADER, openHomeCarrierAdmission } from '@/utils/proxy/homeCarrierAdmission';
import { refreshCliDesignCloudPublication } from './designCloudRefresh';

const tokenFor = (subject: string) => `e30.${Buffer.from(JSON.stringify({ sub: subject })).toString('base64url')}.signature`;

it('uses the requester Home carrier for the Design Directory link', async () => {
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-design-home-carrier-'));
  onTestFinished(() => rm(happyHomeDir, { recursive: true, force: true }));
  const homeUrl = 'http://127.0.0.1:49163';
  const endpoint = 'https://directory.example.test';
  const accountId = 'directory-requester';
  const serverIdentityId = 'srv_design_carrier_directory';
  const token = tokenFor('home-requester');
  const directoryToken = tokenFor(accountId);
  const session = createCliAccountServiceSessionOwner({ happyHomeDir });
  const service = await session.selectService({ endpoint, canonicalServerUrl: endpoint, serverIdentityId,
    advertisedMethods: { keyLoginAvailable: true, oauthProviderIds: [], preferredProvisionProviderId: null } });
  await session.replaceCredential({ service, credential: { token: directoryToken, refreshCredential: 'fixture-directory-refresh' } });
  const admission = openHomeCarrierAdmission(homeUrl);
  const calls: string[] = [];
  let linkedAccountId = accountId;
  const fetchBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const request = new Request(url, init);
    calls.push(request.url);
    if (request.url === homeUrl + buildAccountDirectoryLinkHttpPathV1(serverIdentityId)) {
      expect(request.headers.get('authorization')).toBe(`Bearer ${token}`);
      return admission.admits(request.headers.get(HOME_CARRIER_ADMISSION_HEADER) ?? undefined)
        ? Response.json({ v: 1, issuerSubjectId: linkedAccountId })
        : Response.json({ error: 'home_carrier_admission_required' }, { status: 403 });
    }
    expect(request.url).toBe(endpoint + ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1);
    expect(request.headers.get('authorization')).toBe(`Bearer ${directoryToken}`);
    expect(request.headers.has(HOME_CARRIER_ADMISSION_HEADER)).toBe(false);
    return Response.json({ v: 1, accountId, encryptionMode: 'plain', displayName: null, avatar: null,
      linkedAuthenticationMethods: [] });
  });
  try {
    const store = createAccountArtifactStore({ credentials: { token, encryption: null },
      getAccountEncryptionMode: async () => 'plain' });
    const refresh = () => refreshCliDesignCloudPublication({
      artifactId: 'design-artifact', shareId: 'design-share', happyHomeDir, store,
      destination: { accountId, endpoint, serverIdentityId },
      requester: { accountId: 'home-requester', homeId: 'srv_design_carrier_home', endpoint: homeUrl, token },
    });
    const linkUrl = homeUrl + buildAccountDirectoryLinkHttpPathV1(serverIdentityId);
    await expect(refresh()).rejects.toMatchObject({ errorCode: 'artifact_encryption_material_unavailable' });
    expect(calls).toEqual([linkUrl, endpoint + ACCOUNT_DIRECTORY_ME_HTTP_PATH_V1]);

    calls.length = 0;
    linkedAccountId = 'another-directory-account';
    await expect(refresh()).rejects.toMatchObject({ errorCode: 'directory_identity_not_linked' });
    expect(calls).toEqual([linkUrl]);
  } finally {
    fetchBoundary.mockRestore();
    admission.close();
  }
});
