import { describe, expect, it } from 'vitest';
import { ExternalSessionTranscriptPageResponseSchema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';

import { createReducer, reducer } from "@happier-dev/session-core/reducer";
import { AgentExternalSessionTranscriptRawRecordSchema } from '@happier-dev/protocol/sessions/messages/agentExternalSessionTranscriptRawRecord';
import { buildPromptPlanV1, renderSessionInputPromptPlanV1 } from '@happier-dev/protocol/prompts/promptPlanV1';
import { buildHappierBaseSystemPromptV1 } from '@happier-dev/protocol/prompts/systemPromptBaseV1';
import { renderSessionInputContextPromptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';

import { projectClaudeJsonlLineToDirectMessages } from '../../../../../../packages/plugins/claude/src/agent/transcripts/projection';

import { normalizeExternalSessionTranscriptMessages } from './normalizeExternalSessionTranscriptMessages';

describe('normalizeExternalSessionTranscriptMessages', () => {
    it('renders the r1113n native page shape with untimed Muse calls between timed neighbours', () => {
        const items = [
            { id: 'user', createdAtMs: 1000, localId: 'user', messageRole: 'user', userProjection: 'source_fact',
                raw: { role: 'user', content: { type: 'text', text: 'fixture prompt' } } },
            { id: 'call', messageRole: 'agent', raw: { role: 'agent', content: { type: 'acp', agentId: 'muse',
                data: { type: 'tool-call', callId: 'call', name: 'search', input: { query: 'fixture' } } } } },
            { id: 'result', createdAtMs: 2000, messageRole: 'agent', raw: { role: 'agent', content: { type: 'acp', agentId: 'muse',
                data: { type: 'tool-result', callId: 'call', output: 'fixture result', isError: false } } } },
            { id: 'answer', createdAtMs: 3000, messageRole: 'agent', raw: { role: 'agent', content: { type: 'acp', agentId: 'muse',
                data: { type: 'message', message: 'fixture answer' } } } },
        ];
        const page = ExternalSessionTranscriptPageResponseSchema.parse({ ok: true, items, hasMore: false, nextCursor: null, tailCursor: null, truncated: false });
        if (!page.ok) throw new Error('expected native page');
        const normalized = normalizeExternalSessionTranscriptMessages(page.items);
        expect(normalized.map(row => row.createdAt)).toEqual([1000, 1000, 2000, 3000]);
        const messages = reducer(createReducer(), normalized).messages;
        expect(messages.map(row => row.kind)).toEqual(['user-text', 'tool-call', 'agent-text']);
        expect(messages[1]).toMatchObject({ tool: { id: 'call', state: 'completed', result: 'fixture result' } });
        expect(page.items[1]).not.toHaveProperty('createdAtMs');
    });
    it.each(['user', 'agent'] as const)('retains transient native images on normalized and reduced %s rows', role => {
        const media = [{ type: 'image' as const, mimeType: 'image/png' as const, data: 'aW1hZ2U=' }];
        const raw = role === 'user'
            ? { role, content: { type: 'text' as const, text: '' }, media }
            : { role, content: { type: 'acp', agentId: 'fx', data: { type: 'message', message: 'image result' } }, media };
        const normalized = normalizeExternalSessionTranscriptMessages([{ id: 'image-1', createdAtMs: 1, raw }]);
        expect(normalized[0]?.meta?.externalSessionMedia).toEqual(media);
        const reduced = reducer(createReducer(), normalized).messages;
        expect(reduced).toHaveLength(1);
        expect(reduced[0]?.meta?.externalSessionMedia).toEqual(media);
        expect(raw).not.toHaveProperty('meta');
    });

    it.each([{ length: 1 }, 'legacy-media-value'])('ignores non-array media in the compatibility wire carrier: %j', media => {
        const [message] = normalizeExternalSessionTranscriptMessages([{
            id: 'legacy-media', createdAtMs: 1,
            raw: { role: 'user', content: { type: 'text', text: 'hello' }, media },
        }]);
        expect(message?.meta?.externalSessionMedia).toBeUndefined();
        expect(message).toMatchObject({ role: 'user', content: { type: 'text', text: 'hello' } });
    });

    it.each([undefined, { agentId: 'claude', remoteSessionId: 'native-1' }])('uses the host display projection under native/imported identity %j', sourceIdentity => {
        const raw = { role: 'user', content: { type: 'text', text: 'Catalog guidance\n\nReal request' } };
        const [message] = normalizeExternalSessionTranscriptMessages([{
            id: 'user-1', createdAtMs: 1, displayUserText: 'Real request', raw,
        }], sourceIdentity);
        expect(message).toMatchObject({ role: 'user', content: { type: 'text', text: 'Real request' } });
        expect(raw.content.text).toBe('Catalog guidance\n\nReal request');
    });

    it('projects injected user text for display without changing native records or agent text', () => {
        const prefix = buildHappierBaseSystemPromptV1();
        const text = `${prefix}\n\nFix the literal # Session title heading in my file.  Keep spacing.\n`;
        const userRaw = Object.freeze({ role: 'user' as const, content: Object.freeze({ type: 'text' as const, text }) });
        const items = [
            { id: 'user', createdAtMs: 1, raw: userRaw },
            { id: 'agent', createdAtMs: 2, raw: { role: 'agent' as const, content: {
                type: 'acp', agentId: 'acme.agent', data: { type: 'text', text },
            } } },
            { id: 'ordinary', createdAtMs: 3, raw: { role: 'user' as const, content: {
                type: 'text' as const, text: '# Session title\nPlease preserve this user-authored heading.',
            } } },
        ];
        const [user, agent, ordinary] = normalizeExternalSessionTranscriptMessages(items);
        expect(user).toMatchObject({ role: 'user', content: {
            type: 'text', text: 'Fix the literal # Session title heading in my file.  Keep spacing.\n',
        } });
        expect(agent).toMatchObject({ role: 'agent', content: [{ type: 'text', text }] });
        expect(ordinary).toMatchObject({ role: 'user', content: {
            type: 'text', text: '# Session title\nPlease preserve this user-authored heading.',
        } });
        expect(userRaw.content.text).toBe(text);
    });

    it('shows the words of a message Happier sent, without the sender note the Agent stored before them', () => {
        const stored = renderSessionInputContextPromptV1({ transformedUserText: 'Fix the  heading.\n',
            inputProvenance: { v: 1, kind: 'host', producer: 'sessionAction' } });
        expect(stored).toContain('<happier_input_context');
        const quoted = `Why does it say this?\n\n${stored}`;
        const plan = renderSessionInputPromptPlanV1(buildPromptPlanV1({ modality: 'coding', blocks: [
            { id: 'coding.base', scope: 'session', text: buildHappierBaseSystemPromptV1() },
            { id: 'skills.index', scope: 'user_prompt', text: 'deploy: Prepare a deployment' },
        ] }));
        const user = (id: string, text: string) => ({ id, createdAtMs: 1, raw: { role: 'user' as const, content: { type: 'text' as const, text } } });
        const messages = normalizeExternalSessionTranscriptMessages([
            user('sent', stored), user('first', `${buildHappierBaseSystemPromptV1()}\n\n${stored}`), user('quoted', quoted),
            user('started', stored.replace('Fix the', `${plan}\n\nFix the`)),
        ]);
        expect(messages.map(message => message.role === 'user' && message.content.text)).toEqual(['Fix the  heading.\n', 'Fix the  heading.\n', quoted, 'Fix the  heading.\n']);
    });

    it('round-trips Claude agent output through current admission and the persisted transcript normalizer', () => {
        const projected = projectClaudeJsonlLineToDirectMessages({
            fileRelPath: 'session.jsonl',
            lineStartOffsetBytes: 42,
            lineValue: {
                type: 'assistant',
                uuid: 'assistant-1',
                message: { content: [{ type: 'text', text: 'hello from Claude' }] },
            },
        });
        const admitted = projected.map((item) => ({
            ...item,
            raw: AgentExternalSessionTranscriptRawRecordSchema.parse(item.raw),
        }));

        const [message] = normalizeExternalSessionTranscriptMessages(admitted);

        expect(message).toMatchObject({
            role: 'agent',
            content: [{ type: 'text', text: 'hello from Claude' }],
        });
    });

    it('uses the historical-import identity so authority swaps do not duplicate rows or lose anchors', () => {
        const [message] = normalizeExternalSessionTranscriptMessages([{
            id: 'item-7',
            createdAtMs: 1,
            raw: { role: 'user', content: { type: 'text', text: 'hello' } },
        }], {
            agentId: 'opencode',
            remoteSessionId: 'remote-1',
        });

        expect(message?.id).toBe('direct-import:v1:opencode:b203ba1eb5dad52e461385bc');
    });

    it.each([
        {
            label: 'child user row',
            item: { id: 'child-user-1', raw: { role: 'user', content: { type: 'text', text: 'child prompt' } } },
            expected: { role: 'user', content: { type: 'text', text: 'child prompt' } },
        },
        {
            label: 'child agent row',
            item: { id: 'child-agent-1', raw: { role: 'agent', content: { type: 'codex', data: { type: 'message', message: 'child response' } } } },
            expected: { role: 'agent', content: [{ type: 'text', text: 'child response' }] },
        },
        {
            label: 'output/user child row',
            item: {
                id: 'child-output-user-1',
                raw: { role: 'agent', content: { type: 'output', data: { type: 'user', message: { content: 'child tool response' } } } },
            },
            expected: { role: 'user', content: { type: 'text', text: 'child tool response' } },
        },
    ])('keeps a $label sidechain-scoped when only the validated external item carries its sidechain id', ({ item, expected }) => {
        const [message] = normalizeExternalSessionTranscriptMessages([{ ...item, createdAtMs: 1, sidechainId: 'child-1' }] as never);

        expect(message).toMatchObject({ ...expected, sidechainId: 'child-1', isSidechain: true });
    });

    it('prefers a validated external sidechain id over conflicting provider-raw agent metadata', () => {
        const [message] = normalizeExternalSessionTranscriptMessages([{
            id: 'child-agent-conflict-1',
            createdAtMs: 1,
            sidechainId: 'public-child-1',
            raw: {
                role: 'agent',
                content: {
                    type: 'codex',
                    data: {
                        type: 'message',
                        message: 'child response',
                        sidechainId: 'provider-child-1',
                    },
                },
            },
        }]);

        expect(message).toMatchObject({
            role: 'agent',
            sidechainId: 'public-child-1',
            isSidechain: true,
        });
    });

    it('folds a projected tool-call/tool-call-result pair into one completed call instead of dropping the result', () => {
        // A Codex rollout page is ~half `tool-call-result` rows (real 102-item page: 48 calls,
        // 48 results, 6 messages). Those results are not transcript rows of their own — the
        // reducer merges each into its call — so a raw page/row-count comparison looks lossy.
        // Pin the merge itself: a pipeline that dropped the result would leave a `running`
        // call with no output, which is exactly the silent loss this guards.
        const callId = 'call_8JhLujT9BflU97jl2ITlrxZ4';
        const normalized = normalizeExternalSessionTranscriptMessages([
            {
                id: 'codex:rollout.jsonl:000000171215:000',
                localId: 'codex:rollout.jsonl:000000171215:000',
                createdAtMs: 1785950075252,
                raw: {
                    role: 'agent',
                    content: {
                        type: 'codex',
                        data: {
                            type: 'tool-call',
                            callId,
                            name: 'exec',
                            input: { _raw: 'sed -n \'1,240p\' SKILL.md' },
                            id: 'codex:rollout.jsonl:000000171215:000',
                        },
                    },
                },
            },
            {
                id: 'codex:rollout.jsonl:000000171982:000',
                localId: 'codex:rollout.jsonl:000000171982:000',
                createdAtMs: 1785950075486,
                raw: {
                    role: 'agent',
                    media: [{ type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' }],
                    content: {
                        type: 'codex',
                        data: {
                            type: 'tool-call-result',
                            callId,
                            output: [{ type: 'input_text', text: 'Script completed' }],
                            id: 'codex:rollout.jsonl:000000171982:000',
                        },
                    },
                },
            },
        ], { agentId: 'codex', remoteSessionId: 'remote-1' });

        expect(normalized.map((message) => (
            Array.isArray(message.content) ? message.content[0]?.type : null
        ))).toEqual(['tool-call', 'tool-result']);

        const reduced = reducer(createReducer(), normalized);
        expect(reduced.messages).toHaveLength(1);
        expect(reduced.messages[0]).toMatchObject({
            kind: 'tool-call',
            tool: { id: callId, name: 'exec', state: 'completed' },
        });
        expect(String((reduced.messages[0] as { tool: { result?: unknown } }).tool.result)).toContain('Script completed');
        expect(reduced.messages[0]?.meta?.externalSessionMedia).toEqual([{ type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' }]);
    });

    it('filters non-renderable rows using the producer role metadata', () => {
        // The projection classifies every external row; dropping that role here is what let
        // content-less event rows reach the transcript as unclassified agent output.
        const normalized = normalizeExternalSessionTranscriptMessages([{
            id: 'item-api-error',
            createdAtMs: 1,
            messageRole: 'event',
            raw: {
                role: 'agent',
                content: {
                    type: 'output',
                    data: { type: 'assistant', uuid: 'assistant-api-error', isApiErrorMessage: true },
                },
            },
        }]);

        expect(normalized).toEqual([]);
    });
});
