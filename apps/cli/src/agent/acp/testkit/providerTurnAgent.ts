import { writeAcpTestAgentScript } from './subprocessHarness';

export function writeProviderTurnAgent(directory: string, options: Readonly<{
    settleToolDuringPrompt?: boolean;
    nativeBackground?: boolean;
    pendingPermissionOnHeldPrompt?: boolean;
    rawContinuationAfterPrompt?: boolean;
    firstPromptUpdates?: readonly Readonly<Record<string, unknown>>[];
    firstPromptError?: Readonly<{ code: number; message: string; data?: Readonly<{ code: string }> }>;
}> = {}): string {
    return writeAcpTestAgentScript({
        dir: directory, fileName: 'provider-turns.mjs',
        source: `
            let buffer = '';
            let turn = 0;
            let heldPrompt = null;
            let closes = 0;
            let loads = 0;
            let holdClose = false;
            let rejectClose = false;
            let holdLoad = false;
            let rejectLoad = false;
            let loadingRequest = null;
            let closingRequest = null;
            const awaiting = new Map();
            const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
            const ok = (id, result) => send({ jsonrpc: '2.0', id, result });
            const notify = update => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'owned', update } });
            process.stdin.on('data', chunk => {
                buffer += chunk.toString();
                const lines = buffer.split('\\n'); buffer = lines.pop() || '';
                for (const line of lines) {
                    if (!line.trim()) continue;
                    const message = JSON.parse(line);
                    if (!message.method && awaiting.has(message.id)) {
                        ok(awaiting.get(message.id), message.result ?? { error: message.error });
                        awaiting.delete(message.id); continue;
                    }
                    if (message.method === 'initialize') ok(message.id, {
                        protocolVersion: 1, authMethods: [],
                        agentInfo: { name: 'fixture', version: '1.5.14' },
                        agentCapabilities: { loadSession: true, sessionCapabilities: { close: {}, fork: {} } },
                    });
                    else if (message.method === 'session/new' || message.method === 'session/fork') ok(message.id, { sessionId: 'owned' });
                    else if (message.method === 'session/load') {
                        loads++;
                        if (rejectLoad) send({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Native reload rejected' } });
                        else if (holdLoad) loadingRequest = message.id;
                        else ok(message.id, {});
                    }
                    else if (message.method === 'session/close') {
                        closes++;
                        if (rejectClose) send({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Native close rejected' } });
                        else if (holdClose) closingRequest = message.id;
                        else ok(message.id, {});
                    } else if (message.method === 'test/hold-close') { holdClose = true; ok(message.id, {}); }
                    else if (message.method === 'test/reject-close') { rejectClose = true; ok(message.id, {}); }
                    else if (message.method === 'test/release-close') {
                        if (closingRequest !== null) ok(closingRequest, {});
                        closingRequest = null; holdClose = false; ok(message.id, {});
                    }
                    else if (message.method === 'test/reject-load') { rejectLoad = true; ok(message.id, {}); }
                    else if (message.method === 'test/hold-load') { holdLoad = true; ok(message.id, {}); }
                    else if (message.method === 'test/release-load') {
                        if (loadingRequest !== null) ok(loadingRequest, {});
                        loadingRequest = null; holdLoad = false; ok(message.id, {});
                    }
                    else if (message.method === 'session/prompt') {
                        const id = turn++ + ':background';
                        const firstPromptError = ${JSON.stringify(options.firstPromptError ?? null)};
                        if (turn === 1 && firstPromptError) {
                            send({ jsonrpc: '2.0', id: message.id, error: firstPromptError });
                            continue;
                        }
                        if (turn === 1) for (const update of ${JSON.stringify(options.firstPromptUpdates ?? [])}) notify(update);
                        notify({ sessionUpdate: 'tool_call', toolCallId: id, title: 'Bash', kind: 'execute', status: 'in_progress', rawInput: { command: 'fixture' } });
                        if (${options.settleToolDuringPrompt !== false}) {
                            notify({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed', rawOutput: 'started' });
                        }
                        if (${options.nativeBackground === true}) setTimeout(() => {
                            notify({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'failed', rawOutput: 'background command failed' });
                            notify({ sessionUpdate: 'tool_call', toolCallId: 'nested', title: 'Bash', kind: 'execute', status: 'pending' });
                            notify({ sessionUpdate: 'tool_call_update', toolCallId: 'nested', status: 'in_progress',
                                rawInput: { CommandLine: 'echo nested', WaitMsBeforeAsync: 500 } });
                            notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'AFTER_BACKGROUND' } });
                            notify({ sessionUpdate: 'usage_update', used: 10, size: 100 });
                        }, 40);

                        if (${options.rawContinuationAfterPrompt === true}) {
                            const text = value => ({ jsonrpc: '2.0', method: 'session/update', params: {
                                sessionId: 'owned', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } },
                            } });
                            process.stdout.write([
                                text('FOREGROUND'),
                                { jsonrpc: '2.0', id: message.id, result: { stopReason: 'end_turn' } },
                                text('CONTINUATION_ECHO'),
                            ].map(value => JSON.stringify(value)).join('\\n') + '\\n');
                            continue;
                        }
                        notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'FOREGROUND' } });
                        if (JSON.stringify(message.params.prompt).includes('HOLD_TURN')) {
                            heldPrompt = message.id;
                            if (${options.pendingPermissionOnHeldPrompt === true}) notify({
                                sessionUpdate: 'tool_call', toolCallId: '1:subagent-read',
                                title: 'Bash', kind: 'execute', status: 'pending', rawInput: { command: 'fixture' },
                            });
                        } else ok(message.id, { stopReason: 'end_turn' });
                    } else if (message.method === 'test/end-turn') {
                        if (heldPrompt !== null) ok(heldPrompt, { stopReason: 'end_turn' });
                        heldPrompt = null;
                        ok(message.id, {});
                    } else if (message.method === 'test/finish-nested') {
                        notify({ sessionUpdate: 'tool_call_update', toolCallId: 'nested', status: 'completed', rawOutput: 'nested finished' });
                        ok(message.id, {});
                    } else if (message.method === 'test/update') {
                        notify(message.params.update);
                        ok(message.id, {});
                    } else if (message.method === 'test/late') {
                        notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'LATE_FOREGROUND' } });
                        ok(message.id, {});
                    } else if (message.method === 'test/permission') {
                        awaiting.set('permission', message.id);
                        send({ jsonrpc: '2.0', id: 'permission', method: 'session/request_permission', params: {
                            sessionId: message.params.sessionId ?? 'owned',
                            toolCall: { toolCallId: message.params.toolCallId, title: 'Bash', kind: 'execute', rawInput: { command: 'fixture' } },
                            options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }, { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
                                ...(message.params.reusable ? [{ optionId: 'always', kind: 'allow_always', name: 'Always allow' }] : [])],
                        } });
                    } else if (message.method === 'test/elicitation') {
                        awaiting.set('elicitation', message.id);
                        send({ jsonrpc: '2.0', id: 'elicitation', method: 'elicitation/create', params: {
                            mode: 'form', sessionId: 'owned', toolCallId: message.params.toolCallId,
                            message: 'Continue?', requestedSchema: { type: 'object', properties: {} },
                        } });
                    } else if (message.method === 'test/write' || message.method === 'test/read') {
                        const write = message.method === 'test/write';
                        awaiting.set('filesystem', message.id);
                        send({ jsonrpc: '2.0', id: 'filesystem', method: write ? 'fs/write_text_file' : 'fs/read_text_file', params: {
                            sessionId: message.params.sessionId ?? 'owned', path: message.params.path,
                            ...(write ? { content: 'fixture' } : {}),
                        } });
                    } else if (message.method === 'test/status') ok(message.id, { pid: process.pid, closes, loads, prompts: turn });
                    else if (message.id !== undefined) ok(message.id, {});
                }
            });
        `,
    });
}
