import { describe, expect, it } from 'vitest';

import { resolveConnectedServiceGroupMemberByProviderAccountId } from './resolveConnectedServiceGroupMemberByProviderAccountId';

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('resolveConnectedServiceGroupMemberByProviderAccountId parallel lookup cost contract (W34-K)', () => {
  it('resolves 10 group member identities concurrently instead of serially', async () => {
    const memberCount = 10;
    const members = Array.from({ length: memberCount }, (_, index) => ({
      profileId: `profile-${index}`,
    }));

    let inFlight = 0;
    let peakInFlight = 0;
    const gates = Array.from({ length: memberCount }, () => createDeferred<void>());
    let released = false;

    const matched = await resolveConnectedServiceGroupMemberByProviderAccountId({
      providerAccountId: 'acct-7',
      members,
      resolveProviderAccountIdentity: async (profileId) => {
        const index = Number(profileId.split('-')[1]);
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        if (inFlight === memberCount && !released) {
          released = true;
          for (const gate of gates) gate.resolve();
        } else {
          setTimeout(() => gates[index]?.resolve(), 10);
        }
        await gates[index]!.promise;
        inFlight -= 1;
        return {
          providerAccountId: `acct-${index}`,
          providerOrganizationId: `org-${index}`,
        };
      },
    });

    expect(matched).toBe('profile-7');
    // Cost contract: all 10 member identity lookups run concurrently (peak 10 vs serial peak 1).
    expect(peakInFlight).toBe(memberCount);
  });

  it('preserves uniqueness, unreadable-member skipping, and organization-only fail-closed semantics', async () => {
    // Duplicate match must return null.
    await expect(resolveConnectedServiceGroupMemberByProviderAccountId({
      providerAccountId: 'dup-acct',
      members: [{ profileId: 'p1' }, { profileId: 'p2' }],
      resolveProviderAccountIdentity: async () => ({ providerAccountId: 'dup-acct' }),
    })).resolves.toBeNull();

    // When providerAccountId is provided, an unreadable throwing member does not block a unique match.
    await expect(resolveConnectedServiceGroupMemberByProviderAccountId({
      providerAccountId: 'acct-ok',
      members: [{ profileId: 'broken' }, { profileId: 'good' }],
      resolveProviderAccountIdentity: async (profileId) => {
        if (profileId === 'broken') throw new Error('unreadable');
        return { providerAccountId: 'acct-ok' };
      },
    })).resolves.toBe('good');

    // When only providerOrganizationId is supplied, any unreadable/null member fails closed to null.
    await expect(resolveConnectedServiceGroupMemberByProviderAccountId({
      providerOrganizationId: 'org-1',
      members: [{ profileId: 'missing' }, { profileId: 'good' }],
      resolveProviderAccountIdentity: async (profileId) =>
        profileId === 'missing' ? null : { providerAccountId: 'acct-1', providerOrganizationId: 'org-1' },
    })).resolves.toBeNull();
  });
});
