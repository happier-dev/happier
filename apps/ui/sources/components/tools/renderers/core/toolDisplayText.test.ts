import { describe, expect, it } from 'vitest';
import type { ExternalSessionTranscriptRawMessageV1 } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import type { ToolCallMessage } from '@happier-dev/session-core/messages';
import { createTranscriptFindModel } from '@/components/sessions/transcript/find/useTranscriptFind';
import { makeToolCall } from '@/dev/testkit';
import { normalizeExternalSessionTranscriptMessages } from '@/sync/runtime/external/normalizeExternalSessionTranscriptMessages';
import { projectToolFindText } from './toolDisplayText';

describe('projectToolFindText', () => {
    it('indexes a question and answer once, without the hidden shell subtitle or status', () => {
        const question = 'Who gets the discount?';
        const choice = 'New customers';
        const tool = makeToolCall({ name: 'AskUserQuestion', state: 'completed', input: {
            questions: [{ question, options: [{ label: choice, description: 'Existing customers keep their price.' }] }],
        }, result: { answers: { [question]: choice } } });
        const blocks = projectToolFindText(tool, { toolViewTimelineChromeMode: 'activity_feed' });
        expect(blocks.filter(block => block.text === question).map(block => block.id)).toEqual(['tool-question-0-answer-label']);
        expect(blocks.filter(block => block.text === choice).map(block => block.id)).toEqual(['tool-question-0-answer']);
        expect(blocks.some(block => block.id === 'tool-status' || block.id === 'tool-subtitle')).toBe(false);
    });

    it.each(['running', 'completed'] as const)('matches the rendered Script child count while %s', async (state) => {
        const child: ToolCallMessage = {
            kind: 'tool-call', id: 'read', localId: null, createdAt: 1, children: [],
            tool: makeToolCall({ name: 'Read', state: 'running' }),
        };
        const tool = makeToolCall({
            name: 'Script', state, input: { code: 'return true' },
            result: state === 'completed' ? {
                calls: [{ tool: 'Read', status: 'completed' }, { tool: 'Grep', status: 'completed' }],
            } : undefined,
        });
        const message: ToolCallMessage = {
            kind: 'tool-call', id: 'script', localId: null, createdAt: 1, tool, children: [child],
        };
        const model = createTranscriptFindModel({
            readCorpus: () => ({
                messages: [message],
                displayContexts: new Map([[message.id, { messages: message.children }]]),
                history: { isLoaded: true, hasOlder: false, isLoadingOlder: false },
            }),
            loadPage: null,
            jumpToTarget: async () => ({ status: 'not-found', reason: 'unsupported' }),
            reveal: async () => {},
        });
        try {
            model.setQuery('1 tool call');
            await model.settled();
            expect(model.rowStore.getSnapshot(message.id)?.ranges('tool-subtitle'))
                .toEqual([expect.objectContaining({ start: 0, end: '1 tool call'.length })]);
            if (state === 'completed') {
                model.setQuery('2 tool calls');
                await model.settled();
                expect(model.rowStore.getSnapshot(message.id)).toBeNull();
            }
        } finally {
            model.dispose();
        }
    });

    it('projects a turn recap rather than the hidden Diff header and code body', () => {
        const tool = makeToolCall({ name: 'Diff', state: 'completed', input: {
            _happier: {
                v: 2, protocol: 'claude', rawToolName: 'Diff', canonicalToolName: 'Diff',
                sessionChangeScope: 'turn', turnId: 'turn-4', sessionId: 'session-1', provider: 'claude',
                source: 'canonical_diff_tool', confidence: 'exact', turnStatus: 'completed',
                seqRange: { startSeqInclusive: 10, endSeqInclusive: 20 },
            },
            files: [{ file_path: 'src/needle.ts', change_kind: 'modified', unified_diff: '--- a/src/needle.ts\n+++ b/src/needle.ts\n@@ -1 +1 @@\n-hidden raw old\n+hidden raw new\n' }],
        } });
        const blocks = projectToolFindText(tool);
        expect(blocks.find((block) => block.id === 'tool-title')).toBeUndefined();
        expect(blocks.some((block) => block.id === 'tool-turn-changes-title')).toBe(true);
        expect(blocks.map((block) => block.text).join('\n')).toContain('needle.ts');
        expect(blocks.map((block) => block.text).join('\n')).not.toContain('hidden raw');
        const emptyRecap = makeToolCall({ name: 'Diff', input: { _happier: tool.input._happier, files: [] } });
        expect(projectToolFindText(emptyRecap).some((block) => block.id === 'tool-title')).toBe(true);
    });

    it.each([
        { name: 'approval followed by another writer', status: 'completed', agent: true, foreignPath: 'foreign-new.txt' },
        { name: 'a stopped read-only turn', status: 'aborted', agent: false, foreignPath: 'foreign-new.txt' },
        { name: 'two writers on the same path', status: 'completed', agent: true, foreignPath: 'tracked.txt' },
        { name: 'another Session in the folder', status: 'completed', agent: false, foreignPath: 'other-session.txt' },
    ])('titles the recap from tool evidence after $name', ({ status, agent, foreignPath }) => {
        const files = [
            ...(agent ? [{ file_path: 'tracked.txt', source: 'provider_tool', unified_diff: '@@ -1 +1 @@\n-old\n+agent\n' }] : []),
            { file_path: foreignPath, source: 'scm_checkpoint', unified_diff: '@@ -1 +1,2 @@\n-old\n+agent\n+foreign\n' },
        ];
        const tool = makeToolCall({ name: 'Diff', state: 'completed', input: {
            _happier: {
                v: 2, protocol: 'claude', rawToolName: 'Diff', canonicalToolName: 'Diff',
                sessionChangeScope: 'turn', turnId: 'turn-4', sessionId: 'session-1', provider: 'claude',
                source: 'scm_checkpoint', confidence: 'exact', turnStatus: status,
                seqRange: { startSeqInclusive: 10, endSeqInclusive: 20 },
            },
            files,
        } });
        const blocks = new Map(projectToolFindText(tool).map(block => [block.id, block.text]));
        const mixed = agent && foreignPath === 'tracked.txt';
        expect(blocks.get('tool-turn-changes-title')).toBe(agent ? 'Edited 1 file' : '1 file changed');
        // The Agent's own lines, also in a file somebody else wrote to; without an Agent edit, what changed.
        expect(blocks.get('tool-turn-changes-added')).toBe(agent ? '+1' : '+2');
        expect(blocks.get('tool-turn-changes-file-0-added')).toBe(agent ? '+1' : '+2');
        expect(blocks.get('tool-turn-changes-count')).toBe('1 file');
        expect(blocks.get('tool-turn-changes-also')).toBe(agent && !mixed ? 'Also changed during this turn · 1 file' : undefined);
        expect(blocks.get(`tool-turn-changes-file-${agent && !mixed ? 1 : 0}-path`)).toBe(foreignPath);
    });
    it('excludes a specialized body when a terminal permission error replaces it', () => {
        const tool = makeToolCall({
            name: 'Bash', state: 'error', input: { command: 'hidden command' }, result: 'hidden result',
            permission: { id: 'permission', status: 'denied' },
        });
        const blocks = projectToolFindText(tool);
        expect(blocks.find((block) => block.id === 'tool-error-override')?.text).toBeTruthy();
        expect(blocks.filter((block) => block.kind === 'toolBody').map((block) => block.id)).toEqual(['tool-error-override']);
        expect(blocks.map((block) => block.text).join('\n')).not.toContain('hidden result');
    });

    it.each(['db_query', 'mcp__db__query'])('finds the complete unwrapped result of %s', (name) => {
        const tool = makeToolCall({ name, state: 'completed', input: {}, result: { value: '3 rows', _acp: {} } });
        const blocks = projectToolFindText(tool);
        expect(blocks.find((block) => block.id === 'tool-output')?.text).toBe('3 rows');
        expect(blocks.some((block) => block.text.includes('_acp'))).toBe(false);
    });

    it('finds the complete literal OpenCode output when its text looks like JSON', () => {
        const value = '{"text":"3 rows","diagnostic":"schema drift"}';
        const tool = makeToolCall({ name: 'db_query', state: 'completed', input: {}, result: {
            value, _happier: { v: 2, protocol: 'acp', provider: 'opencode', rawToolName: 'db_query', canonicalToolName: 'db_query' },
        } });
        expect(projectToolFindText(tool).find((block) => block.id === 'tool-output')?.text).toBe(value);
    });

    it.each(['other', 'mcp__db__query'])('finds ACP text-only content without matching its metadata for %s', (name) => {
        const tool = makeToolCall({ name, state: 'completed', input: {}, result: {
            output: [
                { type: 'content', content: { type: 'text', text: '3 rows' } },
                { type: 'content', content: { type: 'text', text: 'query complete' } },
            ],
            _acp: { kind: 'other' },
        } });
        const blocks = projectToolFindText(tool);
        expect(blocks.find((block) => block.id === 'tool-output')?.text).toBe('3 rows\nquery complete');
        expect(blocks.some((block) => block.text.includes('_acp'))).toBe(false);
    });

    it.each([
        { label: 'raw text', output: 'connection refused' },
        { label: 'content', output: [{ type: 'content', content: { type: 'text', text: 'connection refused' } }] },
    ])('finds the failed ACP output without matching its metadata ($label)', ({ output }) => {
        const tool = makeToolCall({ name: 'other', state: 'error', input: {}, result: {
            output, _acp: { kind: 'other' },
        } });
        const blocks = projectToolFindText(tool);
        expect(blocks.find((block) => block.id === 'tool-error-append')?.text).toBe('connection refused');
        expect(blocks.some((block) => block.text.includes('_acp'))).toBe(false);
    });

    it.each(['external page', 'imported Session'] as const)('finds text-only ACP replay output from an %s', (source) => {
        const rows = [false, true].flatMap<ExternalSessionTranscriptRawMessageV1>((failed, index) => {
            const callId = `query-${index}`;
            const text = failed ? 'connection refused' : 'query complete';
            const content = [{ type: 'content', content: { type: 'text', text } }];
            const output = source === 'external page' ? content : {
                value: content,
                _happier: { v: 2, protocol: 'acp', provider: 'gemini', rawToolName: 'other', canonicalToolName: 'other' },
            };
            return [
                { id: callId, raw: { role: 'agent', content: { type: 'acp', agentId: 'gemini', data: {
                    type: 'tool-call', callId, name: 'other', input: {},
                } } } },
                { id: `${callId}-result`, raw: { role: 'agent', content: { type: 'acp', agentId: 'gemini', data: {
                    type: 'tool-result', callId, output, isError: failed,
                } } } },
            ];
        });
        const messages = normalizeExternalSessionTranscriptMessages(rows);
        const calls = reducer(createReducer(), messages).messages.filter((message) => message.kind === 'tool-call');
        expect(calls.map(({ tool }) => projectToolFindText(tool)
            .find((block) => block.id === (tool.state === 'error' ? 'tool-error-append' : 'tool-output'))?.text))
            .toEqual(['query complete', 'connection refused']);
    });

    it('keeps structured ACP output alongside its text in Find', () => {
        const result = {
            output: [
                { type: 'content', content: { type: 'text', text: 'here is the change' } },
                { type: 'diff', path: '/workspace/config.txt', oldText: 'old', newText: 'new' },
            ],
            _acp: { kind: 'other' },
        };
        const tool = makeToolCall({ name: 'other', state: 'completed', input: {}, result });
        const output = projectToolFindText(tool).find((block) => block.id === 'tool-output')?.text;
        expect(output).toContain('here is the change');
        expect(output).toContain('/workspace/config.txt');
    });

    it('includes the exact JSON error appended by the common shell', () => {
        const result = { message: 'rendered failure', code: 'failure-code' };
        const tool = makeToolCall({ name: 'NewTool', state: 'error', input: {}, result });
        expect(projectToolFindText(tool).find((block) => block.id === 'tool-error-append')?.text).toBe(JSON.stringify(result, null, 2));
    });

    it('presents the canonical typed title error without the diagnostic envelope', () => {
        const tool = makeToolCall({ name: 'change_title', state: 'error', input: { title: 'Explore directory' }, result: {
            success: false, errorCode: 'change_title_failed', error: 'target_unavailable', errorMessage: 'target_unavailable',
            _happier: { v: 2, canonicalToolName: 'change_title' },
            _raw: { content: '{"error":"target_unavailable"}' }, _acp: {},
        } });
        const blocks = projectToolFindText(tool);
        expect(blocks.find((block) => block.id === 'tool-error-append')?.text).toBe('target_unavailable');
        expect(blocks.map((block) => block.text).join('\n')).not.toContain('_raw');
    });
});
