import { describe, expect, it, vi } from 'vitest';

import { buildConnectedServiceAccountRowActions } from './buildConnectedServiceAccountRowActions';

vi.mock('@/text', () => ({
    t: (key: string) => key,
}));

describe('buildConnectedServiceAccountRowActions', () => {
    it('offers Remove next to Reconnect, so an account that can no longer sign in can still be removed', () => {
        const actions = buildConnectedServiceAccountRowActions({
            kind: 'oauth',
            onReconnect: vi.fn(),
            onDisconnect: vi.fn(),
        });

        expect(actions.map(({ id, title }) => [id, title])).toEqual([
            ['reconnect', expect.any(String)],
            ['disconnect', 'common.remove'],
        ]);
    });
});
