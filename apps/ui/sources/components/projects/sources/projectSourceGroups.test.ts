import { describe, expect, it } from 'vitest';

import type { ProjectSourceDraft } from './projectSourcesController';
import { groupProjectSources, readSourceTeamId } from './projectSourceGroups';

describe('Source audience identity', () => {
    it('keeps an editable Source draft without an audience readable', () => {
        const draft: Pick<ProjectSourceDraft, 'audience'> = {};
        expect(readSourceTeamId(draft)).toBeNull();
    });

    it('retains a declared team identity rather than treating every draft as personal', () => {
        expect(readSourceTeamId({ audience: [{ principal: { kind: 'team', teamId: 'team' }, level: 'view' }] })).toBe('team');
    });

    it('uses a Source owner Team before a different shared audience Team', () => {
        expect(readSourceTeamId({ owner: { kind: 'team', teamId: 'owner-team' },
            audience: [{ principal: { kind: 'team', teamId: 'audience-team' }, level: 'view' }] })).toBe('owner-team');
        expect(readSourceTeamId({ owner: { kind: 'team', teamId: 'owner-team' }, audience: [] })).toBe('owner-team');
    });

    it('groups a moved Source by its canonical Team owner rather than creator attribution', () => {
        const source = { id: 'moved-source', revision: 1, name: 'Moved', owner: { kind: 'team' as const, teamId: 'owner-team' },
            audience: [], createdByAccountId: 'creator' };
        expect(groupProjectSources({ sources: [source], accountId: 'creator', teamName: () => 'Owner team' })
            .map(group => ({ id: group.id, sourceIds: group.sources.map(item => item.id) })))
            .toEqual([{ id: 'team:owner-team', sourceIds: ['moved-source'] }]);
    });
});
