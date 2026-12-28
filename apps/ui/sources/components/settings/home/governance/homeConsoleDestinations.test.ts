import { describe, expect, it } from 'vitest';
import { NO_HOME_CAPABILITIES_V1 } from '@happier-dev/protocol/home/governance';

import { isHomeConsoleDestinationAvailable, resolveActiveHomeConsoleDestination, resolveHomeConsoleViewer } from './homeConsoleDestinations';

const owner = {
  viewer: {
    accountId: 'acc_1',
    homeRole: 'owner' as const,
    status: 'active' as const,
  },
  capabilities: {
    ...NO_HOME_CAPABILITIES_V1,
    viewAdministration: true,
    manageAccounts: true,
  },
  setupState: 'owned' as const,
};
const member = {
  viewer: {
    accountId: 'acc_1',
    homeRole: 'member' as const,
    status: 'active' as const,
  },
  capabilities: NO_HOME_CAPABILITIES_V1,
  setupState: 'owned' as const,
};
const ids = (viewer: ReturnType<typeof resolveHomeConsoleViewer>) =>
  viewer.destinations.flat().map((destination) => destination.id);

describe('the Home console viewer', () => {
  it('stands on the last-known answer while the Home has not answered: role and destinations from the first frame', () => {
    const viewer = resolveHomeConsoleViewer({
      answered: false,
      setupRequired: false,
      access: owner,
    });
    expect(viewer.role).toBe('owner');
    expect(ids(viewer)).toEqual(
      expect.arrayContaining(['overview', 'people', 'features', 'data']),
    );
  });

  it('holds the role line and offers only Overview when nothing is known yet', () => {
    const viewer = resolveHomeConsoleViewer({
      answered: false,
      setupRequired: false,
      access: null,
    });
    expect(viewer.role).toBe('pending');
    expect(ids(viewer)).toEqual(['overview']);
  });

  it('offers the member their Activity alongside Overview', () => {
    const viewer = resolveHomeConsoleViewer({
      answered: false,
      setupRequired: false,
      access: member,
    });
    expect(ids(viewer)).toEqual(['overview', 'activity']);
    expect(viewer.role).toBeNull();
  });

  it('removes the destinations the moment a fresh answer withdraws the role', () => {
    const viewer = resolveHomeConsoleViewer({
      answered: true,
      setupRequired: false,
      access: null,
    });
    expect(viewer.role).toBeNull();
    expect(ids(viewer)).toEqual(['overview']);
  });

  it('names an ownerless Home and offers only Overview', () => {
    const viewer = resolveHomeConsoleViewer({
      answered: true,
      setupRequired: true,
      access: owner,
    });
    expect(viewer.role).toBe('noOwner');
    expect(ids(viewer)).toEqual(['overview']);
  });

  it('offers Community reports only where the Home runs the Community Index and the viewer administers it', () => {
    const answered = { answered: true, setupRequired: false } as const;
    expect(ids(resolveHomeConsoleViewer({ ...answered, access: owner }))).not.toContain('community-reports');
    expect(
      ids(resolveHomeConsoleViewer({ ...answered, access: owner, features: { communityIndex: false, paidPlans: false, cloudSwitches: false } })),
    ).not.toContain('community-reports');
    expect(
      ids(resolveHomeConsoleViewer({ ...answered, access: owner, features: { communityIndex: true, paidPlans: false, cloudSwitches: false } })),
    ).toContain('community-reports');
    expect(
      ids(resolveHomeConsoleViewer({ ...answered, access: member, features: { communityIndex: true, paidPlans: false, cloudSwitches: false } })),
    ).toEqual(['overview', 'activity']);
  });

  it.each(['billing', 'economics'] as const)('offers %s only to an owner of a Home that sells a plan or Team seats', (page) => {
    const answered = { answered: true, setupRequired: false } as const;
    const homeOwner = { ...owner, capabilities: { ...owner.capabilities, manageHomeSettings: true } };
    const admin = { ...owner, viewer: { ...owner.viewer, homeRole: 'admin' as const } };
    const selling = { communityIndex: false, paidPlans: true, cloudSwitches: false };
    expect(ids(resolveHomeConsoleViewer({ ...answered, access: homeOwner, features: selling }))).toContain(page);
    // A Home that sells nothing has no money to read; an administrator who is not an owner never reads it.
    expect(
      ids(resolveHomeConsoleViewer({ ...answered, access: homeOwner, features: { ...selling, paidPlans: false } })),
    ).not.toContain(page);
    expect(ids(resolveHomeConsoleViewer({ ...answered, access: homeOwner }))).not.toContain(page);
    expect(ids(resolveHomeConsoleViewer({ ...answered, access: admin, features: selling }))).not.toContain(page);
    expect(isHomeConsoleDestinationAvailable(page, homeOwner, selling)).toBe(true);
    expect(isHomeConsoleDestinationAvailable(page, homeOwner, { ...selling, paidPlans: false })).toBe(false);
  });

  it('offers Cloud computers to owners only, whether or not the Home sells anything', () => {
    const answered = { answered: true, setupRequired: false } as const;
    const homeOwner = { ...owner, capabilities: { ...owner.capabilities, manageHomeSettings: true } };
    expect(ids(resolveHomeConsoleViewer({ ...answered, access: homeOwner }))).toContain('compute');
    expect(ids(resolveHomeConsoleViewer({ ...answered, access: owner }))).not.toContain('compute');
    expect(resolveActiveHomeConsoleDestination('/settings/home/srv/compute/entry-1', 'srv')).toBe('compute');
  });

  it('offers Happier Cloud after Features to administrators of a self-hosted Home, and not on Happier Cloud itself', () => {
    const answered = { answered: true, setupRequired: false } as const;
    const selfHosted = { communityIndex: false, paidPlans: false, cloudSwitches: true };
    const rail = ids(resolveHomeConsoleViewer({ ...answered, access: owner, features: selfHosted }));
    expect(rail.slice(rail.indexOf('features'), rail.indexOf('features') + 2)).toEqual(['features', 'happier-cloud']);
    expect(ids(resolveHomeConsoleViewer({ ...answered, access: owner, features: { ...selfHosted, cloudSwitches: false } })))
      .not.toContain('happier-cloud');
    expect(ids(resolveHomeConsoleViewer({ ...answered, access: member, features: selfHosted }))).toEqual(['overview', 'activity']);
    expect(resolveActiveHomeConsoleDestination('/settings/home/home-a/happier-cloud', 'home-a')).toBe('happier-cloud');
  });

  it.each([
    { paidPlans: false, hasPlanCatalogue: false },
    { paidPlans: false, hasPlanCatalogue: true },
    { paidPlans: true, hasPlanCatalogue: true },
  ])('offers Plans to the owner when a catalogue exists ($paidPlans, $hasPlanCatalogue)', ({ paidPlans, hasPlanCatalogue }) => {
    const answered = { answered: true, setupRequired: false } as const;
    const homeOwner = { ...owner, capabilities: { ...owner.capabilities, manageHomeSettings: true } };
    const admin = { ...owner, viewer: { ...owner.viewer, homeRole: 'admin' as const } };
    const features = { communityIndex: false, cloudSwitches: false, paidPlans, hasPlanCatalogue };
    const offered = ids(resolveHomeConsoleViewer({ ...answered, access: homeOwner, features }));
    expect(offered.includes('plans')).toBe(hasPlanCatalogue);
    expect(ids(resolveHomeConsoleViewer({ ...answered, access: admin, features }))).not.toContain('plans');
  });

  it('places Plans between Billing and Economics, where the Home’s money is read', () => {
    const homeOwner = { ...owner, capabilities: { ...owner.capabilities, manageHomeSettings: true } };
    const selling = { communityIndex: false, paidPlans: true, cloudSwitches: false };
    const rail = ids(resolveHomeConsoleViewer({ answered: true, setupRequired: false, access: homeOwner, features: { ...selling, hasPlanCatalogue: true } }));
    expect(rail.slice(rail.indexOf('billing'), rail.indexOf('economics') + 1)).toEqual(['billing', 'plans', 'economics']);
    expect(resolveActiveHomeConsoleDestination('/settings/home/home-a/plans', 'home-a')).toBe('plans');
  });
});
