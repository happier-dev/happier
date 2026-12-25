import { describe, expect, it } from 'vitest';
import { CrewArtifactV1Schema } from '@happier-dev/protocol/sessions';
import { SessionRolesV1Schema } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { t } from '@/text';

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

    it('leaves the Crew without a name when the Session has no title of its own', () => {
        const { branchRowId: _branch, ...crew } = roles.crew!;
        const untitled = projectSessionCrewDraft({ title: null, roles: { ...roles, crew }, session: null });
        expect(untitled).toMatchObject({ name: '', lead: { label: t('crews.lead') } });
        // A lead with a Role goes by that Role.
        expect(projectSessionCrewDraft({ title: 'Ship it', roles: { ...roles, crew, roleId: 'orchestrator' }, session: null }).lead).not.toHaveProperty('label');
    });
});
