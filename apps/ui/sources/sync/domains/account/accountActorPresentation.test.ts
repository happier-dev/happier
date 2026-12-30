import { describe, expect, it } from 'vitest';

import { resolveAccountActorAvatar, resolveAccountActorWrittenName } from './accountActorPresentation';

describe('resolveAccountActorAvatar', () => {
    const viewer = { serverId: 'home-a', accountId: 'account-alex' };
    const sam = { serverId: 'home-a', accountId: 'account-sam' };

    it('draws a person without a photo from their Account id, like the profile, People and share lists do', () => {
        const actor = { ...sam, profile: { firstName: 'Sam', lastName: null, username: null, avatarUrl: null } };
        expect(resolveAccountActorAvatar(sam, actor as never, viewer).id).toBe('account-sam');
    });

    it('keeps that face while the person is loading', () => {
        expect(resolveAccountActorAvatar(sam, null, viewer).id).toBe('account-sam');
    });
});

describe('resolveAccountActorWrittenName', () => {
    it('gives the name others read, and nothing for a person without one', () => {
        const profile = { firstName: 'Sarah', lastName: 'Miles', username: 'sarah', avatarUrl: null };
        expect(resolveAccountActorWrittenName({ profile } as never)).toBe('Sarah Miles');
        expect(resolveAccountActorWrittenName({ profile: { ...profile, firstName: null, lastName: null, username: null } } as never)).toBeNull();
    });
});
