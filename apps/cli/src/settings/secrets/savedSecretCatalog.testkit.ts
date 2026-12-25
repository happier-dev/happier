import axios from 'axios';
import { vi } from 'vitest';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';

import * as persistence from '@/persistence';
import { setActiveAccountSettingsSnapshot, type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

import {
  createSavedSecretMaterializerV1,
  type SavedSecretCatalogResourceInputV1,
  type SavedSecretCatalogState,
  type SavedSecretMaterializerV1,
} from './savedSecretCatalog';

/**
 * One key as the Home delivers it, a person's own or somebody else's: the reference Settings hold,
 * its row in the opened catalog, and the Home's answer to `GET /v1/account/saved-secrets/resources/materials`.
 */
export function homeSavedSecretFixture(input: Readonly<{
  resourceId: string;
  value: string;
  name?: string;
  relationship?: 'owner' | 'recipient';
  ownerAccountId?: string;
  revision?: number;
}>) {
  const { resourceId, value, name = 'Voice API key', relationship = 'owner', ownerAccountId = 'owner-account', revision = 1 } = input;
  const ref = formatSharedSavedSecretRefV1(resourceId);
  const own = relationship === 'owner';
  const capabilities = { use: true, rename: own, rotate: own, manageAccess: own, delete: own };
  const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
    content: { v: 1, name, kind: 'apiKey', value } });
  const resource: SavedSecretCatalogResourceInputV1 = { resourceId, relationship, ownerAccountId, capabilities,
    displayName: name, kind: 'apiKey', encryptionMode: 'plain', revision, storedContent, materialStatus: 'ready' };
  return { ref, resource, materials: { resources: [{ resourceId, encryptionMode: 'plain' as const, recipientEnvelope: null,
    entry: { ref, source: 'shared_resource' as const, relationship, name, kind: 'apiKey' as const, ownerAccountId, revision,
      materialStatus: 'ready' as const, capabilities },
    storedContent }] } };
}

/**
 * Signs this computer in and lets its Home deliver these keys, so an operation reads them as it does in the product.
 * `snapshot` is the Account's published settings; its scope must be the one of `token`.
 */
export function publishHomeSavedSecrets(input: Readonly<{
  token: string; snapshot: ActiveAccountSettingsSnapshot; secrets: readonly ReturnType<typeof homeSavedSecretFixture>[];
}>): void {
  vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue({ token: input.token, encryption: null });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/saved-secrets/resources/materials') {
      return { status: 200, data: { resources: input.secrets.flatMap(secret => secret.materials.resources) } };
    }
    throw new Error(`Unexpected Home path: ${path}`);
  });
  setActiveAccountSettingsSnapshot(input.snapshot);
}

/** Complete in-memory catalog fixture; production callers supply admitted material. */
export function withSavedSecretMaterializer<const T extends Readonly<{
  accountSettings?: unknown;
  savedSecretResources?: readonly SavedSecretCatalogResourceInputV1[];
  savedSecretCatalogState?: SavedSecretCatalogState;
  settingsSecretsReadKeys?: readonly (Uint8Array | null | undefined)[];
  savedSecretMaterializer?: SavedSecretMaterializerV1;
  isCurrent?: () => boolean;
}>>(input: T): Omit<T, 'savedSecretMaterializer'> & Readonly<{ savedSecretMaterializer: SavedSecretMaterializerV1 }> {
  return { ...input, savedSecretMaterializer: input.savedSecretMaterializer ?? createSavedSecretMaterializerV1({
    accountSettings: input.accountSettings ?? {},
    settingsSecretsReadKeys: input.settingsSecretsReadKeys?.filter((key): key is Uint8Array => key instanceof Uint8Array) ?? [],
    resources: input.savedSecretResources ?? [],
    resourceCatalogState: input.savedSecretCatalogState ?? 'ready',
    ...(input.isCurrent ? { isCurrent: input.isCurrent } : {}),
  }) };
}
