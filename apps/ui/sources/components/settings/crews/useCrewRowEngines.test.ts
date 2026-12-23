import { expect, it } from 'vitest';
import type { CrewArtifactV1, CrewRowV1 } from '@happier-dev/protocol/sessions';

import { EMPTY_SESSION_SETUP } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';
import { renderHook } from '@/dev/testkit';
import { t } from '@/text';

import { crewRowStarters, projectCrewRows } from './crewRows';
import { useCrewRowEngines } from './useCrewRowEngines';

const runsOn = (preferredAgentTargetKey: string): CrewRowV1['setup'] =>
    ({ kind: 'custom', setup: { ...EMPTY_SESSION_SETUP, preferredAgentTargetKey } });
const codex = runsOn('agent:happier.agent.codex/codex');
const codexModel: CrewRowV1['setup'] = { kind: 'custom', setup: { ...EMPTY_SESSION_SETUP, preferredAgentTargetKey: 'agent:happier.agent.codex/codex',
    preferredModelSelection: { v: 2, updatedAt: 1, ref: { source: 'native', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'small-model' } } } };
const row = (rowId: string, more: Partial<CrewRowV1> = {}): CrewRowV1 => ({ rowId, as: 'session', label: rowId, job: '', ...more });

/** A row without a Setup starts on the Agent of whoever starts it (`openCrewRunStartV1`), never on the Account's own. */
it('names the Agent a row will really start on', async () => {
    const hook = await renderHook(() => useCrewRowEngines({ scope: null, roleEntries: [] }));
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
        row('own-crew', { setup: { kind: 'crew', crewId: 'other', crewName: 'Other' } }),
    ] })).toEqual({
        lead: ['codex', 'Codex'], member: ['codex', 'Codex'], subagent: ['codex', 'Codex'],
        parent: ['claude', 'Claude'], child: ['claude', 'Claude'],
        // A Custom agent has no name of its own, so its Agent is named in words, not by the mark alone.
        custom: ['codex', 'Codex · small-model'], 'own-crew': [null, null],
    });
    // A list without a lead is started by whichever Session uses it, not by the Account's default Agent.
    expect(engines({ name: 'Subagents', members: [row('follows', { as: 'subagent' }), row('own', { as: 'subagent', setup: codex })] })).toEqual({
        follows: [null, t('agentInput.agent.sameAsSession')], own: ['codex', 'Codex'],
    });
});
