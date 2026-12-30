// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';

import { announceShareGrantRemovals } from './shareAnnouncements';
import { presentSharePrincipal } from './sharePrincipalPresentation';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

it('announces everyone removed from the same access update in one live-region change', () => {
    const person = presentSharePrincipal({ ref: { kind: 'account', accountId: 'old' }, name: 'Old Person' });
    const team = presentSharePrincipal({ ref: { kind: 'team', teamId: 'old' }, name: 'Old Team' });
    const retained = presentSharePrincipal({ ref: { kind: 'account', accountId: 'kept' }, name: 'Retained Person' });

    vi.useFakeTimers();
    try {
        announceShareGrantRemovals([person, team, retained], [retained.ref]);
        vi.runAllTimers();
        const announcement = document.querySelector('[aria-live="polite"]')?.textContent;
        expect(announcement).toContain(person.displayName);
        expect(announcement).toContain(team.displayName);
        expect(announcement).not.toContain(retained.displayName);
    } finally {
        vi.useRealTimers();
        document.querySelector('[data-happier-live-region]')?.remove();
    }
});
