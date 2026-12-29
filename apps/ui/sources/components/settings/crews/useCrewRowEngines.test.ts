import { expect, it } from 'vitest';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import type { CrewArtifactV1, CrewRowV1 } from '@happier-dev/protocol/sessions';

import { EMPTY_SESSION_SETUP } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';
import { renderHook } from '@/dev/testkit';
import { buildRoleCatalog } from '@/sync/domains/roles/roleCatalog';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { readLastUsedBackendSelection, rememberLastUsedBackendSelection } from '@/sync/domains/state/newSessionTargetUiState';
import { t } from '@/text';

import { crewRowStarters, projectCrewRows } from './crewRows';
import { useCrewRowEngines } from './useCrewRowEngines';

const runsOn = (preferredAgentTargetKey: string): CrewRowV1['setup'] =>
    ({ kind: 'custom', setup: { ...EMPTY_SESSION_SETUP, preferredAgentTargetKey } });
const codex = runsOn('agent:happier.agent.codex/codex');
const codexModel: CrewRowV1['setup'] = { kind: 'custom', setup: { ...EMPTY_SESSION_SETUP, preferredAgentTargetKey: 'agent:happier.agent.codex/codex',
    preferredModelSelection: { v: 2, updatedAt: 1, ref: { source: 'native', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'small-model' } } } };
const unsavedPresets = [LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'plain', name: 'Plain', createdAt: 1, updatedAt: 1 })];
const row = (rowId: string, more: Partial<CrewRowV1> = {}): CrewRowV1 => ({ rowId, as: 'session', label: rowId, job: '', ...more });

/** A row without a Setup starts on the Agent of whoever starts it (`openCrewRunStartV1`), never on the Account's own. */
it('names the Agent a row will really start on', async () => {
    const hook = await renderHook(() => useCrewRowEngines({ scope: null, roleEntries: [], unsavedPresets }));
    const engines = (crew: CrewArtifactV1) => {
        const rows = projectCrewRows(crew);
        const { agentIdForRow, engineLabelForRow } = hook.getCurrent();
        const bySession = crew.lead === undefined;
        return Object.fromEntries(rows.ordered.map(({ row: item }) => [item.rowId,
            [agentIdForRow(item, crewRowStarters(rows, item), bySession), engineLabelForRow(item, crewRowStarters(rows, item), bySession)]]));
    };
    expect(engines({ name: 'Crew', lead: row('lead', { setup: codex }), members: [
        row('member'), row('subagent', { as: 'subagent' }),
        row('parent', { setup: runsOn('agent:happier.agent.claude/claude') }),
        row('child', { parentRowId: 'parent' }),
        row('custom', { setup: codexModel }),
        row('plain-preset', { setup: { kind: 'preset', presetId: 'plain', presetName: 'Plain' } }),
        row('closed-preset', { setup: { kind: 'preset', presetId: 'closed', presetName: 'Closed' } }),
        row('own-crew', { setup: { kind: 'crew', crewId: 'other', crewName: 'Other' } }),
    ] })).toEqual({
        lead: ['codex', 'Codex'], member: ['codex', 'Codex'], subagent: ['codex', 'Codex'],
        parent: ['claude', 'Claude'], child: ['claude', 'Claude'],
        // A Custom agent has no name of its own, so its Agent is named in words, not by the mark alone.
        custom: ['codex', 'Codex · small-model'],
        // An open preset that names no Agent leaves it to whoever starts the row; one that is not open says nothing.
        'plain-preset': ['codex', 'Codex'], 'closed-preset': [null, null], 'own-crew': [null, null],
    });
    // A list without a lead is started by whichever Session uses it, not by the Account's default Agent.
    expect(engines({ name: 'Subagents', members: [row('follows', { as: 'subagent' }), row('own', { as: 'subagent', setup: codex })] })).toEqual({
        follows: [null, t('agentInput.agent.sameAsSession')], own: ['codex', 'Codex'],
    });
});

it('checks file-write support on the starting Session Agent for both kinds of pending row', async () => {
    const roleEntries = buildRoleCatalog({ overrides: {}, items: [{
        roleId: 'reviewer', role: BUILT_IN_ROLES_V1.reviewer, shared: false, viewOnly: false, migratedFromV0_2: false,
    }] });
    const scope = getActiveServerAccountScope();
    const previous = readLastUsedBackendSelection(scope);
    const claude = 'agent:happier.agent.claude/claude';
    const kilo = 'agent:happier.agent.kilo/kilo';
    rememberLastUsedBackendSelection(scope, { lastUsedBackendTarget: readBackendTargetRefV2(claude), lastUsedAgent: null });
    const hook = await renderHook(() => useCrewRowEngines({ scope, roleEntries }));
    try {
        const { setupProblemForRow } = hook.getCurrent();
        for (const as of ['session', 'subagent'] as const) {
            const pending = row(as, { as, roleId: 'reviewer' });
            expect(setupProblemForRow(pending)).toBeNull();
            expect(setupProblemForRow(pending, [], kilo)).toEqual({ kind: 'agentChangesFiles' });
            expect(setupProblemForRow(pending, [], claude)).toBeNull();
        }
    } finally {
        await hook.unmount();
        rememberLastUsedBackendSelection(scope, previous);
    }
});
