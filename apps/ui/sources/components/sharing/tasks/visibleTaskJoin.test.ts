import { describe, expect, it, vi } from 'vitest';

import { buildVisibleTaskInitialAccess, pressVisibleTaskJoin } from './visibleTaskJoin';

const nora = { kind: 'account', accountId: 'nora' } as const;
const sam = { kind: 'account', accountId: 'sam' } as const;
const newPerson = { kind: 'account', accountId: 'new-person' } as const;
const team = { kind: 'team', teamId: 'team' } as const;
const group = { kind: 'group', teamId: 'team', groupId: 'group' } as const;

describe('visible Task join', () => {
    it('shares exact Task principals once, including the owner, with view only', () => {
        expect(buildVisibleTaskInitialAccess('nora', [sam, team, nora, group, group], 'sam').grants)
            .toEqual([nora, team, group].map(subject => ({ subject, accessLevel: 'view', canApprovePermissions: false })));
    });

    it('returns the updated recipients without creating a Session when the audience grew', async () => {
        const shown = { initials: buildVisibleTaskInitialAccess('nora', [], 'sam'), take: { kind: 'allowed' } as const };
        const current = { ...shown, initials: buildVisibleTaskInitialAccess('nora', [newPerson], 'sam') };
        const spawn = vi.fn(async () => ({ kind: 'created' as const, session: { serverId: 'home', sessionId: 'sam-session' } }));
        const entry = vi.fn(async () => ({ kind: 'linked' as const }));
        await expect(pressVisibleTaskJoin({ shown, read: async () => ({ kind: 'ready', preview: current }), spawn, entry }))
            .resolves.toEqual({ kind: 'audienceChanged', preview: current });
        expect(spawn).not.toHaveBeenCalled();
        expect(entry).not.toHaveBeenCalled();
    });

    it('keeps the existing typed view-only refusal and creates nothing', async () => {
        const shown = {
            initials: buildVisibleTaskInitialAccess('nora', [sam], 'sam'),
            take: { kind: 'refused', reason: 'task_not_found' } as const,
        };
        const spawn = vi.fn(async () => ({ kind: 'created' as const, session: { serverId: 'home', sessionId: 'sam-session' } }));
        await expect(pressVisibleTaskJoin({
            shown, read: async () => ({ kind: 'ready', preview: shown }), spawn, entry: async () => ({}),
        })).resolves.toEqual({ kind: 'refused', reason: 'task_not_found' });
        expect(spawn).not.toHaveBeenCalled();
    });

    it('returns the unused address and the typed Take refusal after birth', async () => {
        const shown = { initials: buildVisibleTaskInitialAccess('nora', [], 'sam'), take: { kind: 'allowed' } as const };
        const session = { serverId: 'home', sessionId: 'sam-session' };
        const result = { kind: 'linkPending', takeRefusal: 'stale_version' } as const;
        await expect(pressVisibleTaskJoin({
            shown, read: async () => ({ kind: 'ready', preview: shown }),
            spawn: async () => ({ kind: 'created', session }), entry: async () => result,
        })).resolves.toEqual({ kind: 'entry', session, result });
    });
});

// The mounted entry imports the same App start and recipient key owners used in the composition.
it('loads the App entry for the mounted Task choice', async () => {
    await expect(import('./useVisibleTaskJoin')).resolves.toHaveProperty('useVisibleTaskJoin', expect.any(Function));
});
