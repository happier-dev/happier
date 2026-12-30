import { describe, expect, it } from 'vitest';
import { mapCodexRolloutEventToActions, projectCodexRolloutRecord } from './actions.js';

describe('mapCodexRolloutEventToActions', () => {
    it('extracts codex session id from session_meta', () => {
        const actions = mapCodexRolloutEventToActions(
            { type: 'session_meta', payload: { id: 'abc' } },
            { debug: false },
        );
        expect(actions).toEqual([{ type: 'codex-session-id', id: 'abc' }]);
    });

    it('maps user message to user-text (filters harness blobs by default)', () => {
        const actions = mapCodexRolloutEventToActions(
            {
                type: 'response_item',
                payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello' }] },
            },
            { debug: false },
        );
        expect(actions).toEqual([{ type: 'user-text', text: 'hello' }]);

        const filtered = mapCodexRolloutEventToActions(
            {
                type: 'response_item',
                payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions' }] },
            },
            { debug: false },
        );
        expect(filtered).toEqual([]);

        const debugFiltered = mapCodexRolloutEventToActions(
            {
                type: 'response_item',
                payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<subagent_notification>\n{}\n</subagent_notification>' }] },
            },
            { debug: true },
        );
        expect(debugFiltered).toEqual([]);

        const completionFromNotification = mapCodexRolloutEventToActions(
            {
                type: 'response_item',
                payload: {
                    type: 'message',
                    role: 'user',
                    content: [{ type: 'input_text', text: '<subagent_notification>\n{"agent_id":"thread_child","status":{"completed":"done"}}\n</subagent_notification>' }],
                },
            },
            { debug: false },
        );
        expect(completionFromNotification).toEqual([
            {
                type: 'subagent-complete',
                threadId: 'thread_child',
                status: 'completed',
                summaryText: 'done',
            },
        ]);
    });

    it('keeps a subagent completion quoted inside a user message', () => {
        const text = 'Explain "<subagent_notification>{"agent_id":"child","status":{"completed":"done"}}</subagent_notification>".';
        const actions = mapCodexRolloutEventToActions({
            type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] },
        }, { debug: false });
        expect(actions).toEqual([{ type: 'user-text', text }]);
    });

    it('maps assistant message to assistant-text', () => {
        const actions = mapCodexRolloutEventToActions(
            {
                type: 'response_item',
                payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hi' }] },
            },
            { debug: false },
        );
        expect(actions).toEqual([{ type: 'assistant-text', text: 'hi' }]);
    });

    // Schema-shaped controls: these are not captured native incident records.
    it.each(['system', 'developer'])('keeps %s instructions out of assistant output', (role) => {
        const projected = projectCodexRolloutRecord({ type: 'response_item', payload: {
            type: 'message', role, content: [{ type: 'input_text', text: 'Internal instructions' }],
        } }, { debug: true });
        expect(projected.disposition).toBe('known');
        expect(projected.actions.filter(action => action.type === 'assistant-text')).toEqual([]);
    });

    it('does not reinterpret an unknown message role as assistant output', () => {
        const projected = projectCodexRolloutRecord({ type: 'response_item', payload: {
            type: 'message', role: 'future-role', content: [{ type: 'output_text', text: 'Internal data' }],
        } }, { debug: false });
        expect(projected).toEqual({ disposition: 'unsupported', actions: [] });
    });

    it('maps collaboration events into synthetic subagent actions', () => {
        const spawnActions = mapCodexRolloutEventToActions(
            {
                type: 'event_msg',
                payload: {
                    type: 'collab_agent_spawn_end',
                    new_thread_id: 'thread_child',
                    new_agent_nickname: 'Lovelace',
                    new_agent_role: 'explorer',
                    prompt: 'inspect the repo',
                    model: 'gpt-6.2-sol',
                },
            },
            { debug: false },
        );

        expect(spawnActions).toEqual([
            {
                type: 'subagent-spawn',
                threadId: 'thread_child',
                nickname: 'Lovelace',
                role: 'explorer',
                prompt: 'inspect the repo',
                model: 'gpt-6.2-sol',
            },
        ]);

        const completionActions = mapCodexRolloutEventToActions(
            {
                type: 'event_msg',
                payload: {
                    type: 'collab_waiting_end',
                    agent_statuses: [
                        {
                            thread_id: 'thread_child',
                            status: { completed: 'done' },
                        },
                    ],
                },
            },
            { debug: false },
        );

        expect(completionActions).toEqual([
            {
                type: 'subagent-complete',
                threadId: 'thread_child',
                status: 'completed',
                summaryText: 'done',
            },
        ]);
    });

    it('maps exec_command function_call to Bash tool-call', () => {
        const actions = mapCodexRolloutEventToActions(
            {
                type: 'response_item',
                payload: {
                    type: 'function_call',
                    name: 'exec_command',
                    arguments: '{"cmd":"echo hi"}',
                    call_id: 'call_1',
                },
            },
            { debug: false },
        );

        expect(actions).toEqual([
            {
                type: 'tool-call',
                callId: 'call_1',
                name: 'Bash',
                input: { cmd: 'echo hi', _happier: { sessionMode: 'local_control' } },
            },
        ]);
    });

    it('maps canonical title-control function calls when debug is disabled', () => {
        const actions = mapCodexRolloutEventToActions(
            {
                type: 'response_item',
                payload: {
                    type: 'function_call',
                    name: 'session_title_set',
                    arguments: '{"title":"Runtime QA title"}',
                    call_id: 'call_title_1',
                },
            },
            { debug: false },
        );

        expect(actions).toEqual([
            {
                type: 'tool-call',
                callId: 'call_title_1',
                name: 'change_title',
                input: { title: 'Runtime QA title', _happier: { sessionMode: 'local_control' } },
            },
        ]);
    });

    it('maps MCP title-control aliases to canonical change_title when debug is disabled', () => {
        const actions = mapCodexRolloutEventToActions(
            {
                type: 'response_item',
                payload: {
                    type: 'function_call',
                    name: 'mcp__happy__change_title',
                    arguments: '{"title":"MCP Alias QA title"}',
                    call_id: 'call_title_mcp_1',
                },
            },
            { debug: false },
        );

        expect(actions).toEqual([
            {
                type: 'tool-call',
                callId: 'call_title_mcp_1',
                name: 'change_title',
                input: { title: 'MCP Alias QA title', _happier: { sessionMode: 'local_control' } },
                source: {
                    kind: 'mcp',
                    serverName: 'happy',
                    toolName: 'change_title',
                },
            },
        ]);
    });

    it('maps namespaced MCP function_call records from Codex rollout payloads', () => {
        const actions = mapCodexRolloutEventToActions(
            {
                type: 'response_item',
                payload: {
                    type: 'function_call',
                    name: 'js',
                    namespace: 'mcp__node_repl',
                    arguments: '{"code":"nodeRepl.write(1)"}',
                    call_id: 'call_namespace_1',
                },
            },
            { debug: false },
        );

        expect(actions).toEqual([
            {
                type: 'tool-call',
                callId: 'call_namespace_1',
                name: 'mcp__node_repl__js',
                input: { code: 'nodeRepl.write(1)', _happier: { sessionMode: 'local_control' } },
                source: {
                    kind: 'mcp',
                    serverName: 'node_repl',
                    toolName: 'js',
                },
            },
        ]);
    });

    it('maps injected Happier MCP server names without losing the server namespace', () => {
        const actions = mapCodexRolloutEventToActions(
            {
                type: 'response_item',
                payload: {
                    type: 'function_call',
                    name: 'mcp__happier__context7__resolve-library-id',
                    arguments: '{"libraryName":"react"}',
                    call_id: 'call_happier_context7_1',
                },
            },
            { debug: false },
        );

        expect(actions).toEqual([
            {
                type: 'tool-call',
                callId: 'call_happier_context7_1',
                name: 'mcp__happier__context7__resolve-library-id',
                input: { libraryName: 'react', _happier: { sessionMode: 'local_control' } },
                source: {
                    kind: 'mcp',
                    serverName: 'happier__context7',
                    toolName: 'resolve-library-id',
                },
            },
        ]);
    });

    it('maps apply_patch custom_tool_call to Patch tool-call with patch string', () => {
        const actions = mapCodexRolloutEventToActions(
            {
                type: 'response_item',
                payload: {
                    type: 'custom_tool_call',
                    name: 'apply_patch',
                    input: '*** Begin Patch\n*** End Patch',
                    call_id: 'call_2',
                },
            },
            { debug: false },
        );

        expect(actions).toEqual([
            {
                type: 'tool-call',
                callId: 'call_2',
                name: 'Patch',
                input: { patch: '*** Begin Patch\n*** End Patch', _happier: { sessionMode: 'local_control' } },
            },
        ]);
    });

    it('does not emit unknown debug-only tool calls when debug is disabled', () => {
        const actions = mapCodexRolloutEventToActions(
            {
                type: 'response_item',
                payload: {
                    type: 'function_call',
                    name: 'new_unknown_tool',
                    arguments: '{"foo":"bar"}',
                    call_id: 'call_dbg_1',
                },
            },
            { debug: false },
        );

        expect(actions).toEqual([]);
    });

    it('emits unknown debug-only tool calls when debug is enabled', () => {
        const actions = mapCodexRolloutEventToActions(
            {
                type: 'response_item',
                payload: {
                    type: 'function_call',
                    name: 'new_unknown_tool',
                    arguments: '{"foo":"bar"}',
                    call_id: 'call_dbg_1',
                },
            },
            { debug: true },
        );

        expect(actions).toEqual([
            {
                type: 'tool-call',
                callId: 'call_dbg_1',
                name: 'new_unknown_tool',
                input: { foo: 'bar', _happier: { sessionMode: 'local_control' } },
            },
        ]);
    });

    it('suppresses collaboration plumbing tool calls because synthetic subagent events replace them', () => {
        const actions = mapCodexRolloutEventToActions(
            {
                type: 'response_item',
                payload: {
                    type: 'function_call',
                    name: 'spawn_agent',
                    arguments: '{"role":"default"}',
                    call_id: 'call_spawn_1',
                },
            },
            { debug: true },
        );

        expect(actions).toEqual([
            {
                type: 'collaboration-tool-call',
                callId: 'call_spawn_1',
                name: 'spawn_agent',
                prompt: null,
                nickname: null,
                role: 'default',
            },
        ]);
    });

    it('maps custom_tool_call_output JSON string into parsed tool-result output', () => {
        const actions = mapCodexRolloutEventToActions(
            {
                type: 'response_item',
                payload: {
                    type: 'custom_tool_call_output',
                    call_id: 'call_3',
                    output: '{"ok":true}',
                },
            },
            { debug: false },
        );

        expect(actions).toEqual([{ type: 'tool-result', callId: 'call_3', output: { ok: true } }]);
    });

    it.each([
        { resultType: 'function_call_output', success: false, expectedIsError: true },
        { resultType: 'function_call_output', success: true, expectedIsError: false },
        { resultType: 'custom_tool_call_output', success: false, expectedIsError: true },
    ])('maps authoritative $resultType success=$success to isError=$expectedIsError', ({ resultType, success, expectedIsError }) => {
        const actions = mapCodexRolloutEventToActions(
            {
                type: 'response_item',
                payload: {
                    type: resultType,
                    call_id: 'call_result_1',
                    output: {
                        body: 'command output',
                        success,
                    },
                },
            },
            { debug: false },
        );

        expect(actions).toEqual([{
            type: 'tool-result',
            callId: 'call_result_1',
            output: { body: 'command output', success },
            isError: expectedIsError,
        }]);
    });

    it('emits debug action for unhandled payload type when debug is enabled', () => {
        const actions = mapCodexRolloutEventToActions(
            {
                type: 'response_item',
                payload: {
                    type: 'unknown_payload_type',
                },
            },
            { debug: true },
        );

        expect(actions).toEqual([
            {
                type: 'debug',
                message: 'unhandled rollout payload type: unknown_payload_type',
                value: { type: 'unknown_payload_type' },
            },
        ]);
    });

    it('keeps malformed response-item debug projection separate from strict admission', () => {
        const actions = mapCodexRolloutEventToActions(
            {
                type: 'response_item',
                payload: {},
            },
            { debug: true },
        );

        expect(actions).toEqual([
            {
                type: 'debug',
                message: 'unhandled rollout payload type: ',
                value: {},
            },
        ]);
    });
});
