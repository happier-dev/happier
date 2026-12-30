// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { capabilitiesOf } from '../../../../scripts/generate-agent-capabilities.mjs';
import { NAMED_AGENTS } from '../../agentRoster';
import capabilities from '../../generated/agent-capabilities.json';
import { html } from './can.js';

const table = document.createElement('div');
table.innerHTML = html;
/** What a cell says: Yes, No, or the words that limit it. */
const cell = (id: string, what: string) => { const td = table.querySelector(`tr[data-a="${id}"] td[data-k="${what}"]`)!; return td.querySelector('[aria-label]')?.getAttribute('aria-label') ?? td.textContent!; };

it('reads from an agent definition what it can do', () => {
    const agent = { capabilities: { sessions: { open: ['create', 'fork'], delivery: ['newTurn', 'steer'], conversationRollback: true, compaction: { manual: true }, workStateSources: [{ itemKinds: ['todo'] }] } }, runtime: { cloud: true }, modes: { planModeId: 'plan' } };
    expect(Object.values(capabilitiesOf(agent))).toEqual(Array(7).fill(true));
    expect(Object.values(capabilitiesOf({}))).toEqual(Array(7).fill(false));
});

it.each(NAMED_AGENTS.map((a) => a.id))('shows for %s what its definition says', (id) => {
    const can = (capabilities as Record<string, Record<string, boolean>>)[id];
    expect(can, 'every agent on the site has a definition').toBeDefined();
    for (const [what, yes] of Object.entries(can)) {
        const said = cell(id, what);
        if (said === 'Yes' || said === 'No') expect([what, said]).toEqual([what, yes ? 'Yes' : 'No']);
    }
});
