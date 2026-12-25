import { expect, it } from 'vitest';
import { AccountSettingsSchema, DEFAULT_PROVIDER_SETTINGS_V1, ProviderConnectionIdSchema, sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol';
import { splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { withdrawSavedSecretCatalogInSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createSavedSecretMaterializerFromSnapshotV1 } from './savedSecretCatalog';
import { createInvocationSavedSecretOperationContextV1 } from './savedSecretOperationContext';

const ref = 'happier:shared-secret:v1:provider-key';
const token = 'synthetic-operation-token';

function sourceSnapshot(version: number): ActiveAccountSettingsSnapshot {
  const resourceDataKey = new Uint8Array(32).fill(version);
  return {
    source: 'network', settings: AccountSettingsSchema.parse({}), settingsVersion: version,
    loadedAtMs: version, scopeKey: resolveAccountSettingsScopeKeyForToken(token), settingsSecretsReadKeys: [],
    savedSecretCatalogState: 'ready', savedSecretResources: [{
      resourceId: 'provider-key', ownerAccountId: 'owner', relationship: 'owner', displayName: 'Provider key',
      kind: 'apiKey', revision: version, encryptionMode: 'e2ee', materialStatus: 'ready', resourceDataKey,
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'provider-key', mode: 'e2ee', resourceDataKey,
        content: { v: 1, name: 'Provider key', kind: 'apiKey', value: 'synthetic-test-material' },
        randomBytes: length => new Uint8Array(length).fill(7) }),
    }],
  };
}

it.each(['initial', 'source-rebase', 'settings-replacement'] as const)(
  'keeps separate invocation readers usable when another holder refreshes (%s)', async entry => {
    let source = sourceSnapshot(1);
    const createContext = () => createInvocationSavedSecretOperationContextV1({
      snapshot: source, credentials: { token, encryption: null }, serverHttpBaseUrl: 'https://home.test',
      readSourceSnapshot: () => source, isCurrent: async () => true,
    });
    const first = createContext();
    const second = createContext();
    if (entry !== 'initial') {
      const next = sourceSnapshot(2);
      if (entry === 'source-rebase') source = next;
      else {
        await first.replaceAccountSettings(next);
        await second.replaceAccountSettings(next);
      }
    }
    const firstSnapshot = first.readSnapshot()!;
    const secondSnapshot = second.readSnapshot()!;
    const firstReader = createSavedSecretMaterializerFromSnapshotV1(firstSnapshot, { operationContext: first });
    const secondReader = createSavedSecretMaterializerFromSnapshotV1(secondSnapshot, { operationContext: second });
    expect(firstReader.resolveContent(ref).status).toBe('ready');
    expect(secondReader.resolveContent(ref).status).toBe('ready');
    first.withdrawCatalog();
    expect(firstReader.resolveContent(ref).status).toBe('temporarily_unavailable');
    expect(secondReader.resolveContent(ref).status).toBe('ready');
    expect(createSavedSecretMaterializerFromSnapshotV1(source).resolveContent(ref).status).toBe('ready');
    // Retiring the source must likewise leave the independent invocation usable.
    withdrawSavedSecretCatalogInSnapshot(source);
    expect(secondReader.resolveContent(ref).status).toBe('ready');
    second.withdrawCatalog();
    expect(secondReader.resolveContent(ref).status).toBe('temporarily_unavailable');
  },
);

it('loads the admitted Account Settings on the first dependent effect and retires them with the turn', async () => {
  const snapshot = sourceSnapshot(1);
  let reads = 0;
  const context = createInvocationSavedSecretOperationContextV1({
    snapshot: null, credentials: { token, encryption: null }, serverHttpBaseUrl: 'https://home.test',
    isCurrent: async () => true,
    async loadSettingsSnapshot() { reads++; return snapshot; },
  });
  expect(await context.isCurrent()).toBe(true);
  expect(reads).toBe(0);
  await Promise.all([context.prepareSettings?.(), context.prepareSettings?.()]);
  expect(context.readSnapshot()?.scopeKey).toBe(snapshot.scopeKey);
  expect(reads).toBe(1);

  context.withdrawCatalog();
  expect(await context.isCurrent()).toBe(false);
  await expect(context.prepareSettings?.()).rejects.toMatchObject({ name: expect.any(String) });
  expect(reads).toBe(1);
});

it.each([
  ['their own Machine keeps', 'guest', 1],
  ["another person's Machine leaves out", 'owner', 0],
] as const)('%s a Provider that is on for all of the requester\'s Machines', async (_name, custodianAccountId, expected) => {
  const catalog = { status: 'ready' as const, revision: 1, catalog: { ...splitProviderSettingsV1(DEFAULT_PROVIDER_SETTINGS_V1).catalog,
    accountGrants: [{ v: 1 as const, connectionId: ProviderConnectionIdSchema.parse('pc_mine'), connectionSecurityFingerprint: 'fingerprint', confirmedAt: 1 }] } };
  const context = createInvocationSavedSecretOperationContextV1({
    snapshot: { ...sourceSnapshot(1), providerConnectionsCatalog: catalog }, credentials: { token, encryption: null },
    serverHttpBaseUrl: 'https://home.test', isCurrent: async () => true,
    machineAdmission: { actorAccountId: 'guest', custodianAccountId, role: 'use' },
  });
  const grants = () => {
    const current = context.readSnapshot()?.providerConnectionsCatalog;
    return current?.status === 'ready' ? current.catalog.accountGrants.length : null;
  };
  expect(grants()).toBe(expected);
  await context.commitProviderConnectionsCatalog({ expectedSettingsVersion: 1, catalog: { ...catalog, revision: 2 } });
  expect(grants()).toBe(expected);
  await context.replaceAccountSettings({ ...sourceSnapshot(2), providerConnectionsCatalog: { ...catalog, revision: 3 } });
  expect(grants()).toBe(expected);
});
