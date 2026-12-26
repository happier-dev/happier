import { describe, expect, it, vi } from 'vitest';

import { buildConnectedServiceAccountRowActions } from './buildConnectedServiceAccountRowActions';

vi.mock('@/text', () => ({
    t: (key: string) => key,
}));

describe('buildConnectedServiceAccountRowActions', () => {
    it('keeps retryable refresh-failure credentials removable because they remain connected records', () => {
        const actions = buildConnectedServiceAccountRowActions({
            kind: 'oauth',
            status: 'refresh_failed_retryable',
            onDisconnect: vi.fn(),
        });

        expect(actions.some((action) => action.id === 'disconnect')).toBe(true);
        expect(actions.find((action) => action.id === 'disconnect')?.title).toBe('common.remove');
    });

    it.each(['needs_reauth', null] as const)(
        'keeps disconnect available next to reconnect when the status is %s',
        (status) => {
            const actions = buildConnectedServiceAccountRowActions({
                kind: 'oauth',
                status,
                onReconnect: vi.fn(),
                onDisconnect: vi.fn(),
            });

            expect(actions.map((action) => action.id)).toEqual(['reconnect', 'disconnect']);
            expect(actions[1]?.title).toBe('common.remove');
        },
    );
});
