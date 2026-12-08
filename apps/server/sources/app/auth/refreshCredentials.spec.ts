import { describe, expect, it } from 'vitest';
import { createRefreshCredential, decideRefreshCredential, digestRefreshCredential, nextRefreshCredentialState, parseRefreshCredential } from './refreshCredentials';

const now = new Date('2026-12-07T12:00:00.000Z');
const row = {
    currentDigest: 'current',
    retiredDigests: ['previous', 'older'],
    generation: 2,
    swappedAt: new Date(now.getTime() - 30_000),
    lastSeenAt: new Date(now.getTime() - 86_400_000),
    createdAt: new Date(now.getTime() - 86_400_000),
};

describe('refresh credential lifecycle', () => {
    it('issues an opaque, random credential bound to one sign-in and rejects malformed credentials', () => {
        const first = createRefreshCredential('sign-in-1');
        const second = createRefreshCredential('sign-in-1');
        expect(first).not.toBe(second);
        expect(parseRefreshCredential(first)).toEqual({ signInId: 'sign-in-1', digest: digestRefreshCredential(first) });
        expect(parseRefreshCredential(second)?.digest).not.toBe(parseRefreshCredential(first)?.digest);
        expect(parseRefreshCredential(first.replace('hpr1.', ''))).toBeNull();
        expect(parseRefreshCredential('hpr1.sign-in-1.short')).toBeNull();
        expect(parseRefreshCredential('hpr1.sign-in-1.' + 'A'.repeat(43) + '.extra')).toBeNull();
    });
    it('rotates only the current credential and retains previously issued digests', () => {
        expect(decideRefreshCredential(row, 'current', now)).toEqual({ status: 'rotate' });
        expect(nextRefreshCredentialState({
            currentDigest: 'current', retiredDigests: Array.from({ length: 8 }, (_, index) => `old-${index}`),
            generation: 8,
        }, 'new')).toEqual({
            currentDigest: 'new', retiredDigests: ['current', ...Array.from({ length: 8 }, (_, index) => `old-${index}`)],
            generation: 9,
        });
    });

    it('replays the immediately previous credential within 60 seconds', () => {
        expect(decideRefreshCredential(row, 'previous', now)).toEqual({ status: 'grace' });
        expect(decideRefreshCredential({ ...row, swappedAt: new Date(now.getTime() - 60_000) }, 'previous', now))
            .toEqual({ status: 'grace' });
    });

    it('revokes on proven reuse outside grace, including a two-generation-old credential', () => {
        expect(decideRefreshCredential({ ...row, swappedAt: new Date(now.getTime() - 60_001) }, 'previous', now))
            .toEqual({ status: 'revoke' });
        expect(decideRefreshCredential(row, 'older', now)).toEqual({ status: 'revoke' });
    });

    it('revokes a reused credential after more than eight rotations', () => {
        let state = { currentDigest: 'stolen', retiredDigests: [] as string[], generation: 0 };
        for (let generation = 1; generation <= 10; generation++) {
            state = nextRefreshCredentialState(state, `current-${generation}`);
        }
        expect(decideRefreshCredential({ ...row, ...state }, 'stolen', now)).toEqual({ status: 'revoke' });
    });

    it('refuses an unknown secret without revoking the sign-in', () => {
        expect(decideRefreshCredential(row, 'guess', now)).toEqual({ status: 'invalid' });
    });

    it('requires a new sign-in after one year without use', () => {
        const idle = new Date(now.getTime() - 366 * 86_400_000);
        expect(decideRefreshCredential({ ...row, lastSeenAt: idle, createdAt: idle }, 'current', now))
            .toEqual({ status: 'expired' });
    });
});
