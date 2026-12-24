import { describe, expect, it } from 'vitest';

import { presentDirectDeliveryDisclosure } from './directDeliveryDisclosure';

describe('who can read a sign-in delivered to the selected computer', () => {
    it('only its owner, once separate users are observed effective', () => {
        expect(presentDirectDeliveryDisclosure({ platform: 'linux', isolationPolicy: { enabled: true, memberProvisioning: 'linuxUsersV1' },
            isolation: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' } })).toBe('owner');
    });

    it('also the others who use it: one shared agent user, separate users not effective yet, or no known target', () => {
        expect(presentDirectDeliveryDisclosure({ platform: 'linux', isolationPolicy: { enabled: true },
            isolation: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' } })).toBe('owner_and_others');
        expect(presentDirectDeliveryDisclosure({ platform: 'linux', isolationPolicy: { enabled: true, memberProvisioning: 'linuxUsersV1' },
            isolation: { kind: 'applying', phase: 'account' } })).toBe('owner_and_others');
        expect(presentDirectDeliveryDisclosure(null)).toBe('owner_and_others');
    });
});
