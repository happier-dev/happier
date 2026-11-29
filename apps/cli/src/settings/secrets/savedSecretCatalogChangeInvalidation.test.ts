import { describe, expect, it } from 'vitest';
import { buildAccountIdentitiesChangeV1, buildConnectedServicesAccountChangeV1 } from '@happier-dev/protocol/changes';

import { readSavedSecretCatalogInvalidation } from './savedSecretCatalogChangeInvalidation';

describe('readSavedSecretCatalogInvalidation', () => {
  it('refreshes only the addressed Saved Secret resources for an exact change page', () => {
    const first = { kind: 'savedSecretResource', entityId: 'resource-a' };
    const second = { kind: 'savedSecretResource', entityId: 'resource-b' };
    expect(readSavedSecretCatalogInvalidation([first, second, first])).toEqual({
      resourceIds: ['resource-a', 'resource-b'],
    });
  });

  it.each([
    [{ kind: 'account', entityId: 'teams' }],
    [{ kind: 'account', entityId: 'self', hint: { accountEncryptionTransitionId: 'transition-a' } }],
    [buildAccountIdentitiesChangeV1()],
    [{ kind: 'account', entityId: 'self', hint: { linkedProviders: true } }],
  ])('refreshes for material or Team/Group authorization changes', (change) => {
    expect(readSavedSecretCatalogInvalidation([{ kind: 'savedSecretResource', entityId: 'resource-a' }, change])).toEqual({});
  });

  it('refreshes for service-scoped, broad, and retained connected-service changes', () => {
    const service = { pluginId: 'happier.voice.openai', localId: 'openai' };
    for (const change of [
      buildConnectedServicesAccountChangeV1(service),
      buildConnectedServicesAccountChangeV1(),
      { kind: 'account', entityId: 'self', hint: { connectedServices: true } },
    ]) {
      expect(readSavedSecretCatalogInvalidation([change])).toEqual({});
    }
  });

  it('does not turn an unrelated live change into a material refresh', () => {
    expect(readSavedSecretCatalogInvalidation([
      { kind: 'machine', entityId: 'machine-a' },
    ])).toBeNull();
    expect(readSavedSecretCatalogInvalidation([
      { kind: 'account', entityId: 'self', hint: { settingsVersion: 8 } },
    ])).toBeNull();
  });
});
