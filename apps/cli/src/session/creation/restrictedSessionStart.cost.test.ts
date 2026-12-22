import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { AUTHORING_MEMORY_ROUTE_V1 } from '@happier-dev/protocol/account/authoringMemory';
import { PROFILE_ROWS_ROUTE_V1, ProfileRecordV1Schema, ProfileRowsListResponseV1Schema, sealProfileRecordContentV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1, ProfileTransferRowReadResponseV1Schema } from '@happier-dev/protocol/profiles/profileTransferV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { SavedSecretResourceMaterialsResponseV1Schema, sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { prepareRestrictedSessionStart } from './restrictedSessionStart';

afterEach(() => vi.restoreAllMocks());

it('pins all selected Profile secret revisions with one exact requester Home read', async () => {
  const serverHttpBaseUrl = 'https://requester-profile-cost.test';
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`, encryption: null };
  const profileId = 'restricted-profile';
  const selections = [
    { name: 'FIRST_TOKEN', resourceId: 'first-resource', revision: 3 },
    { name: 'SECOND_TOKEN', resourceId: 'second-resource', revision: 9 },
  ].map(item => ({ ...item, ref: formatSharedSavedSecretRefV1(item.resourceId) }));
  const profile = ProfileRecordV1Schema.parse({ v: 1, id: profileId, enabled: true, promptStack: [],
    secretBindings: Object.fromEntries(selections.map(({ name, ref }) => [name, ref])),
    definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: profileId,
      name: 'Restricted fixture', createdAt: 1, updatedAt: 2,
      envVarRequirements: selections.map(({ name }) => ({ name, required: true })) } },
  });
  const content = sealProfileRecordContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain' }),
    mode: 'plain', material: null, record: profile });
  const transferControl = ProfileTransferRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
    content: { t: 'plain', v: { v: 1, phase: 'active', sourceSettingsVersion: 7, migratedLogicalRevision: 7,
      inventory: [{ kind: 'account_row', id: profileId, revision: 4 }] } },
  });
  const rows = ProfileRowsListResponseV1Schema.parse({ status: 'listed', rows: [{ id: profileId, revision: 4, content }],
    nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 5, transferControl });
  const materials = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: selections.map(({ resourceId, ref, revision }) => ({
    resourceId, encryptionMode: 'plain', recipientEnvelope: null,
    entry: { ref, source: 'shared_resource', relationship: 'recipient', ownerAccountId: 'other-owner', name: resourceId,
      kind: 'token', revision, materialStatus: 'ready',
      capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
    storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
      content: { v: 1, name: resourceId, kind: 'token', value: `synthetic-value:${resourceId}` } }),
  })) });
  const materialRequests: string[][] = [];
  let removedResourceId: string | null = null;
  vi.spyOn(axios, 'get').mockImplementation(async (input, config) => {
    const url = new URL(String(input));
    expect(url.origin).toBe(serverHttpBaseUrl);
    expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    if (url.pathname === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
    if (url.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (url.pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (url.pathname === `${AUTHORING_MEMORY_ROUTE_V1}/lastUsedProfile`) return { status: 200, data: { status: 'absent' } };
    if (url.pathname === `${PROFILE_ROWS_ROUTE_V1}/reference-guard`) return { status: 200, data: { status: 'ready', revision: 5 } };
    if (url.pathname === '/v1/artifacts') return { status: 200, data: artifactListResponse(url.toString(), []) };
    if (url.pathname === PROFILE_TRANSFER_ROUTE_V1) return { status: 200, data: transferControl };
    if (url.pathname === PROFILE_ROWS_ROUTE_V1) return { status: 200, data: rows };
    if (url.pathname === '/v1/account/saved-secrets/resources/materials') {
      const params: unknown = config?.params;
      const selected = params && typeof params === 'object' && 'resourceIds' in params ? params.resourceIds : null;
      if (!Array.isArray(selected) || !selected.every((id: unknown): id is string => typeof id === 'string')) {
        throw new Error('Expected only the selected Saved Secret IDs');
      }
      materialRequests.push([...selected].sort());
      return { status: 200, data: { resources: materials.resources.filter(row => 'resourceId' in row
        && selected.includes(row.resourceId) && row.resourceId !== removedResourceId) } };
    }
    throw new Error(`Unexpected requester Home read: ${url.pathname}`);
  });
  const prepare = () => prepareRestrictedSessionStart({ credentials, serverHttpBaseUrl,
    spawnInput: { profileId }, isCurrent: async () => true });
  const prepared = await prepare();
  expect(prepared).toMatchObject({ ok: true, secretReferenceOverlay: { v: 1,
    bindings: Object.fromEntries(selections.map(({ name, ref, revision }) => [name, { ref, revision }])) } });
  expect(JSON.stringify(prepared)).not.toContain('synthetic-value:');
  removedResourceId = 'second-resource';
  await expect(prepare()).resolves.toMatchObject({ ok: false, errorCode: 'saved_secret_unavailable',
    effectAttempted: false, details: { name: 'SECOND_TOKEN', reason: 'unavailable' } });
  expect(materialRequests).toEqual([['first-resource', 'second-resource'], ['first-resource', 'second-resource']]);
});
