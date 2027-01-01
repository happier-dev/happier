import { describe, expect, it } from 'vitest';
import { CrewArtifactV1Schema, type CrewArtifactV1 } from '@happier-dev/protocol/sessions';

import { toggleCrewRowAs } from './crewRows';

const crew = CrewArtifactV1Schema.parse({
    name: 'Release crew',
    lead: { rowId: 'lead', as: 'session', label: 'Lead', job: 'Run the release' },
    members: [
        {
            rowId: 'parent', as: 'session', label: 'Planner', roleId: 'planner', job: 'Plan the release',
            instructions: 'Keep the plan coherent', setup: { kind: 'preset', presetId: 'preset-1', presetName: 'Quick fix' },
        },
        { rowId: 'child', parentRowId: 'parent', as: 'subagent', label: 'Scout', job: 'Find blockers' },
        { rowId: 'sibling', as: 'session', label: 'Writer', job: 'Draft notes' },
    ],
}) satisfies CrewArtifactV1;

describe('toggleCrewRowAs', () => {
    it('changes a Session to a subagent while preserving fields and reparenting children', () => {
        const next = toggleCrewRowAs(crew, 'parent');

        expect(next.members).toEqual([
            expect.objectContaining({ rowId: 'parent', as: 'subagent', label: 'Planner', roleId: 'planner', job: 'Plan the release',
                instructions: 'Keep the plan coherent', setup: { kind: 'preset', presetId: 'preset-1', presetName: 'Quick fix' } }),
            expect.objectContaining({ rowId: 'child' }),
            expect.objectContaining({ rowId: 'sibling', as: 'session' }),
        ]);
        expect(next.members[1]).not.toHaveProperty('parentRowId');
        expect(CrewArtifactV1Schema.safeParse(next).success).toBe(true);
    });

    it('changes a subagent to a Session without changing its parent or fields', () => {
        const source = toggleCrewRowAs(crew, 'parent');
        const next = toggleCrewRowAs(source, 'parent');

        expect(next.members[0]).toEqual(crew.members[0]);
        expect(next.members[1]).toEqual(expect.objectContaining({ rowId: 'child' }));
        expect(next.members[1]).not.toHaveProperty('parentRowId');
    });

    it('leaves the lead and a Crew-backed Session unchanged because the protocol requires them to stay Sessions', () => {
        expect(toggleCrewRowAs(crew, 'lead')).toBe(crew);
        const nestedCrew = CrewArtifactV1Schema.parse({
            ...crew,
            members: [{ rowId: 'nested', as: 'session', label: 'Nested', job: '', setup: { kind: 'crew', crewId: 'crew-1', crewName: 'Nested crew' } }],
        });
        expect(toggleCrewRowAs(nestedCrew, 'nested')).toBe(nestedCrew);
    });
});
