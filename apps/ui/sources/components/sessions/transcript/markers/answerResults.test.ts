import { describe, expect, it } from 'vitest';
import type { Message } from '@happier-dev/session-core/messages';

import type { TranscriptRowShellItem } from '@/components/sessions/transcript/measurement/transcriptRowShellSignature';
import { buildTranscriptTurns } from '@/components/sessions/transcript/turnGrouping/buildTranscriptTurns';
import { buildTranscriptTurnUnits } from '@/components/sessions/transcript/turnGrouping/buildTranscriptTurnUnits';
import { placeAnswerResults } from './answerResults';

const user = (seq: number): Message => ({ kind: 'user-text', id: `m${seq}`, localId: null, seq, createdAt: seq, text: 'Make it' });
const agent = (seq: number): Message => ({ kind: 'agent-text', id: `m${seq}`, localId: null, seq, createdAt: seq, text: `Words ${seq}` });
const call = (seq: number, name: string, input: unknown, result: unknown, state = 'completed'): Message => ({
    kind: 'tool-call', id: `m${seq}`, localId: null, seq, createdAt: seq, children: [],
    tool: { id: `t${seq}`, name, state, createdAt: seq, startedAt: seq, completedAt: seq, description: null, input, result },
}) as Message;
const kept = (artifactId: string, bodyVersion: number) => ({ ok: true, result: { artifactId, revision: { headerVersion: 1, bodyVersion } } });
const publish = (seq: number, artifactId: string, path: string, state?: string) => call(seq, 'mcp__happier__action_execute',
    { actionId: 'artifact.publish_from_file', input: { path, title: `Title of ${artifactId}` } }, state === 'running' ? null : kept(artifactId, 1), state);
const create = (seq: number, artifactId: string) => call(seq, 'mcp__happier__action_execute',
    { actionId: 'artifact.create', input: { header: { title: 'Letter', mime: 'text/markdown' }, body: 'Hello' } }, kept(artifactId, 1));
const update = (seq: number, artifactId: string, bodyVersion: number) => call(seq, 'mcp__happier__action_execute',
    { actionId: 'artifact.update', input: { artifactId, header: { title: 'Letter, shorter' }, body: 'Hi' } }, kept(artifactId, bodyVersion));
const read = (seq: number) => call(seq, 'Read', { file_path: 'a.md' }, 'text');

function rowsOf(messages: readonly Message[], toolCalls: 'hidden' | undefined = undefined) {
    const byId = new Map(messages.map(message => [message.id, message]));
    const getMessageById = (id: string) => byId.get(id) ?? null;
    const items = buildTranscriptTurns({ messageIdsOldestFirst: messages.map(({ id }) => id), messagesById: Object.fromEntries(byId),
        groupToolCalls: true, toolCallsGroupStrategy: 'consecutive_tools' })
        .map(turn => ({ kind: 'turn' as const, id: turn.id, turn }));
    const rows = buildTranscriptTurnUnits({ items: items as never, getMessageById, isGroupExpanded: () => false, collapsedPreviewCount: 0, toolCalls }) as TranscriptRowShellItem[];
    return placeAnswerResults({ items: items as never, rows, getMessageById });
}
const shape = (rows: readonly TranscriptRowShellItem[]) => rows.flatMap((row): readonly (string | string[])[] => row.kind === 'message' ? [row.messageId]
    : row.kind === 'tool-group-footer' ? ['steps']
        : row.kind === 'transcript-marker' && row.marker.type === 'results' ? [row.marker.results.map(({ artifactId, bodyVersion }) => `${artifactId}@${bodyVersion}`)] : []);

describe('placeAnswerResults', () => {
    it('stands everything one answer made on one sheet, under its folded steps and above its closing words', () => {
        const rows = rowsOf([user(1), read(2), publish(3, 'page', 'sale/index.html'), create(4, 'letter'), agent(5), user(6), publish(7, 'other', 'b.png'), agent(8)]);
        expect(shape(rows)).toEqual(['m1', 'steps', ['page@1', 'letter@1'], 'm5', 'm6', 'steps', ['other@1'], 'm8']);
        // Only the newest answer speaks for what comes next.
        expect(rows.flatMap(row => row.kind === 'transcript-marker' && row.marker.type === 'results' ? [row.marker.newest === true] : [])).toEqual([false, true]);
        expect(rows.find(row => row.kind === 'transcript-marker')).toMatchObject({ marker: { results: [
            { kind: 'artifact', artifactId: 'page', title: 'Title of page', sourcePath: 'sale/index.html' },
            { kind: 'artifact', artifactId: 'letter', title: 'Letter', mime: 'text/markdown' },
        ] } });
    });

    it('shows the newest version of an entry once, and keeps an entry from an earlier answer out', () => {
        const rows = rowsOf([user(1), create(2, 'letter'), agent(3), update(4, 'letter', 2), agent(5), user(6), update(7, 'letter', 3), agent(8)]);
        const sheets = shape(rows).filter(Array.isArray);
        expect(sheets).toEqual([['letter@2']]);
        expect(rows.find(row => row.kind === 'transcript-marker')).toMatchObject({ marker: { results: [{ title: 'Letter, shorter' }] } });
    });

    it('says what was checked on the version it shows, never what was checked on an earlier one', () => {
        const checks = [{ name: 'Links', outcome: 'failed' }, { name: 'Broken row' }];
        const saved = (seq: number, actionId: string, bodyVersion: number, extra: object) => call(seq, 'mcp__happier__action_execute',
            { actionId, input: { artifactId: 'letter', header: { title: 'Letter' }, body: 'Hi', ...extra } }, kept('letter', bodyVersion));
        const checksOf = (messages: readonly Message[]) => rowsOf(messages).flatMap(row => row.kind === 'transcript-marker' && row.marker.type === 'results'
            ? row.marker.results.map(result => result.checks ?? []) : []);
        const first = [user(1), saved(2, 'artifact.create', 1, { checks })];
        expect(checksOf([...first, agent(3)])).toEqual([[{ name: 'Links', outcome: 'failed' }]]);
        expect(checksOf([...first, saved(3, 'artifact.update', 2, {}), agent(4)])).toEqual([[]]);
    });

    it('still shows them when the person hides the steps, and keeps every row as it is when nothing was made', () => {
        expect(shape(rowsOf([user(1), agent(2), publish(3, 'page', 'a.html'), agent(4)], 'hidden'))).toEqual(['m1', 'm2', ['page@1'], 'm4']);
        expect(shape(rowsOf([user(1), publish(2, 'page', 'a.html', 'running')])).filter(Array.isArray)).toEqual([]);
    });
});
