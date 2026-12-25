import { describe, expect, it } from 'vitest';
import { buildPromptPlanV1, renderSessionInputPromptPlanV1 } from '@happier-dev/protocol/prompts/promptPlanV1';
import { buildHappierBaseSystemPromptV1 } from '@happier-dev/protocol/prompts/systemPromptBaseV1';
import { makeExternalSessionHistoricalImportLocalId } from '@happier-dev/protocol/sessions/external/historicalImportIdentity';

import { readMessageDisplayText } from '../messages/messageDisplayText.js';
import { normalizeRawMessage } from './normalize.js';

const sender = '<happier_input_context v="1">\nsource_kind="happierApp"\n</happier_input_context>';
// A started Session's plan: Happier's own guidance first, then parts that no reader can rebuild (skills, role).
const plan = renderSessionInputPromptPlanV1(buildPromptPlanV1({ modality: 'coding', blocks: [
    { id: 'coding.base', scope: 'session', text: buildHappierBaseSystemPromptV1() },
    { id: 'skills.index', scope: 'user_prompt', text: 'deploy: Prepare a deployment\nUse skills_read and sessionId "one".' },
] }));
const ownFrame = renderSessionInputPromptPlanV1(buildPromptPlanV1({ modality: 'coding', blocks: [
    { id: 'own', scope: 'session', text: 'Words of the person in the same kind of frame.' },
] }));

const rows = {
    // Resuming by id replays the conversation through the Agent protocol.
    'a resumed Droid conversation': { localId: 'acp-import:v1:droid:one:e0:abc', meta: { importedFrom: 'acp-history', remoteSessionId: 'one' } },
    // Taking over copies the Agent's own files.
    'a taken over Codex conversation': { localId: makeExternalSessionHistoricalImportLocalId({ agentId: 'codex', remoteSessionId: 'one', directItemId: 'first' }), meta: {} },
};

function shown(text: string, row: { localId: string | null; meta: Record<string, unknown> }) {
    const message = normalizeRawMessage('row', row.localId, 1, { role: 'user', content: { type: 'text', text }, meta: row.meta });
    if (message?.role !== 'user') throw new Error('expected the user row');
    expect(message.content.text).toBe(text);
    return readMessageDisplayText({ text: message.content.text, displayText: message.meta?.displayText });
}

describe.each(Object.entries(rows))('user rows of %s', (_label, row) => {
    it.each([
        ['the plan', `${plan}\n\n`],
        ['the sender note and the plan', `${sender}\n\n${plan}\n\n`],
        ['the unframed guidance and the sender note', `${buildHappierBaseSystemPromptV1()}\n\n${sender}\n\n`],
        ['the sender note', `${sender}\n\n`],
    ])('show only what the person wrote after %s', (_prefix, prefix) => {
        for (const words of ['  indented:\n\n\tFix  the heading.\n', `${plan}\n\nWhy does it say this?`, `${sender}\n\nWhat is this?`, ownFrame]) {
            if (prefix.startsWith('#') && words.startsWith(' ')) continue;
            // A plan right after the note is where Happier puts its own; the row still keeps it.
            if (prefix === `${sender}\n\n` && words.startsWith(plan)) continue;
            expect(shown(`${prefix}${words}`, row)).toBe(words);
        }
    });

    it('stay as written without Happier\'s frames', () => {
        for (const words of ['Fix the heading.', ownFrame, `${ownFrame}\n\nCheck it.`, `Why does it say this?\n\n${plan}`,
            '<happier_coding_prompt length="9">\nunfinished', '<happier_input_context v="1">\nunfinished']) expect(shown(words, row)).toBe(words);
    });
});

it('leaves a message sent in Happier as the person wrote it', () => {
    expect(shown(`${plan}\n\nWhy does it say this?`, { localId: 'own-message', meta: {} })).toBe(`${plan}\n\nWhy does it say this?`);
    expect(shown('sent', { localId: 'own-message', meta: { displayText: 'shown' } })).toBe('shown');
});
