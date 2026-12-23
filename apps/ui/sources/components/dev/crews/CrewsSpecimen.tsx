import * as React from 'react';
import type { CrewArtifactV1, CrewRowV1 } from '@happier-dev/protocol/sessions';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';

import { CrewEditor } from '@/components/settings/crews/CrewEditor';
import { createCrewEditorActions } from '@/components/settings/crews/crewEditorActions';

const row = (rowId: string, label: string, job: string, extra: Partial<CrewRowV1> = {}): CrewRowV1 =>
    ({ rowId, label, job, as: 'session', ...extra });

/** Fixture: the lab's `crewPage:a` Release crew. */
export const RELEASE_CREW: CrewArtifactV1 = {
    name: 'Release crew',
    description: 'Ship a release end to end',
    lead: row('lead', 'Orchestrator', 'Run the release and tell me at each merge'),
    members: [
        row('planner', 'Planner', 'Split the release into steps and owners', { parentRowId: 'lead' }),
        row('builder', 'Builder', 'Fix blockers and bump package versions', { parentRowId: 'lead', setup: { kind: 'preset', presetId: 'quick-fix', presetName: 'Quick fix · devbox' } }),
        row('reviewer', 'Reviewer', 'Review every pull request before it merges', { parentRowId: 'lead' }),
        row('writer', 'Writer', 'Draft the release notes and the changelog', { parentRowId: 'lead' }),
        row('scout', 'Scout', 'CI failures and flaky tests', { as: 'subagent' }),
        row('implementer', 'Implementer', 'Small UI fixes the review asks for', { as: 'subagent' }),
    ],
};

const AGENT: Record<string, string> = { reviewer: 'codex' };
const revision = { headerVersion: 1, bodyVersion: 1 };

function fixtureExecute(crew: CrewArtifactV1) {
    let current = crew;
    return async (id: string, input: unknown): Promise<ActionExecuteResult> => {
        if (id === 'crews.update') current = (input as { crew: CrewArtifactV1 }).crew;
        if (id === 'crews.delete') return { ok: true, result: { deleted: true } };
        if (id === 'crews.get') return { ok: true, result: { crewId: 'release', revision, crew: current, access: 'owner' } };
        return { ok: true, result: { crewId: 'release', revision } };
    };
}

export function CrewsSpecimen({ frame }: Readonly<{ frame: string | null }>) {
    const api = React.useMemo(() => createCrewEditorActions(fixtureExecute(RELEASE_CREW)), []);
    const readOnly = frame === 'shared';
    return <CrewEditor key={frame ?? 'a'}
        initial={{ crew: RELEASE_CREW, saved: { crewId: 'release', revision, access: readOnly ? 'view' : 'owner' } }}
        api={api} depthLimit={3} roleEntries={[]} rolesStatus="ready"
        agentIdForRow={r => AGENT[r.rowId] ?? 'claude'}
        onCreated={() => {}} onClose={() => {}} onStart={() => {}} onShare={() => {}} />;
}
