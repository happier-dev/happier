import { describe, expect, it } from 'vitest';

import { describeConnectSheetSavedAccount } from './connectSheetSavedAccount';

// JOURNEYS-A-ACCEPT-3-1204 R4: a saved account's row says what it serves, from the Connected services index.
describe('describeConnectSheetSavedAccount', () => {
    it('says how many agents use a connected account, after its identity', () => {
        expect(describeConnectSheetSavedAccount({ signedOut: false, identityLabel: 'leeroy@example.com', usedByCount: 2 }))
            .toBe('leeroy@example.com · Used by 2 agents');
        expect(describeConnectSheetSavedAccount({ signedOut: false, usedByCount: 1 }))
            .toBe('Used by 1 agent');
    });

    it('omits the use line when nothing uses the account', () => {
        expect(describeConnectSheetSavedAccount({ signedOut: false, identityLabel: 'Fathom Studio', usedByCount: 0 })).toBe('Fathom Studio');
        expect(describeConnectSheetSavedAccount({ signedOut: false, usedByCount: 0 })).toBeUndefined();
    });

    it('asks a signed-out account to sign in again instead', () => {
        expect(describeConnectSheetSavedAccount({ signedOut: true, identityLabel: 'happier-qa-deploy', usedByCount: 3 }))
            .toBe('Sign in again to use it');
    });
});
