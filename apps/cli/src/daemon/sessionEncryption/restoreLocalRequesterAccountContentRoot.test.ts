import tweetnacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';
import type { StoredCredentials } from '@/persistence';
import { restoreLocalRequesterAccountContentRoot } from './restoreLocalRequesterAccountContentRoot';

// An API-token Run holds only the bearer it was started with: the token executor opens
// `{ token, encryption: null }`, so no Account content root can ever be added to it.
it('never completes a token bearer without Account key material, even for the Machine custodian', async () => {
  const token: StoredCredentials = { token: 'api-token', encryption: null };
  const readInstalledCredentials = vi.fn(async () => ({ token: 'owner-session', encryption: {
    type: 'dataKey' as const, publicKey: tweetnacl.box.keyPair().publicKey, machineKey: tweetnacl.randomBytes(32),
    contentRoot: tweetnacl.randomBytes(32),
  } }) satisfies StoredCredentials);
  const restored = await restoreLocalRequesterAccountContentRoot({ requester: token, requesterAccountId: 'owner',
    readInstalledCredentials, resolveInstalledAccountId: async () => 'owner' });
  expect(restored).toBe(token);
  expect(readInstalledCredentials).not.toHaveBeenCalled();
});

it('keeps another person’s retained custody when the installed sign-in holds a different key', async () => {
  const guest: StoredCredentials = { token: 'guest', encryption: { type: 'dataKey', publicKey: tweetnacl.box.keyPair().publicKey,
    machineKey: tweetnacl.randomBytes(32) } };
  const restored = await restoreLocalRequesterAccountContentRoot({ requester: guest, requesterAccountId: 'guest',
    readInstalledCredentials: async () => ({ token: 'owner-session', encryption: { type: 'dataKey', publicKey: tweetnacl.box.keyPair().publicKey,
      machineKey: tweetnacl.randomBytes(32), contentRoot: tweetnacl.randomBytes(32) } }),
    resolveInstalledAccountId: async () => 'owner' });
  expect(restored).toBe(guest);
});
