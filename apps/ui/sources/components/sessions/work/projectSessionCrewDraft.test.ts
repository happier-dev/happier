import { describe, expect, it } from 'vitest';
import { CrewArtifactV1Schema } from '@happier-dev/protocol/sessions';
import { SessionRolesV1Schema } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { projectSessionCrewDraft } from './projectSessionCrewDraft';

const rows = [
    { rowId: 'build', as: 'session' as const, label: 'Build', title: 'Captured display label', job: 'Implement changes' },
    { rowId: 'check', parentRowId: 'build', as: 'subagent' as const, roleId: 'reviewer', job: 'Review changes' },
    { rowId: 'scout', as: 'subagent' as const, label: 'Scout', job: 'Investigate reports' },
];
const roles = SessionRolesV1Schema.parse({ overrides: {}, sessionRoles: {}, notes: 'Private session notes', crew: {
    source: { kind: 'session_edit', sessionId: 'editing-session' }, branchRowId: 'build', rows,
} });

describe('save a Session branch as a Crew draft', () => {
    it('retains authored steps in the branch without siblings, captured titles or notes', () => {
        const drafted = CrewArtifactV1Schema.parse(projectSessionCrewDraft({ title: 'Build in Production', roles, session: null }));
        expect(drafted).toEqual({ name: 'Build in Production',
            lead: { rowId: 'build', as: 'session', label: 'Build', job: 'Implement changes' },
            members: [{ rowId: 'check', as: 'subagent', roleId: 'reviewer', job: 'Review changes' }],
        });
    });
});
