// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { NAMED_AGENTS } from '../../agentRoster';
import { html } from './can.js';

/** The table on /features/agents is a transcription of the bundled agent manifests. This reads them back. */
const DIR = path.resolve(__dirname, '../../../../../cli/assets/bundled-plugin-manifests');
type Sessions = { open?: string[]; delivery?: string[]; conversationRollback?: boolean };
type Agent = { id: string; capabilities?: { sessions?: Sessions }; runtime?: { cloud?: boolean } };
const manifests = readdirSync(DIR).filter((f) => f.endsWith('.json')).flatMap((f) => (JSON.parse(readFileSync(path.join(DIR, f), 'utf8')) as [unknown, { manifest?: { contributes?: { agents?: Agent[] } } }?])[1]?.manifest?.contributes?.agents ?? []);
const manifest = (id: string) => manifests.find((a) => a.id.toLowerCase() === id.toLowerCase())!;

const table = document.createElement('div');
table.innerHTML = html;
/** What a cell says: Yes, No, or the words that limit it. */
const cell = (id: string, what: string) => { const td = table.querySelector(`tr[data-a="${id}"] td[data-k="${what}"]`)!; return td.querySelector('[aria-label]')?.getAttribute('aria-label') ?? td.textContent!; };

it.each(NAMED_AGENTS.map((a) => a.id))('says about %s what its manifest declares', (id) => {
    const agent = manifest(id), sessions = agent.capabilities!.sessions!;
    // Claude Code puts files back and keeps the chat, which the table says in words: that is no rewind of the conversation.
    const said = { fork: cell(id, 'fork') !== 'No', steer: cell(id, 'steer') !== 'No', back: !['No', 'Files only'].includes(cell(id, 'back')), cloud: cell(id, 'cloud') !== 'No' };
    expect(said).toEqual({ fork: Boolean(sessions.open?.includes('fork')), steer: Boolean(sessions.delivery?.includes('steer')), back: sessions.conversationRollback === true, cloud: agent.runtime?.cloud === true });
});

it.each(NAMED_AGENTS.map((a) => a.id))('ticks Plan for %s only when it has a planning mode', (id) => {
    // Factory Droid has none by that name: Plan in Happier starts its Spec mode, and the cell says so.
    expect(cell(id, 'plan') === 'Yes').toBe(/"planModeId":/.test(JSON.stringify(manifest(id))));
});
