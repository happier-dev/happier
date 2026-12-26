import { describe, expect, it, vi } from 'vitest';

import { disconnectConnectedServiceProfile, type DisconnectConnectedServiceProfileApi } from './disconnectConnectedServiceProfile';

function createApi(overrides: Partial<Record<keyof DisconnectConnectedServiceProfileApi, unknown>> = {}) {
  return {
    getAccountEncryptionMode: vi.fn(async () => 'e2ee'),
    getConnectedServiceCredentialPlain: vi.fn().mockResolvedValueOnce({ revisionSemantics: 'revisioned', credentialRevision: 'plain-rev' }).mockResolvedValue(null),
    getConnectedServiceCredentialSealed: vi.fn().mockResolvedValueOnce({ revisionSemantics: 'revisioned', credentialRevision: 'sealed-rev' }).mockResolvedValue(null),
    listConnectedServiceProfiles: vi.fn(async () => ({ serviceId: 'claude-subscription', profiles: [] })),
    deleteConnectedServiceCredential: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as DisconnectConnectedServiceProfileApi & {
    deleteConnectedServiceCredential: ReturnType<typeof vi.fn>;
  };
}

describe('disconnectConnectedServiceProfile', () => {
  it('removes an e2ee profile using its current sealed revision', async () => {
    const api = createApi();

    await expect(disconnectConnectedServiceProfile({ api, serviceId: 'claude-subscription', profileId: 'Claude2' })).resolves.toBe('removed');

    expect(api.deleteConnectedServiceCredential).toHaveBeenCalledWith({
      serviceId: 'claude-subscription',
      profileId: 'Claude2',
      mode: 'e2ee',
      expectedCredentialRevision: 'sealed-rev',
    });
  });

  it('uses the plain credential revision and pool cleanup for plain accounts', async () => {
    const api = createApi({ getAccountEncryptionMode: vi.fn(async () => 'plain') });

    await disconnectConnectedServiceProfile({ api, serviceId: 'claude-subscription', profileId: 'Claude2', cleanupGroupReferences: true });

    expect(api.deleteConnectedServiceCredential).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'plain',
      expectedCredentialRevision: 'plain-rev',
      cleanupGroupReferences: true,
    }));
  });

  it('reports a profile with no stored credential without deleting anything', async () => {
    const api = createApi({ getConnectedServiceCredentialSealed: vi.fn(async () => null) });

    await expect(disconnectConnectedServiceProfile({ api, serviceId: 'claude-subscription', profileId: 'gone' })).resolves.toBe('not_found');
    expect(api.deleteConnectedServiceCredential).not.toHaveBeenCalled();
  });

  it('refuses to report an existing profile as missing when its credential cannot be read', async () => {
    const api = createApi({
      getConnectedServiceCredentialSealed: vi.fn(async () => null),
      listConnectedServiceProfiles: vi.fn(async () => ({ serviceId: 'claude-subscription', profiles: [{ profileId: 'Claude2', status: 'needs_reauth' }] })),
    });

    await expect(disconnectConnectedServiceProfile({ api, serviceId: 'claude-subscription', profileId: 'Claude2' })).rejects.toThrow('cannot remove safely');
    expect(api.deleteConnectedServiceCredential).not.toHaveBeenCalled();
  });

  it('does not report success when the credential is still stored after the delete', async () => {
    const api = createApi({
      getConnectedServiceCredentialSealed: vi.fn(async () => ({ revisionSemantics: 'revisioned', credentialRevision: 'sealed-rev' })),
    });

    await expect(disconnectConnectedServiceProfile({ api, serviceId: 'claude-subscription', profileId: 'Claude2' })).rejects.toThrow('still stored');
  });

  it('refuses to remove through a server that cannot guard the revision', async () => {
    const api = createApi({ getConnectedServiceCredentialSealed: vi.fn(async () => ({ revisionSemantics: 'legacy_unfenced', credentialRevision: null })) });

    await expect(disconnectConnectedServiceProfile({ api, serviceId: 'claude-subscription', profileId: 'Claude2' })).rejects.toThrow('Server update required');
    expect(api.deleteConnectedServiceCredential).not.toHaveBeenCalled();
  });

  it('refuses to act while the account encryption mode is unknown', async () => {
    const api = createApi({ getAccountEncryptionMode: vi.fn(async () => 'unknown') });

    await expect(disconnectConnectedServiceProfile({ api, serviceId: 'claude-subscription', profileId: 'Claude2' })).rejects.toThrow('encryption mode is unknown');
  });
});
