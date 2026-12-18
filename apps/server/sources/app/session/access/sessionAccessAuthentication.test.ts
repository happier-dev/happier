import { describe, expect, it } from 'vitest';

import { readSessionAccessAuthenticationFromRequest } from './sessionAccessAuthentication';

const person = { authAuthority: 'present_user', authTokenLegacy: false, authTokenEpoch: 0 } as const;

describe('Session access presence', () => {
    it('treats the person own app or CLI login as present and every other caller as not present', () => {
        const present = (request: Parameters<typeof readSessionAccessAuthenticationFromRequest>[0]) =>
            readSessionAccessAuthenticationFromRequest(request).verifiedPresentAccountCredential === true;
        expect(present({ ...person, authTokenKind: 'account' })).toBe(true);
        expect(present({ ...person, authTokenKind: 'terminal' })).toBe(true);
        // An agent or plugin call through the same CLI login carries the automation ceiling.
        expect(present({ ...person, authTokenKind: 'terminal', authAuthority: 'account_automation' })).toBe(false);
        expect(present({ ...person, authTokenKind: 'api_token', authAuthority: 'account_automation' })).toBe(false);
        expect(present({ ...person, authTokenKind: 'terminal', authTokenLegacy: true })).toBe(false);
    });
});
