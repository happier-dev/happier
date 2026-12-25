import { afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';

import { commitActiveAcpCatalog, commitActiveSavedSecretCatalog, getActiveAccountSettingsSnapshotLifetimeToken, resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { observeOwnAgentsKeptElsewhere } from './renewKeptWorkflowAccounts';

afterEach(resetActiveAccountSettingsSnapshotForTests);

it("renews the schedules on other computers once an own Agent or its saved key changed, not for reading them again", () => {
  const scopeKey = 'own-agents-kept-elsewhere';
  const publish = ({ updatedAt = 1, revision = 1, catalogRevision = 1 }) => {
    const target = { scopeKey, lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken() };
    expect(commitActiveAcpCatalog({ ...target, catalog: { status: 'ready', revision: catalogRevision, record: AcpCatalogRecordV1Schema.parse({ v: 1,
      definitions: [{ id: 'mine', name: 'mine', title: 'Mine', launch: { kind: 'command', command: '/mine' }, createdAt: 1, updatedAt }] }) } })).toBe(true);
    expect(commitActiveSavedSecretCatalog({ ...target, state: 'ready', resources: [{ resourceId: 'key', ownerAccountId: 'owner', displayName: 'Key', kind: 'apiKey',
      revision, encryptionMode: 'plain', materialStatus: 'ready', storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'key', mode: 'plain',
        content: { v: 1, name: 'Key', kind: 'apiKey', value: `value-${revision}` } }) }] })).toBe(true);
  };
  const base = { source: 'network' as const, settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey };
  setActiveAccountSettingsSnapshot(base);
  const renew = vi.fn();
  const stop = observeOwnAgentsKeptElsewhere(renew);
  publish({});
  setActiveAccountSettingsSnapshot({ ...base, settingsVersion: 2, settings: accountSettingsParse({ analyticsOptOut: true }) });
  publish({});
  expect(renew).not.toHaveBeenCalled();
  publish({ revision: 2 });
  expect(renew).toHaveBeenCalledTimes(1);
  publish({ revision: 2, updatedAt: 2, catalogRevision: 2 });
  expect(renew).toHaveBeenCalledTimes(2);
  stop();
  publish({ revision: 3, updatedAt: 2, catalogRevision: 2 });
  expect(renew).toHaveBeenCalledTimes(2);
});
