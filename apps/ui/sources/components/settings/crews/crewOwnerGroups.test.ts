import { describe, expect, it } from 'vitest';

import { groupCrewsByOwner, readCrewOwnership } from './crewOwnerGroups';
import type { CrewSummary } from './crewEditorActions';

const crew = (crewId: string, access: CrewSummary['access'], owner?: Readonly<{ kind: 'account'; accountId: string } | { kind: 'team'; teamId: string }>): CrewSummary => ({
    crewId, name: crewId, startable: true, marks: [], access, ...(owner ? { owner } : {}),
});

describe('Crews home owner groups (lab crewsHome:many)', () => {
    const items = [
        crew('Bug squad', 'owner', { kind: 'account', accountId: 'me' }),
        crew('Support desk', 'view', { kind: 'team', teamId: 'acme' }),
        crew('Website crew', 'view', { kind: 'account', accountId: 'mara' }),
        { ...crew('Release crew', 'edit', { kind: 'team', teamId: 'acme' }), ownerDisplayName: 'Acme' },
        crew('Docs desk', 'owner', { kind: 'account', accountId: 'me' }),
    ];

    it('lists yours, then each owning Team by name, then what was shared with you', () => {
        const groups = groupCrewsByOwner(items);
        expect(groups.map(group => [group.title, group.items.map(item => item.crewId)])).toEqual([
            ['Yours', ['Bug squad', 'Docs desk']],
            ['From Acme', ['Support desk', 'Release crew']],
            ['Shared with you', ['Website crew']],
        ]);
    });

    it('lets a Team’s managers share and delete its crew, and never calls it yours', () => {
        const team = { kind: 'team', teamId: 'acme' } as const;
        const manager = { ...crew('Release crew', 'admin', team), canManageGrants: true, canDelete: true };
        const member = { ...crew('Release crew', 'view', team), canManageGrants: false, canDelete: false };
        expect([manager, member].map(readCrewOwnership)).toEqual([
            { teamId: 'acme', yours: false, canShare: true, canDelete: true },
            { teamId: 'acme', yours: false, canShare: false, canDelete: false },
        ]);
        // An older Home names no owner; the crew stays the person's own.
        expect(readCrewOwnership(crew('Bug squad', 'owner'))).toEqual({ teamId: null, yours: true, canShare: true, canDelete: true });
    });

    it('keeps a Team group while its name is unknown', () => {
        const groups = groupCrewsByOwner(items.map(item => ({ ...item, ownerDisplayName: undefined })));
        expect(groups.map(group => [group.title, group.items.length])).toEqual([['Yours', 2], ['From your Team', 2], ['Shared with you', 1]]);
    });
});
