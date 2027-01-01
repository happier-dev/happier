import { createServer, type RequestListener } from 'node:http';
import { spawn } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { createDeferred } from '@/testkit/async/deferred';

import { createStreamingSpeechTextChunker } from '@happier-dev/protocol/voice/speechText';
import { parseProviderCatalogResponse } from '@happier-dev/protocol/providers/catalog/response';
import { projectProviderCatalogProbeModelDescriptorV1 } from '@happier-dev/protocol/providers/catalog/merge';

import { DEFAULT_AGENT_ID } from '@happier-dev/protocol/agents/defaultAgent';
import { decodeVoiceAssistantActions, VOICE_ACTION_FUNCTION_NAME } from '@happier-dev/protocol/voice/actions';
import { formatVoiceToolResultsFollowUp, formatVoiceTurnContext } from '@happier-dev/protocol/voice/toolResultsChannel';

import { VoiceAgentManager } from '@/agent/voice/agent/VoiceAgentManager';
import { createBackgroundTaskRuntime } from '@/agent/runtime/bridges/executionRun/runtime/backgroundTaskRuntime';
import { bindDirectVoiceTurn } from '@/agent/voice/agent/directVoiceTurn';
import { AgentRuntimeDaemonServiceResponseV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { bindBackgroundTaskBrokerRequest, bindBackgroundTaskGeneration, bindBackgroundTaskStreamingGeneration, bindManagedBackgroundTaskBrokerRequest } from './backgroundTaskRequest';
import { readProviderBrokerGenerationRouteV1 } from './requestPolicyV1';

vi.mock('node:child_process', { spy: true });

async function withUpstream(handler: RequestListener, test: (endpointUrl: string) => Promise<void>) {
    const server = createServer(handler);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Loopback address unavailable');
        await test(`http://127.0.0.1:${address.port}/v1`);
    } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
}

const sse = (value: object | '[DONE]') => `data: ${typeof value === 'string' ? value : JSON.stringify(value)}\r\n\r\n`;
const chat = (delta: object, finish_reason: string | null = null) => ({ choices: [{ index: 0, delta, finish_reason }] });
const claudeDelta = (index: number, delta: object) => ({ type: 'content_block_delta', index, delta });
const claudeStart = (index: number, content_block: object) => ({ type: 'content_block_start', index, content_block });
it.each([
    [402, 'billing_error'],
    [401, 'provider_endpoint_unauthorized'],
    [429, 'provider_endpoint_rate_limited'],
    [503, 'provider_endpoint_unavailable'],
    [200, 'provider_probe_response_invalid'],
] as const)('reports an upstream %i in the Local Voice stream and accepts another turn on the same call', async (status, errorCode) => {
    let credited = false;
    await withUpstream((_request, response) => {
        if (credited) {
            response.writeHead(200, { 'content-type': 'text/event-stream' });
            response.end(sse(chat({ content: 'Ready again.' }, 'stop')) + sse('[DONE]'));
        } else {
            response.writeHead(status, { 'content-type': status === 200 ? 'text/event-stream' : 'application/json' });
            response.end(status === 200 ? 'data: {malformed}\r\n\r\n' : '{}');
        }
    }, async endpointUrl => {
        const direct = bindDirectVoiceTurn(tools => bindBackgroundTaskStreamingGeneration({
            route: readProviderBrokerGenerationRouteV1('openai-chat')!,
            modelId: 'selected-model',
            request: bindBackgroundTaskBrokerRequest({
                endpointUrl, credentialHeader: 'authorization', credentialValue: 'Bearer fixture',
            }),
            tools,
        }));
        const manager = new VoiceAgentManager({
            createRuntime: () => createBackgroundTaskRuntime('direct-voice', async () => {
                throw new Error('Expected the direct Voice stream');
            }, direct),
        });
        try {
            const { voiceAgentId } = await manager.start({
                backendTarget: { kind: 'builtInAgent', agentId: DEFAULT_AGENT_ID },
                chatModelId: 'chat', commitModelId: 'chat', permissionIntent: 'read-only',
                idleTtlSeconds: 60, initialContext: '', bootstrapMode: 'none',
            });
            async function turn(userText: string) {
                const { streamId } = await manager.startTurnStream({ voiceAgentId, userText });
                const events = [];
                let cursor = 0;
                for (;;) {
                    const page = await manager.readTurnStream({ voiceAgentId, streamId, cursor, waitForEvents: true });
                    events.push(...page.events);
                    if (page.done) return events;
                    cursor = page.nextCursor;
                }
            }
            const failure = (await turn('First turn')).find(event => event.t === 'error');
            expect(failure).toMatchObject({ errorCode, ...(status === 402 && {
                runtimeIssueV1: { failureCause: { httpStatus: 402, providerErrorCode: 'billing_error' } },
            }) });
            credited = true;
            expect(await turn('Try again')).toContainEqual(expect.objectContaining({
                t: 'voice_output', output: expect.objectContaining({ kind: 'turn_final', text: 'Ready again.' }),
            }));
        } finally {
            await manager.dispose();
        }
    });
});

const call = { type: 'function_call', id: 'item_1', call_id: 'call_1', name: 'action_execute', arguments: '' };
const tool = { name: 'action_execute', description: 'Execute a voice tool', inputSchema: { type: 'object' } };
const picture = { kind: 'image', mimeType: 'image/png', base64: 'AQID' } as const;
const followUpInstruction = 'Report the actual tool outcome.';
const fixtures = [
    {
        protocol: 'openai-chat', path: '/v1/chat/completions',
        question: { messages: [{ role: 'user', content: [{ type: 'text', text: 'First turn' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } }] }] },
        text: [chat({ content: 'Café is ready.' }), chat({ content: ' Next.' })],
        toolCall: [
            chat({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: tool.name, arguments: '{"value":' } }] }),
            chat({ tool_calls: [{ index: 0, function: { arguments: '42}' } }] }),
            chat({}, 'tool_calls'), '[DONE]',
        ],
        reply: [chat({ content: 'Done.' }, 'stop'), '[DONE]'],
        silent: [chat({}, 'stop'), '[DONE]'],
        refused: [chat({ refusal: 'Refused.' }, 'stop'), '[DONE]'],
        toolResult: { messages: expect.arrayContaining([
            { role: 'assistant', content: 'Café is ready. Next.', tool_calls: [{ id: 'call_1', type: 'function',
                function: { name: tool.name, arguments: '{"value":42}' } }] },
            { role: 'tool', tool_call_id: 'call_1', content: '{"ok":true}' },
            { role: 'user', content: followUpInstruction },
        ]) },
    },
    {
        protocol: 'openai-responses', path: '/v1/responses',
        question: { input: [{ role: 'user', content: [{ type: 'input_text', text: 'First turn' },
            { type: 'input_image', image_url: 'data:image/png;base64,AQID', detail: 'auto' }] }] },
        text: [{ type: 'response.output_text.delta', delta: 'Café is ready.' },
            { type: 'response.output_text.delta', delta: ' Next.' }],
        toolCall: [
            { type: 'response.output_item.added', output_index: 0, item: call },
            { type: 'response.function_call_arguments.delta', output_index: 0, item_id: call.id, delta: '{"value":' },
            { type: 'response.function_call_arguments.delta', output_index: 0, item_id: call.id, delta: '42}' },
            { type: 'response.output_item.done', output_index: 0, item: { ...call, arguments: '{"value":42}' } },
            { type: 'response.completed', response: { output: [{ ...call, arguments: '{"value":42}' }] } },
        ],
        reply: [{ type: 'response.output_text.delta', delta: 'Done.' },
            { type: 'response.completed', response: { output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] }] } }],
        silent: [{ type: 'response.completed', response: { output: [] } }],
        refused: [{ type: 'response.completed', response: { output: [{ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'Refused.' }] }] } }],
        toolResult: { store: false, input: expect.arrayContaining([
            { ...call, arguments: '{"value":42}' },
            { type: 'function_call_output', call_id: 'call_1', output: '{"ok":true}' },
            { role: 'user', content: followUpInstruction },
        ]) },
    },
    {
        protocol: 'anthropic', path: '/v1/messages',
        question: { messages: [{ role: 'user', content: [{ type: 'text', text: 'First turn' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AQID' } }] }] },
        text: [claudeStart(0, { type: 'text', text: '' }), claudeDelta(0, { type: 'text_delta', text: 'Café is ready.' }),
            claudeDelta(0, { type: 'text_delta', text: ' Next.' })],
        toolCall: [ { type: 'content_block_stop', index: 0 },
            claudeStart(1, { type: 'tool_use', id: 'call_1', name: tool.name, input: {} }),
            claudeDelta(1, { type: 'input_json_delta', partial_json: '{"value":' }),
            claudeDelta(1, { type: 'input_json_delta', partial_json: '42}' }),
            { type: 'content_block_stop', index: 1 }, { type: 'message_stop' } ],
        reply: [claudeStart(0, { type: 'text', text: 'Done.' }), { type: 'content_block_stop', index: 0 }, { type: 'message_stop' }],
        silent: [{ type: 'message_delta', delta: { stop_reason: 'end_turn' } }, { type: 'message_stop' }],
        refused: [{ type: 'message_delta', delta: { stop_reason: 'refusal' } }, { type: 'message_stop' }],
        toolResult: { messages: expect.arrayContaining([
            { role: 'assistant', content: [{ type: 'text', text: 'Café is ready. Next.' },
                { type: 'tool_use', id: 'call_1', name: tool.name, input: { value: 42 } }] },
            { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: '{"ok":true}' },
                { type: 'text', text: followUpInstruction }] },
        ]) },
    },
] as const;

const sentAction = { t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Please continue.' } };
const invalidListAction = { t: 'listSessions', args: { limit: 'invalid' } };
const localVoiceSeed = 'Remember that the desk is in the north room.';

function chatAction(id: string, action: object, textAfterTool?: string) {
    return [
        chat({ tool_calls: [{ index: 0, id, type: 'function',
            function: { name: VOICE_ACTION_FUNCTION_NAME, arguments: JSON.stringify(action) } }] }),
        ...(textAfterTool ? [chat({ content: textAfterTool })] : []),
        chat({}, 'tool_calls'),
        '[DONE]' as const,
    ];
}

const chatReply = (text?: string) => [chat(text ? { content: text } : {}, 'stop'), '[DONE]' as const];

async function withScriptedLocalVoice(
    protocol: 'openai-chat' | 'openai-responses' | 'anthropic',
    responses: ReadonlyArray<ReadonlyArray<object | '[DONE]'> | ((write: (frame: object) => void) => Promise<ReadonlyArray<object | '[DONE]'>>)>,
    test: (voice: {
        start: (userText: string) => ReturnType<VoiceAgentManager['startTurnStream']>;
        readPage: (streamId: string) => ReturnType<VoiceAgentManager['readTurnStream']>;
        read: (streamId: string) => Promise<Awaited<ReturnType<VoiceAgentManager['readTurnStream']>>['events']>;
        cancel: (streamId: string) => ReturnType<VoiceAgentManager['cancelTurnStream']>;
        requests: Array<{
            messages: Array<{ role: string; content: string; tool_call_id?: string }>;
            input?: unknown[];
        }>;
    }) => Promise<void>,
) {
    const requests: Parameters<typeof test>[0]['requests'] = [];
    await withUpstream(async (req, res) => {
        const bytes: Buffer[] = [];
        for await (const chunk of req) bytes.push(chunk);
        const script = responses[requests.length];
        requests.push(JSON.parse(Buffer.concat(bytes).toString()));
        if (!script) {
            res.writeHead(500).end();
            return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end((typeof script === 'function' ? await script(frame => { res.write(sse(frame)); }) : script).map(sse).join(''));
    }, async endpointUrl => {
        const direct = bindDirectVoiceTurn(tools => bindBackgroundTaskStreamingGeneration({
            route: readProviderBrokerGenerationRouteV1(protocol)!,
            modelId: 'selected-model',
            request: bindBackgroundTaskBrokerRequest({
                endpointUrl, credentialHeader: 'authorization', credentialValue: 'Bearer fixture',
            }),
            tools,
        }));
        const manager = new VoiceAgentManager({
            createRuntime: () => createBackgroundTaskRuntime('direct-voice', async () => {
                throw new Error('Expected the direct Voice stream');
            }, direct),
        });
        try {
            const { voiceAgentId } = await manager.start({
                backendTarget: { kind: 'builtInAgent', agentId: DEFAULT_AGENT_ID },
                chatModelId: 'chat', commitModelId: 'chat', permissionIntent: 'read-only',
                idleTtlSeconds: 60, initialContext: localVoiceSeed, bootstrapMode: 'none',
            });
            await test({
                start: userText => manager.startTurnStream({ voiceAgentId, userText }),
                readPage: streamId => manager.readTurnStream({ voiceAgentId, streamId, cursor: 0, waitForEvents: true }),
                async read(streamId) {
                    const events = [];
                    let cursor = 0;
                    for (;;) {
                        const page = await manager.readTurnStream({ voiceAgentId, streamId, cursor, waitForEvents: true });
                        events.push(...page.events);
                        if (page.done) return events;
                        cursor = page.nextCursor;
                    }
                },
                cancel: streamId => manager.cancelTurnStream({ voiceAgentId, streamId }),
                requests,
            });
        } finally {
            await manager.dispose();
        }
    });
}

type ScriptedVoice = Parameters<Parameters<typeof withScriptedLocalVoice>[2]>[0];
function voiceOutputs(events: Awaited<ReturnType<ScriptedVoice['read']>>) {
    expect(events).not.toContainEqual(expect.objectContaining({ t: 'error' }));
    return events.flatMap(event => event.t === 'voice_output' ? [event.output] : []);
}

describe('Local Voice Action speech and conversation history', () => {
    const claim = 'Sent. Thanks.';
    const responsesCall = { ...call, name: VOICE_ACTION_FUNCTION_NAME, arguments: JSON.stringify(sentAction) };
    const heard = 'I can help.';
    const reasoning = { type: 'reasoning', id: 'reasoning-1', summary: [], encrypted_content: 'encrypted' };
    const thinking = { type: 'thinking', thinking: 'Internal planning.', signature: 'signed' };
    const anthropicCall = { type: 'tool_use', id: 'send', name: VOICE_ACTION_FUNCTION_NAME, input: sentAction };
    const refused = { ok: false, errorCode: 'permission_denied' };
    it.each([
        ['openai-chat', [
            chat({ content: heard + ' ' }),
            ...chatAction('send', sentAction, claim),
        ], chatReply('The send request was refused.'), [
            { role: 'assistant', content: heard, tool_calls: [{ id: 'send', type: 'function',
                function: { name: VOICE_ACTION_FUNCTION_NAME, arguments: JSON.stringify(sentAction) } }] },
            { role: 'tool', tool_call_id: 'send', content: JSON.stringify(refused) },
        ]],
        ['openai-responses', [
            { type: 'response.output_text.delta', delta: heard + ' ' },
            { type: 'response.output_item.added', item: { ...responsesCall, arguments: '' } },
            { type: 'response.output_text.delta', delta: claim },
            { type: 'response.completed', response: { output: [reasoning,
                { type: 'message', role: 'assistant', phase: 'commentary',
                    content: [{ type: 'output_text', text: heard + ' ' }] },
                responsesCall, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: claim }] }] } },
        ], fixtures[1].reply, [
            reasoning,
            { role: 'assistant', content: heard, phase: 'commentary' },
            responsesCall,
            { type: 'function_call_output', call_id: responsesCall.call_id, output: JSON.stringify(refused) },
        ]],
        ['anthropic', [
            claudeStart(0, thinking), { type: 'content_block_stop', index: 0 },
            claudeStart(1, { type: 'text', text: heard + ' ' }), { type: 'content_block_stop', index: 1 },
            claudeStart(2, anthropicCall), { type: 'content_block_stop', index: 2 },
            claudeStart(3, { type: 'text', text: '' }), claudeDelta(3, { type: 'text_delta', text: claim }),
            { type: 'content_block_stop', index: 3 },
            { type: 'message_delta', delta: { stop_reason: 'tool_use' } }, { type: 'message_stop' },
        ], fixtures[2].reply, [
            { role: 'assistant', content: [thinking, { type: 'text', text: heard }, anthropicCall] },
            { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'send', content: JSON.stringify(refused) }] },
        ]],
    ] as const)('offers a tool and replays only the emitted speech (%s)', async (protocol, frames, reply, exchange) => {
        await withScriptedLocalVoice(protocol, [frames, reply], async voice => {
            const { streamId } = await voice.start('Send a message.');
            const output = voiceOutputs(await voice.read(streamId));
            const effect = output.find(item => item.kind === 'side_effect');
            expect(effect?.action).toEqual(sentAction);
            if (!effect) throw new Error('Expected the send Action');
            expect.soft(output.filter(item => item.kind === 'speech_segment').map(item => item.text)).toEqual([heard]);
            expect.soft(output).toContainEqual(expect.objectContaining({ kind: 'turn_final', text: heard }));
            const continued = await voice.start(formatVoiceToolResultsFollowUp({
                toolResults: [{ ...effect.action, result: refused }],
            }));
            expect(voiceOutputs(await voice.read(continued.streamId))).toContainEqual(
                expect.objectContaining({ kind: 'turn_final' }));
            const request = voice.requests[1];
            expect((request.input ?? request.messages).slice(1)).toEqual(exchange);
        });
    });

    it.each([
        { scenario: 'refusal', claimBeforeCall: false, results: [{ ok: false, errorCode: 'permission_denied' }] },
        { scenario: 'success', claimBeforeCall: true, results: [{ ok: true, status: 'accepted', localId: 'message-1' }] },
        { scenario: 'success then refusal', claimBeforeCall: false, results: [{ ok: true, status: 'accepted', localId: 'message-1' },
            { ok: false, errorCode: 'permission_denied' }] },
    ])('replays the tool outcomes and only the speech emitted before them ($scenario)', async ({ results, claimBeforeCall }) => {
        const premature = 'I sent the message';
        const actions = [sentAction, { ...sentAction, args: { ...sentAction.args, message: 'A second message.' } }];
        const calls = results.map((_, index) => ({
            id: `send-${index + 1}`, type: 'function',
            function: { name: VOICE_ACTION_FUNCTION_NAME, arguments: JSON.stringify(actions[index]) },
        }));
        const continuationText = results.at(-1)?.ok ? 'The message was accepted.' : 'The last request was refused.';
        await withScriptedLocalVoice('openai-chat', [
            [
                ...(claimBeforeCall ? [chat({ content: premature })] : []),
                chat({ tool_calls: calls.map((call, index) => ({ index, ...call })) }),
                ...(!claimBeforeCall ? [chat({ content: premature })] : []),
                chat({}, 'tool_calls'), '[DONE]',
            ],
            chatReply(continuationText),
            chatReply('That is what happened.'),
        ], async voice => {
            const first = await voice.start('Send a message.');
            const output = voiceOutputs(await voice.read(first.streamId));
            const effects = output.filter(item => item.kind === 'side_effect');
            expect(effects.map(effect => effect.action)).toEqual(actions.slice(0, results.length));
            expect.soft(output.filter(item => item.kind === 'speech_segment').map(item => item.text)).toEqual([]);
            expect.soft(output.find(item => item.kind === 'turn_final')?.text).toBe('');

            const continued = await voice.start(formatVoiceToolResultsFollowUp({
                toolResults: effects.map((effect, index) => ({ ...effect.action, result: results[index] })),
            }));
            expect(voiceOutputs(await voice.read(continued.streamId))).toContainEqual(
                expect.objectContaining({ kind: 'turn_final', text: continuationText }));
            const followUp = await voice.start('What happened?');
            expect(voiceOutputs(await voice.read(followUp.streamId))).toContainEqual(
                expect.objectContaining({ kind: 'turn_final', text: 'That is what happened.' }));

            expect(voice.requests).toHaveLength(3);
            const exchange = [
                { role: 'assistant', content: null, tool_calls: calls },
                ...calls.map(({ id }, index) => ({
                    role: 'tool', tool_call_id: id, content: JSON.stringify(results[index]),
                })),
            ];
            expect.soft(voice.requests[1].messages.slice(1)).toEqual(exchange);
            expect.soft(voice.requests[2].messages.slice(1)).toEqual([
                ...exchange, { role: 'assistant', content: continuationText },
                { role: 'user', content: expect.stringContaining('What happened?') },
            ]);
        });
    });

    it('retains a whole sentence emitted before a late tool call is refused', async () => {
        const firstSentence = 'I sent the message.';
        const releaseTool = createDeferred<void>();
        const refusal = { ok: false, errorCode: 'permission_denied' };
        await withScriptedLocalVoice('openai-chat', [
            async write => {
                write(chat({ content: firstSentence + ' ' }));
                await releaseTool.promise;
                return chatAction('late-send', sentAction);
            },
            chatReply('The send request was refused.'),
            chatReply('The message did not go through.'),
        ], async voice => {
            try {
                const first = await voice.start('Send a message.');
                const page = await voice.readPage(first.streamId);
                const speech = voiceOutputs(page.events).filter(item => item.kind === 'speech_segment');
                expect(page.done).toBe(false);
                expect(speech.map(item => item.text.trim())).toEqual([firstSentence]);

                releaseTool.resolve();
                const output = voiceOutputs(await voice.read(first.streamId));
                const effect = output.find(item => item.kind === 'side_effect');
                if (!effect) throw new Error('Expected the send Action');
                expect(output.filter(item => item.kind === 'speech_segment').map(item => item.text).join('').trim()).toBe(firstSentence);
                const continued = await voice.start(formatVoiceToolResultsFollowUp({
                    toolResults: [{ ...effect.action, result: refusal }],
                }));
                expect(voiceOutputs(await voice.read(continued.streamId))).toContainEqual(
                    expect.objectContaining({ kind: 'turn_final', text: 'The send request was refused.' }));
                const followUp = await voice.start('Did it go through?');
                voiceOutputs(await voice.read(followUp.streamId));
                for (const { messages } of voice.requests.slice(1)) {
                    expect.soft(messages.slice(1, 3)).toEqual([
                        { role: 'assistant', content: firstSentence, tool_calls: [{
                            id: 'late-send', type: 'function',
                            function: { name: VOICE_ACTION_FUNCTION_NAME, arguments: JSON.stringify(sentAction) },
                        }] },
                        { role: 'tool', tool_call_id: 'late-send', content: JSON.stringify(refusal) },
                    ]);
                }
            } finally {
                releaseTool.resolve();
            }
        });
    });

    it('does not speak a claim from a rejected repair', async () => {
        const invalid = chatAction('first', invalidListAction);
        await withScriptedLocalVoice('openai-chat', [invalid, [
            chat({ content: claim }),
            ...chatAction('second', invalidListAction),
        ]], async voice => {
            const { streamId } = await voice.start('List the Sessions.');
            const output = voiceOutputs(await voice.read(streamId));
            expect(output.some(item => item.kind === 'side_effect')).toBe(false);
            expect(output.filter(item => item.kind === 'speech_segment').map(item => item.text).join('')).not.toContain('Sent.');
        });
    });

    it('speaks the existing refusal when correction finishes without words or an Action', async () => {
        await withScriptedLocalVoice('openai-chat', [chatAction('first', invalidListAction), chatReply()], async voice => {
            const { streamId } = await voice.start('List the Sessions.');
            const output = voiceOutputs(await voice.read(streamId));
            const failure = decodeVoiceAssistantActions([invalidListAction]).assistantText;
            expect(output.filter(item => item.kind === 'speech_segment').map(item => item.text).join('')).toBe(failure);
            expect(output).toContainEqual(expect.objectContaining({ kind: 'turn_final', text: failure }));
        });
    });

    it('reseeds the next question when alternating invalid calls repeat', async () => {
        const other = { ...invalidListAction, args: { limit: 'still invalid' } };
        await withScriptedLocalVoice('openai-chat', [
            chatAction('first', invalidListAction), chatAction('different', other),
            chatAction('repeated', invalidListAction), chatReply('Ready again.'),
        ], async voice => {
            const rejected = await voice.start('List the Sessions.');
            expect(voiceOutputs(await voice.read(rejected.streamId)).some(item => item.kind === 'side_effect')).toBe(false);
            const next = await voice.start('What is in this room?');
            voiceOutputs(await voice.read(next.streamId));
            expect(voice.requests).toHaveLength(4);
            const messages = voice.requests[3].messages;
            expect(messages).toEqual([{ role: 'user', content: expect.stringContaining(localVoiceSeed) }]);
            expect(messages[0].content).toContain('What is in this room?');
        });
    });

    it('keeps the accepted seed and receipt once when a later repair is cancelled', async () => {
        const repairRequested = createDeferred<void>();
        const releaseRepair = createDeferred<void>();
        await withScriptedLocalVoice('openai-chat', [
            chatAction('sent', sentAction),
            chatAction('invalid-follow-up', invalidListAction),
            async () => {
                repairRequested.resolve();
                await releaseRepair.promise;
                return chatReply('A reply that should never be spoken.');
            },
            chatReply('Ready again.'),
        ], async voice => {
            try {
                const first = await voice.start('Send a message.');
                const effect = voiceOutputs(await voice.read(first.streamId)).find(item => item.kind === 'side_effect');
                if (!effect) throw new Error('Expected the send Action');
                const result = { ok: true, status: 'accepted', localId: 'local-send' };
                const continuation = await voice.start(formatVoiceToolResultsFollowUp({ toolResults: [{ ...effect.action, result }] }));
                await repairRequested.promise;
                const cancelled = voice.cancel(continuation.streamId);
                const output = voiceOutputs(await voice.read(continuation.streamId));
                await cancelled;
                expect(output).toContainEqual(expect.objectContaining({ kind: 'turn_cancelled' }));
                const next = await voice.start('What else is in this room?');
                voiceOutputs(await voice.read(next.streamId));
                const messages = voice.requests[3].messages;
                expect(messages.filter(message => message.content?.includes(localVoiceSeed))).toHaveLength(1);
                expect(messages.filter(message => message.content?.includes('Send a message.'))).toHaveLength(1);
                expect(messages.filter(message => message.role === 'tool')).toEqual([
                    { role: 'tool', tool_call_id: 'sent', content: JSON.stringify(result) },
                ]);
                expect(messages.at(-1)).toEqual({ role: 'user', content: expect.stringContaining('What else is in this room?') });
            } finally {
                releaseRepair.resolve();
            }
        });
    });
});


describe('Broker streaming generation', () => {
    it.each([
        { name: 'partial JSON', finish: 'length', partial: true },
        { name: 'complete JSON', finish: 'length', partial: false },
        { name: 'complete JSON with a normal finish', finish: 'tool_calls', partial: false },
    ])('admits a Local Voice Action only after a normal tool finish ($name)', async ({ finish, partial }) => {
        const action = {
            t: 'media.annotation.apply',
            args: {
                target: { kind: 'capture', captureRef: 'capture-1' },
                operations: [{ kind: 'mark.remove', id: 'earlier-arrow' }],
            },
        };
        const args = JSON.stringify(action);
        await withUpstream((_req, res) => {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.end([
                chat({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: {
                    name: 'happier_voice_action', arguments: partial ? args.slice(0, -1) : args,
                } }] }),
                chat({}, finish),
                '[DONE]' as const,
            ].map(sse).join(''));
        }, async endpointUrl => {
            const send = bindDirectVoiceTurn(tools => bindBackgroundTaskStreamingGeneration({
                route: readProviderBrokerGenerationRouteV1('openai-chat')!,
                modelId: 'selected-model',
                request: bindBackgroundTaskBrokerRequest({ endpointUrl, credentialHeader: 'authorization', credentialValue: 'Bearer fixture' }),
                tools,
            }));
            const answer = send({ userText: 'Remove the arrow.', prompt: 'Remove the arrow.', signal: new AbortController().signal });
            if (finish === 'tool_calls') {
                await expect(answer).resolves.toMatchObject({
                    actions: [{ t: 'action_execute', args: { actionId: action.t, input: action.args } }],
                });
            } else {
                await expect(answer).rejects.toMatchObject({ code: 'provider_probe_response_invalid' });
            }
        });
    });

    it.each(['identical', 'changed', 'alternating'] as const)(
        'settles a rejected Action batch based on whether the next attempt is %s', async scenario => {
            const invalid = { t: 'listSessions', args: { limit: 'not-a-number', query: 'open' } };
            const next = { args: { query: 'open', limit: scenario === 'identical' ? 'not-a-number' : 'still-not-a-number' }, t: invalid.t };
            const requests: { messages: { role: string; tool_call_id?: string; content: string }[] }[] = [];
            await withUpstream(async (req, res) => {
                const bytes: Buffer[] = [];
                for await (const chunk of req) bytes.push(chunk);
                requests.push(JSON.parse(Buffer.concat(bytes).toString()));
                res.writeHead(200, { 'content-type': 'text/event-stream' });
                if (requests.at(-1)?.messages.at(-1)?.content === 'Try something else.') {
                    res.end(sse(chat({ content: 'Ready again.' }, 'stop')) + sse('[DONE]'));
                } else if (requests.length <= 6) {
                    const action = requests.length === 1 || (scenario === 'alternating' && requests.length % 2 === 1)
                        ? invalid : next;
                    res.end([
                        chat({ tool_calls: [{ index: 0, id: `list-${requests.length}`, type: 'function', function: {
                            name: VOICE_ACTION_FUNCTION_NAME, arguments: JSON.stringify(action),
                        } }] }),
                        chat({}, 'tool_calls'),
                        '[DONE]' as const,
                    ].map(sse).join(''));
                } else {
                    res.end(sse(chat({ content: 'The model kept retrying.' }, 'stop')) + sse('[DONE]'));
                }
            }, async endpointUrl => {
                const send = bindDirectVoiceTurn(tools => bindBackgroundTaskStreamingGeneration({
                    route: readProviderBrokerGenerationRouteV1('openai-chat')!,
                    modelId: 'selected-model',
                    request: bindBackgroundTaskBrokerRequest({ endpointUrl, credentialHeader: 'authorization', credentialValue: 'Bearer fixture' }),
                    tools,
                }));
                const { text, actions } = await send({
                    userText: 'List the open Sessions.', prompt: 'List the open Sessions.', signal: new AbortController().signal,
                });
                const attemptedRounds = scenario === 'identical' ? 2 : 3;
                expect(requests.map(({ messages }) => messages.length)).toEqual(
                    Array.from({ length: attemptedRounds }, (_, index) => 1 + index * 3),
                );
                expect(actions).toEqual([]);
                expect(text).toBe(decodeVoiceAssistantActions([invalid]).assistantText);
                const repairs = requests.slice(1).map(({ messages }) => messages.filter(message => message.role === 'tool').at(-1));
                expect(repairs).toEqual(requests.slice(1).map((_, index) => expect.objectContaining({ tool_call_id: `list-${index + 1}` })));

                const recovery = await send({ userText: 'Try something else.', prompt: 'Try something else.', signal: new AbortController().signal });
                expect(recovery).toMatchObject({ text: 'Ready again.', actions: [] });
                expect(requests.at(-1)?.messages.at(-1)).toEqual({ role: 'user', content: 'Try something else.' });
            });
        },
    );

    it.each(['invalid last', 'invalid first', 'invalid alone', 'valid batch', 'silent after send', 'stop during repair', 'spoken repair', 'repair with Action'] as const)(
        'handles a direct Voice batch through the manager and broker (%s)', async scenario => {
            const send = { t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Please continue.' } };
            const list = { t: 'listSessions', args: { limit: 2 } };
            const malformed = { t: list.t, args: { limit: 'not-a-number' } };
            const sendCall = { id: 'initial-send', action: send };
            const invalidCall = { id: 'invalid-list', action: malformed };
            const calls = scenario === 'invalid alone' ? [invalidCall]
                : scenario === 'invalid first' ? [invalidCall, sendCall]
                  : scenario === 'valid batch' ? [sendCall, { id: 'initial-list', action: list }]
                    : scenario === 'silent after send' ? [sendCall]
                    : [sendCall, invalidCall];
            const readsStream = scenario === 'spoken repair' || scenario === 'repair with Action';
            const toolResponse = (batch: ReadonlyArray<{ id: string; action: typeof send | typeof list | typeof malformed }>) => [
                chat({ tool_calls: batch.map(({ id, action }, index) => ({
                    index, id, type: 'function', function: { name: VOICE_ACTION_FUNCTION_NAME, arguments: JSON.stringify(action) },
                })) }),
                chat({}, 'tool_calls'),
                '[DONE]' as const,
            ].map(sse).join('');
            const repairRequested = createDeferred<void>();
            const releaseFirstClause = createDeferred<void>();
            const releaseRepair = createDeferred<void>();
            const requests: { messages: { role: string; tool_call_id?: string; content: string }[] }[] = [];
            await withUpstream(async (req, res) => {
                const bytes: Buffer[] = [];
                for await (const chunk of req) bytes.push(chunk);
                requests.push(JSON.parse(Buffer.concat(bytes).toString()));
                res.writeHead(200, { 'content-type': 'text/event-stream' });
                if (requests.length === 1) {
                    if (readsStream) {
                        res.write(sse(chat({ content: 'Let me check, Sent' })));
                        await releaseFirstClause.promise;
                    }
                    res.end(toolResponse(readsStream ? [invalidCall] : calls));
                } else if (requests.length === 2 && scenario === 'silent after send') {
                    res.end(sse(chat({}, 'stop')) + sse('[DONE]'));
                } else if (requests.length === 2 && scenario !== 'valid batch') {
                    repairRequested.resolve();
                    if (scenario === 'stop during repair') await releaseRepair.promise;
                    if (scenario === 'spoken repair') {
                        res.end(sse(chat({ content: 'it failed.' }, 'stop')) + sse('[DONE]'));
                    } else if (scenario === 'repair with Action') {
                        res.end(sse(chat({ content: 'Sent. Thanks.' })) + toolResponse([{ id: 'repaired', action: send }]));
                    } else {
                        res.end(toolResponse([{ id: 'repaired', action: scenario === 'invalid alone' ? list : send }]));
                    }
                } else {
                    res.end(sse(chat({ content: 'Done.', }, 'stop')) + sse('[DONE]'));
                }
            }, async endpointUrl => {
                const direct = bindDirectVoiceTurn(tools => bindBackgroundTaskStreamingGeneration({
                    route: readProviderBrokerGenerationRouteV1('openai-chat')!,
                    modelId: 'selected-model',
                    request: bindBackgroundTaskBrokerRequest({
                        endpointUrl, credentialHeader: 'authorization', credentialValue: 'Bearer fixture',
                    }),
                    tools,
                }));
                const manager = new VoiceAgentManager({
                    createRuntime: () => createBackgroundTaskRuntime('direct-voice', async () => {
                        throw new Error('Expected the direct Voice stream');
                    }, direct),
                });
                const readResults = (requestIndex: number) => requests[requestIndex]?.messages
                    .filter(message => message.role === 'tool').slice(-calls.length)
                    .map(message => ({ id: message.tool_call_id, output: JSON.parse(message.content) }));
                const expectRefusal = () => {
                    expect(readResults(1)).toEqual(calls.map(({ id }) => ({
                        id,
                        output: id === invalidCall.id
                            ? expect.objectContaining({ ok: false, errorCode: 'invalid_parameters',
                                details: { issues: [expect.objectContaining({ path: ['limit'] })] } })
                            : expect.objectContaining({ ok: false, error: expect.stringMatching(/another call.*invalid/i) }),
                    })));
                };
                try {
                    const { voiceAgentId } = await manager.start({
                        backendTarget: { kind: 'builtInAgent', agentId: DEFAULT_AGENT_ID },
                        chatModelId: 'chat', commitModelId: 'chat', permissionIntent: 'read-only',
                        idleTtlSeconds: 60, initialContext: '', bootstrapMode: 'none',
                    });
                    if (readsStream) {
                        async function readTurn(userText: string, beforeFinish?: (speech: string[]) => void) {
                            const { streamId } = await manager.startTurnStream({ voiceAgentId, userText });
                            const output = [];
                            let cursor = 0;
                            for (;;) {
                                const page = await manager.readTurnStream({ voiceAgentId, streamId, cursor, waitForEvents: true });
                                cursor = page.nextCursor;
                                output.push(...page.events.flatMap(event => event.t === 'voice_output' ? [event.output] : []));
                                const speech = output.flatMap(event => event.kind === 'speech_segment' ? [event.text] : []);
                                if (!page.done && speech.length && beforeFinish) {
                                    beforeFinish(speech);
                                    beforeFinish = undefined;
                                }
                                if (page.done) return output;
                            }
                        }
                        const output = await readTurn('Continue the work.', speech => {
                            expect(speech[0]?.trim()).toBe('Let me check,');
                            expect(requests).toHaveLength(1);
                            releaseFirstClause.resolve();
                        });
                        const effects = output.filter(event => event.kind === 'side_effect');
                        const speech = output.flatMap(event => event.kind === 'speech_segment' ? [event.text] : []).join('');
                        expect(speech).not.toContain('Sent.');
                        if (scenario === 'repair with Action') {
                            expect(effects).toEqual([expect.objectContaining({ action: send })]);
                            expect(output.at(-1)).toMatchObject({ kind: 'turn_final', text: '' });
                            const outcome = await readTurn(formatVoiceToolResultsFollowUp({
                                toolResults: [{ ...effects[0].action, result: { ok: true, status: 'accepted', localId: 'accepted-send' } }],
                            }));
                            expect(outcome.at(-1)).toMatchObject({ kind: 'turn_final', text: 'Done.' });
                            expect(readResults(2)).toContainEqual({ id: 'repaired',
                                output: { ok: true, status: 'accepted', localId: 'accepted-send' } });
                        } else {
                            expect(effects).toEqual([]);
                            expect(speech).toMatch(/^Let me check,\s*it failed\.$/);
                        }
                        return;
                    }
                    const answer = manager.sendTurn({ voiceAgentId, userText: 'Continue the work.' });
                    if (scenario === 'stop during repair') {
                        const first = await Promise.race([
                            repairRequested.promise.then(() => 'repair requested'),
                            answer.then(() => 'action emitted'),
                        ]);
                        expect(first).toBe('repair requested');
                        expectRefusal();
                        const cancelled = expect(answer).rejects.toBeDefined();
                        await manager.stop({ voiceAgentId });
                        releaseRepair.resolve();
                        await cancelled;
                        return;
                    }

                    const expected = scenario === 'valid batch' ? [send, list]
                        : [scenario === 'invalid alone' ? list : send];
                    const { actions } = await answer;
                    expect(actions).toEqual(expected);
                    if (scenario !== 'valid batch' && scenario !== 'silent after send') expectRefusal();
                    else expect(requests).toHaveLength(1);
                    const clientResults = expected.map(action => ({ ...action, result: { ok: true, action: action.t } }));
                    await expect(manager.sendTurn({ voiceAgentId, userText: formatVoiceToolResultsFollowUp({
                        toolResults: actions?.map((action, index) => ({ ...action, result: clientResults[index].result })) ?? [],
                    }) })).resolves.toEqual({ assistantText: scenario === 'silent after send' ? '' : 'Done.' });
                    const lastResults = requests.at(-1)?.messages.filter(message => message.role === 'tool').slice(-expected.length);
                    const resultIds = scenario === 'valid batch' ? ['initial-send', 'initial-list']
                        : scenario === 'silent after send' ? ['initial-send'] : ['repaired'];
                    expect(lastResults?.map(message => [message.tool_call_id, JSON.parse(message.content)]))
                        .toEqual(clientResults.map(({ result }, index) => [resultIds[index], result]));
                    if (scenario === 'silent after send') {
                        await expect(manager.sendTurn({ voiceAgentId, userText: 'What time is it?' }))
                            .resolves.toEqual({ assistantText: 'Done.' });
                        expect(requests[2]?.messages).not.toContainEqual({ role: 'assistant', content: null });
                    }
                } finally {
                    releaseFirstClause.resolve();
                    releaseRepair.resolve();
                    await manager.dispose();
                }
            });
        },
    );

    it.each(['silent', 'canceled'] as const)('keeps completed effects across a %s Action repair', async outcome => {
        const send = { t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Please continue.' } };
        const invalid = { t: 'listSessions', args: { limit: 'not-a-number' } };
        const receipt = { ok: true, localId: 'original-send-receipt' };
        const repairRequested = createDeferred<void>();
        const releaseRepair = createDeferred<void>();
        const requests: { messages: { role: string; tool_call_id?: string; content: string }[] }[] = [];
        await withUpstream(async (req, res) => {
            const bytes: Buffer[] = [];
            for await (const chunk of req) bytes.push(chunk);
            requests.push(JSON.parse(Buffer.concat(bytes).toString()));
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            const round = requests.length;
            if (round <= 2 || (round === 3 && outcome === 'canceled')) {
                const action = round === 1 ? send : round === 2 ? invalid : { ...invalid, args: { limit: 'still-invalid' } };
                res.end(sse(chat({ tool_calls: [{ index: 0,
                    id: round === 1 ? 'sent' : round === 2 ? 'rejected' : 'rejected-again', type: 'function', function: {
                        name: VOICE_ACTION_FUNCTION_NAME, arguments: JSON.stringify(action),
                    },
                }] }, 'tool_calls')) + sse('[DONE]'));
            } else if (round === (outcome === 'canceled' ? 4 : 3)) {
                repairRequested.resolve();
                if (outcome === 'canceled') await releaseRepair.promise;
                res.end(sse(chat({}, 'stop')) + sse('[DONE]'));
            } else {
                res.end(sse(chat({ content: 'Ready again.' }, 'stop')) + sse('[DONE]'));
            }
        }, async endpointUrl => {
            const direct = bindDirectVoiceTurn(tools => bindBackgroundTaskStreamingGeneration({
                route: readProviderBrokerGenerationRouteV1('openai-chat')!,
                modelId: 'selected-model',
                request: bindBackgroundTaskBrokerRequest({ endpointUrl, credentialHeader: 'authorization', credentialValue: 'Bearer fixture' }),
                tools,
            }));
            const manager = new VoiceAgentManager({
                createRuntime: () => createBackgroundTaskRuntime('direct-voice', async () => {
                    throw new Error('Expected the direct Voice stream');
                }, direct),
            });
            try {
                const { voiceAgentId } = await manager.start({
                    backendTarget: { kind: 'builtInAgent', agentId: DEFAULT_AGENT_ID },
                    chatModelId: 'chat', commitModelId: 'chat', permissionIntent: 'read-only',
                    idleTtlSeconds: 60, initialContext: '', bootstrapMode: 'none',
                });
                const first = await manager.sendTurn({ voiceAgentId, userText: 'Send the request.' });
                expect(first.actions).toEqual([send]);
                const { streamId } = await manager.startTurnStream({ voiceAgentId, userText: formatVoiceToolResultsFollowUp({
                    toolResults: first.actions!.map(action => ({ ...action, result: receipt })),
                }) });
                await repairRequested.promise;
                if (outcome === 'canceled') {
                    await expect(manager.cancelTurnStream({ voiceAgentId, streamId })).resolves.toEqual({ ok: true });
                    releaseRepair.resolve();
                } else {
                    let cursor = 0;
                    for (;;) {
                        const page = await manager.readTurnStream({ voiceAgentId, streamId, cursor, waitForEvents: true });
                        if (page.done) {
                            expect(page.terminalEvent).toMatchObject({ t: 'voice_output', output: { kind: 'turn_final' } });
                            break;
                        }
                        cursor = page.nextCursor;
                    }
                }
                await expect(manager.sendTurn({ voiceAgentId, userText: 'What happened earlier?' }))
                    .resolves.toEqual({ assistantText: 'Ready again.' });
                expect(requests).toHaveLength(outcome === 'canceled' ? 5 : 4);
                const repair = requests.at(-2)!.messages;
                expect(repair.filter(message => message.role === 'tool').map(message => message.tool_call_id)).toEqual(
                    outcome === 'canceled' ? ['sent', 'rejected', 'rejected-again'] : ['sent', 'rejected'],
                );
                const next = requests.at(-1)!.messages;
                expect(next.filter(message => message.role === 'tool')).toEqual([
                    { role: 'tool', tool_call_id: 'sent', content: JSON.stringify(receipt) },
                ]);
                expect(JSON.stringify(next)).not.toContain('not-a-number');
                expect(next).not.toContainEqual(repair.at(-1));
            } finally {
                releaseRepair.resolve();
                await manager.dispose();
            }
        });
    });

    it('sends fresh pictures only for a probed picture model across the attached Runner relay', async () => {
        const bodies: unknown[] = [];
        await withUpstream(async (req, res) => {
            const bytes: Buffer[] = [];
            for await (const chunk of req) bytes.push(chunk);
            bodies.push(JSON.parse(Buffer.concat(bytes).toString()));
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.end(sse(chat({ content: 'Ready.' }, 'stop')) + sse('[DONE]'));
        }, async endpointUrl => {
            const signal = new AbortController().signal;
            const probe = parseProviderCatalogResponse('openai-models', { data: [
                { id: 'picture-model', architecture: { input_modalities: ['text', 'image'] } },
                { id: 'text-model', architecture: { input_modalities: ['text'] } },
            ] });
            for (const candidate of probe.models) {
                const model = projectProviderCatalogProbeModelDescriptorV1(candidate);
                const owner = bindBackgroundTaskGeneration({
                    route: readProviderBrokerGenerationRouteV1('openai-chat')!, modelId: model.id,
                    imageInput: model.capabilities?.imageInput,
                    request: bindBackgroundTaskBrokerRequest({ endpointUrl, credentialHeader: 'authorization', credentialValue: 'Bearer fixture' }),
                });
                const relay = await owner.openStreamingEndpoint!(signal);
                try {
                    const response = AgentRuntimeDaemonServiceResponseV1Schema.parse(JSON.parse(JSON.stringify({
                        ok: true, result: { kind: 'execution_run.provider.prepared', ok: true, voiceStreamingEndpoint: relay.endpoint,
                            environmentOverlay: [], additionalRedactionValues: [] },
                    })));
                    if (!response.ok || response.result.kind !== 'execution_run.provider.prepared' ||
                        !response.result.ok || !response.result.voiceStreamingEndpoint) throw new Error('Expected Runner relay');
                    const endpoint = response.result.voiceStreamingEndpoint;
                    const runner = bindBackgroundTaskGeneration({ ...endpoint, request: bindBackgroundTaskBrokerRequest(endpoint) });
                    const send = runner.createStreaming!([]);
                    await send({ text: 'First turn', signal, ...(runner.imageDestination ? { images: [picture] } : {}) });
                    if (model.id === 'picture-model') {
                        await send({ text: 'Next utterance', signal, ...(runner.imageDestination ? { images: [{ ...picture, base64: 'BAUG' }] } : {}) });
                        await send({ text: 'Sharing stopped', signal });
                    }
                } finally {
                    await relay.cleanup();
                }
            }
        });
        expect(bodies).toHaveLength(4);
        expect(bodies[0]).toMatchObject({ model: 'picture-model', ...fixtures[0].question });
        expect(bodies[1]).toMatchObject({ messages: expect.arrayContaining([
            { role: 'user', content: [{ type: 'text', text: 'Next utterance' },
                { type: 'image_url', image_url: { url: 'data:image/png;base64,BAUG' } }] },
        ]) });
        expect(bodies[3]).toMatchObject({ model: 'text-model', messages: [{ role: 'user', content: 'First turn' }] });
        expect(JSON.stringify(bodies.slice(1))).not.toContain(picture.base64);
        expect(JSON.stringify(bodies.slice(2))).not.toContain('BAUG');
    });

    it.each(fixtures)('accepts silence in a finished $protocol tool continuation only', async fixture => {
        let responseIndex = 0;
        const responses = [
            fixture.silent, [...fixture.text, ...fixture.toolCall], fixture.silent.slice(0, -1), fixture.refused, fixture.silent, fixture.reply,
        ];
        await withUpstream((_req, res) => {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.end(responses[responseIndex++]?.map(sse).join(''));
        }, async endpointUrl => {
            const signal = new AbortController().signal;
            const send = bindBackgroundTaskStreamingGeneration({
                route: readProviderBrokerGenerationRouteV1(fixture.protocol)!, modelId: 'selected-model', tools: [tool],
                request: bindBackgroundTaskBrokerRequest({
                    endpointUrl, credentialHeader: 'authorization', credentialValue: 'Bearer fixture',
                }),
            });
            const continuation = { toolResults: [{ id: 'call_1', output: '{"ok":true}' }], signal };
            const invalid = { code: 'provider_probe_response_invalid' };
            await expect(send({ text: 'First utterance', signal })).rejects.toMatchObject(invalid);
            await expect(send({ text: 'Run the Action.', signal })).resolves.toMatchObject({
                toolCalls: [expect.objectContaining({ id: 'call_1' })],
            });
            await expect(send(continuation)).rejects.toMatchObject(invalid);
            await expect(send(continuation)).rejects.toMatchObject(invalid);
            await expect(send(continuation)).resolves.toEqual({ text: '', toolCalls: [] });
            await expect(send({ text: 'Next utterance', signal })).resolves.toEqual({ text: 'Done.', toolCalls: [] });
        });
    });

    it.each(fixtures)('streams $protocol and continues with the correlated tool result', async fixture => {
        const requests: Array<{ path: string | undefined; credential: string | undefined }> = [];
        const bodies: unknown[] = [];
        const reply = createDeferred<void>();
        const speech: string[] = [];
        const chunks = createStreamingSpeechTextChunker();
        await withUpstream(async (req, res) => {
            requests.push({ path: req.url, credential: req.headers.authorization });
            const bytes: Buffer[] = [];
            for await (const chunk of req) bytes.push(chunk);
            bodies.push(JSON.parse(Buffer.concat(bytes).toString()));
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            if (bodies.length === 1) {
                const textFrames = Buffer.from(fixture.text.map(sse).join(''));
                const split = textFrames.indexOf(Buffer.from('é')) + 1;
                res.write(textFrames.subarray(0, split));
                res.write(textFrames.subarray(split));
                await reply.promise;
                res.end(fixture.toolCall.map(sse).join(''));
            } else {
                res.end(fixture.reply.map(sse).join(''));
            }
        }, async endpointUrl => {
            const signal = new AbortController().signal;
            const credential = 'Bearer requester-fixture';
            const local = bindBackgroundTaskBrokerRequest({ endpointUrl, credentialHeader: 'authorization', credentialValue: credential });
            const request = fixture.protocol === 'openai-responses' ? bindManagedBackgroundTaskBrokerRequest({
                endpointUrl, signal,
                request: async input => {
                    const requestSignal = input.signal;
                    if (!(requestSignal instanceof AbortSignal)) throw new TypeError('Expected the managed request to carry a Node AbortSignal');
                    const response = await local(input.pathAndQuery, { method: input.method, headers: input.headers,
                        body: Buffer.from(input.body ?? []), signal: requestSignal });
                    return { ok: response.ok, status: response.status, statusText: response.statusText,
                        headers: Object.fromEntries(response.headers), body: response.body };
                },
            }) : local;
            const send = bindBackgroundTaskStreamingGeneration({
                route: readProviderBrokerGenerationRouteV1(fixture.protocol)!, request, modelId: 'selected-model', tools: [tool],
            });
            const pending = send({ text: 'First turn', images: [picture], signal, onTextDelta: delta => {
                speech.push(...chunks.push(delta));
            } });
            const settled = pending.then(() => 'stream ended', error => error);
            try {
                await Promise.race([
                    vi.waitFor(() => expect(speech).toEqual(['Café is ready.'])),
                    settled.then(outcome => { throw outcome; }),
                ]);
            } finally {
                reply.resolve();
            }
            const result = await pending;
            expect(result).toEqual({ text: 'Café is ready. Next.', toolCalls: [{ id: 'call_1', name: tool.name, args: { value: 42 } }] });
            await expect(send({ toolResults: [{ id: 'call_1', output: '{"ok":true}' }], followUpInstruction, signal }))
                .resolves.toEqual({ text: 'Done.', toolCalls: [] });
            await expect(send({ text: 'Next utterance', signal })).resolves.toEqual({ text: 'Done.', toolCalls: [] });
            expect(bodies[0]).toMatchObject({ model: 'selected-model', stream: true, tools: [expect.objectContaining({})] });
            expect(bodies[0]).toMatchObject(fixture.question);
            expect(bodies[1]).toMatchObject(fixture.toolResult);
            expect(JSON.stringify(bodies.slice(1))).not.toContain(picture.base64);
            const followUpBody = bodies[1] as { input?: unknown[]; messages?: unknown[] };
            if (fixture.protocol !== 'anthropic') {
                expect((followUpBody.input ?? followUpBody.messages)?.at(-1)).toEqual({ role: 'user', content: followUpInstruction });
            }
            expect(JSON.stringify(bodies[2])).toContain('First turn');
            expect(JSON.stringify(bodies[2])).toContain('Next utterance');
            expect(requests).toEqual(Array(3).fill({ path: fixture.path, credential }));
            expect(spawn).not.toHaveBeenCalled();
        });
    });

    it.each(['before continuation', 'after daemon admission', 'after a failed POST'] as const)(
        'answers the next Local Voice question with the completed Action %s',
        async boundary => {
            const finishPreparation = createDeferred<void>();
            const preparationStarted = createDeferred<void>();
            const action = { t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Please run the tests' } };
            const bodies: Array<{ messages: Array<Record<string, unknown>> }> = [];
            let holdPreparation = false;
            await withUpstream(async (req, res) => {
                const bytes: Buffer[] = [];
                for await (const chunk of req) bytes.push(chunk);
                bodies.push(JSON.parse(Buffer.concat(bytes).toString()));
                if (boundary === 'after a failed POST' && bodies.length === 2) {
                    res.writeHead(503).end();
                    return;
                }
                res.writeHead(200, { 'content-type': 'text/event-stream' });
                if (bodies.length === 1) {
                    res.end([
                        chat({ tool_calls: [{ index: 0, id: 'call_completed', type: 'function', function: {
                            name: VOICE_ACTION_FUNCTION_NAME, arguments: JSON.stringify(action),
                        } }] }),
                        chat({}, 'tool_calls'),
                        '[DONE]' as const,
                    ].map(sse).join(''));
                } else {
                    res.end(sse(chat({ content: 'I sent the test request.' }, 'stop')) + sse('[DONE]'));
                }
            }, async endpointUrl => {
                const direct = bindDirectVoiceTurn(tools => bindBackgroundTaskStreamingGeneration({
                    route: readProviderBrokerGenerationRouteV1('openai-chat')!,
                    modelId: 'selected-model',
                    request: bindBackgroundTaskBrokerRequest({
                        endpointUrl, credentialHeader: 'authorization', credentialValue: 'Bearer fixture',
                    }),
                    tools,
                }));
                const manager = new VoiceAgentManager({
                    createRuntime: () => createBackgroundTaskRuntime('direct-voice', async () => {
                        throw new Error('Expected the direct Voice stream');
                    }, direct),
                    async resolvePromptPreparation() {
                        if (holdPreparation) {
                            preparationStarted.resolve();
                            await finishPreparation.promise;
                        }
                        return { systemAppendBlocks: [], disabledActionIds: [], memoryRecallGuidanceEnabled: false };
                    },
                });
                try {
                    const { voiceAgentId } = await manager.start({
                        backendTarget: { kind: 'builtInAgent', agentId: DEFAULT_AGENT_ID },
                        chatModelId: 'chat', commitModelId: 'chat', permissionIntent: 'read-only',
                        idleTtlSeconds: 60, initialContext: '', bootstrapMode: 'none',
                    });
                    async function readTurn(streamId: string) {
                        const events = [];
                        let cursor = 0;
                        for (;;) {
                            const page = await manager.readTurnStream({ voiceAgentId, streamId, cursor, waitForEvents: true });
                            events.push(...page.events);
                            if (page.done) return events;
                            cursor = page.nextCursor;
                        }
                    }
                    const first = await manager.startTurnStream({ voiceAgentId, userText: 'Ask the Session to run the tests.' });
                    const effects = (await readTurn(first.streamId)).flatMap(event =>
                        event.t === 'voice_output' && event.output.kind === 'side_effect' ? [event.output] : []);
                    expect(effects).toEqual([expect.objectContaining({ action })]);
                    const result = { ok: true, status: 'accepted', localId: 'pending-tests' };
                    const toolResults = [{ ...effects[0].action, result }];
                    if (boundary !== 'before continuation') {
                        holdPreparation = boundary === 'after daemon admission';
                        const continuation = await manager.startTurnStream({
                            voiceAgentId, userText: formatVoiceToolResultsFollowUp({ toolResults }),
                        });
                        if (holdPreparation) {
                            await preparationStarted.promise;
                            const cancelled = manager.cancelTurnStream({ voiceAgentId, streamId: continuation.streamId });
                            const events = await readTurn(continuation.streamId);
                            expect(events).toContainEqual(expect.objectContaining({ t: 'voice_output',
                                output: expect.objectContaining({ kind: 'turn_cancelled' }) }));
                            holdPreparation = false;
                            finishPreparation.resolve();
                            await cancelled;
                        } else {
                            const events = await readTurn(continuation.streamId);
                            expect(events).toContainEqual(expect.objectContaining({ t: 'error', errorCode: 'provider_endpoint_unavailable' }));
                        }
                    }
                    const recoveryContext = formatVoiceToolResultsFollowUp({ toolResults, interruptedEffectId: effects[0].effectId });
                    const recovery = await manager.startTurnStream({
                        voiceAgentId,
                        userText: formatVoiceTurnContext('What did you do?', [recoveryContext, 'The sharing context has changed.']),
                    });
                    const recovered = await readTurn(recovery.streamId);
                    expect(recovered).toContainEqual(expect.objectContaining({ t: 'voice_output',
                        output: expect.objectContaining({ kind: 'turn_final', text: 'I sent the test request.' }) }));
                    expect(recovered).not.toContainEqual(expect.objectContaining({ t: 'voice_output',
                        output: expect.objectContaining({ kind: 'side_effect' }) }));
                } finally {
                    finishPreparation.resolve();
                    await manager.dispose();
                }
            });
            expect(bodies).toHaveLength(boundary === 'after a failed POST' ? 3 : 2);
            const next = bodies.at(-1)!.messages;
            expect(next.filter(message => message.role === 'tool')).toEqual([
                { role: 'tool', tool_call_id: 'call_completed', content: '{"ok":true,"status":"accepted","localId":"pending-tests"}' },
            ]);
            expect(next.at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining('What did you do?') });
            expect(next.at(-1)?.content).toContain('The sharing context has changed.');
            expect(next.at(-1)?.content).not.toContain('VOICE_TOOL_RESULTS_JSON');
            expect(next.map(message => message.role)).toEqual(['user', 'assistant', 'tool', 'user']);
            const originalPrompt = bodies[0]?.messages[0]?.content;
            expect(next[0]?.content).toBe(originalPrompt);
            // The original seed and the previous user words belong to the
            // committed exchange, leaving only this utterance and its context.
            expect(String(next.at(-1)?.content)).not.toContain('Ask the Session to run the tests.');
            expect(String(next.at(-1)?.content).length).toBeLessThan(200);
        },
    );

    it.each(fixtures.flatMap(fixture => [
        { fixture, stop: 'before dispatch' },
        { fixture, stop: 'after result' },
        { fixture, stop: 'during the second continuation' },
        { fixture, stop: 'after a failed POST' },
        { fixture, stop: 'after retrying a failed POST' },
        { fixture, stop: 'after a failed repair POST' },
    ] as const))('keeps only completed tool pairs $stop ($fixture.protocol)', async ({ fixture, stop }) => {
        const bodies: Array<{ input?: unknown[]; messages?: unknown[] }> = [];
        const stopped = new AbortController();
        const secondRound = stop === 'during the second continuation';
        const failedPost = stop === 'after a failed POST' || stop === 'after retrying a failed POST' || stop === 'after a failed repair POST';
        const secondCall = fixture.toolCall.map(frame => frame === '[DONE]' ? frame :
            JSON.parse(JSON.stringify(frame).replaceAll('call_1', 'call_2').replaceAll('item_1', 'item_2')));
        await withUpstream(async (req, res) => {
            const bytes: Buffer[] = [];
            for await (const chunk of req) bytes.push(chunk);
            bodies.push(JSON.parse(Buffer.concat(bytes).toString()));
            if (failedPost && bodies.length === 2) {
                res.writeHead(503);
                res.end();
                return;
            }
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            if (bodies.length === 1) res.end([...fixture.text, ...fixture.toolCall].map(sse).join(''));
            else if (secondRound && bodies.length === 2) res.end([...fixture.text, ...secondCall].map(sse).join(''));
            else res.end(fixture.reply.map(sse).join(''));
        }, async endpointUrl => {
            const signal = new AbortController().signal;
            const send = bindBackgroundTaskStreamingGeneration({
                route: readProviderBrokerGenerationRouteV1(fixture.protocol)!, modelId: 'selected-model', tools: [tool],
                request: bindBackgroundTaskBrokerRequest({ endpointUrl, credentialHeader: 'authorization', credentialValue: 'Bearer fixture' }),
            });
            const first = await send({ text: 'Do the first action', signal });
            expect(first.toolCalls.map(({ id }) => id)).toEqual(['call_1']);
            const result = { id: first.toolCalls[0].id, output: '{"ok":true}' };
            if (secondRound) {
                const second = await send({ toolResults: [result], followUpInstruction, signal });
                expect(second.toolCalls.map(({ id }) => id)).toEqual(['call_2']);
                await expect(send({
                    toolResults: [{ id: second.toolCalls[0].id, output: '{"ok":true,"second":true}' }],
                    signal: stopped.signal,
                    onTextDelta: () => stopped.abort(),
                })).rejects.toMatchObject({ name: 'AbortError' });
            } else if (failedPost) {
                const continuation = {
                    toolResults: [stop === 'after a failed repair POST' ? { ...result, output: '{"ok":false,"error":"invalid_parameters"}' } : result],
                    followUpInstruction,
                    signal,
                    ...(stop === 'after a failed repair POST' ? { repair: true as const } : {}),
                };
                await expect(send(continuation)).rejects.toMatchObject({ code: 'provider_endpoint_unavailable' });
                if (stop === 'after retrying a failed POST') {
                    await expect(send(continuation)).resolves.toEqual({ text: 'Done.', toolCalls: [] });
                }
            } else {
                stopped.abort();
                const continuation = stop === 'before dispatch'
                    ? { text: 'An utterance interrupted before it starts' }
                    : { toolResults: [result], followUpInstruction };
                await expect(send({ ...continuation, signal: stopped.signal })).rejects.toMatchObject({ name: 'AbortError' });
            }
            await expect(send({ text: 'Did you do it?', signal })).resolves.toMatchObject({ text: 'Done.', toolCalls: [] });
        });
        expect(bodies).toHaveLength(secondRound || stop === 'after retrying a failed POST' ? 4 : failedPost ? 3 : 2);
        const followUp = bodies.at(-1)!;
        const messages = followUp.input ?? followUp.messages;
        expect(messages?.at(-1)).toEqual({ role: 'user', content: 'Did you do it?' });
        if (stop === 'before dispatch' || stop === 'after a failed repair POST') {
            expect(messages).toHaveLength(1);
        } else {
            expect(followUp).toMatchObject(fixture.toolResult);
            expect(JSON.stringify(messages).match(/call_1/g)).toHaveLength(2);
            if (secondRound) {
                expect(messages).toEqual([...(bodies[2].input ?? bodies[2].messages)!, messages?.at(-1)]);
                expect(JSON.stringify(messages).match(/call_2/g)).toHaveLength(2);
            }
        }
    });

    it.each([
        { status: 400, message: 'Images are not supported by this model', withPicture: true, retry: true, retryStatus: 200 },
        { status: 400, message: 'Invalid generation setting', withPicture: true, retry: true, retryStatus: 400 },
        { status: 413, message: 'Request too large', withPicture: true, retry: true, retryStatus: 200 },
        { status: 404, message: 'No endpoints found that support image input', withPicture: true, retry: true, retryStatus: 429 },
        { status: 400, message: 'Invalid generation setting', withPicture: false, retry: false, retryStatus: 200 },
        { status: 429, message: 'Rate limited', withPicture: true, retry: false, retryStatus: 200 },
    ])('handles HTTP $status $message with picture=$withPicture and fallback status=$retryStatus', async ({ status, message, withPicture, retry, retryStatus }) => {
        const bodies: unknown[] = [];
        await withUpstream(async (req, res) => {
            const bytes: Buffer[] = [];
            for await (const chunk of req) bytes.push(chunk);
            bodies.push(JSON.parse(Buffer.concat(bytes).toString()));
            const statusCode = bodies.length === 1 ? status : retryStatus;
            if (statusCode === 200) {
                res.writeHead(200, { 'content-type': 'text/event-stream' });
                res.end(sse(chat({ content: 'I can answer the question.' }, 'stop')) + sse('[DONE]'));
            } else {
                res.writeHead(statusCode, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ error: { code: statusCode, message } }));
            }
        }, async endpointUrl => {
            const send = bindBackgroundTaskStreamingGeneration({
                route: readProviderBrokerGenerationRouteV1('openai-chat')!, modelId: 'selected-model', tools: [],
                request: bindBackgroundTaskBrokerRequest({ endpointUrl, credentialHeader: 'authorization', credentialValue: 'Bearer fixture' }),
            });
            const answer = send({ text: 'First turn', ...(withPicture ? { images: [picture] } : {}), signal: new AbortController().signal });
            if (retry && retryStatus === 200) {
                await expect(answer).resolves.toEqual({ text: 'I can answer the question.', toolCalls: [] });
            } else {
                const code = (retry ? retryStatus : status) === 429 ? 'provider_endpoint_rate_limited' : 'provider_probe_response_invalid';
                await expect(answer).rejects.toMatchObject({ code });
            }
            const textRequest = { messages: [{ role: 'user', content: 'First turn' }] };
            expect(bodies[0]).toMatchObject(withPicture ? fixtures[0].question : textRequest);
            expect(bodies).toHaveLength(retry ? 2 : 1);
            if (retry) expect(bodies[1]).toMatchObject({
                messages: [{ role: 'user', content: expect.stringMatching(/picture.*unavailable[\s\S]*First turn/i) }],
            });
        });
    });

    it('drops the picture address and drawing guidance when a provider retries in text', async () => {
        const bodies: unknown[] = [];
        await withUpstream(async (req, res) => {
            const bytes: Buffer[] = [];
            for await (const chunk of req) bytes.push(chunk);
            bodies.push(JSON.parse(Buffer.concat(bytes).toString()));
            if (bodies.length === 1) {
                res.writeHead(415).end();
            } else {
                res.writeHead(200, { 'content-type': 'text/event-stream' });
                res.end(sse(chat({ content: 'I can answer in text.' }, 'stop')) + sse('[DONE]'));
            }
        }, async endpointUrl => {
            const send = bindBackgroundTaskStreamingGeneration({
                route: readProviderBrokerGenerationRouteV1('openai-chat')!, modelId: 'selected-model', tools: [],
                request: bindBackgroundTaskBrokerRequest({ endpointUrl, credentialHeader: 'authorization', credentialValue: 'Bearer fixture' }),
            });
            await expect(send({ text: 'Where do I click?', signal: new AbortController().signal,
                images: [{ ...picture, annotation: { captureId: 'held-id', guidance: 'Draw on the held picture.' } }],
            })).resolves.toMatchObject({ text: 'I can answer in text.' });
        });
        expect(bodies).toHaveLength(2);
        expect(JSON.stringify(bodies[0])).toContain('Capture ID: held-id');
        expect(JSON.stringify(bodies[0])).toContain('Draw on the held picture.');
        expect(JSON.stringify(bodies[1])).toContain('Where do I click?');
        expect(JSON.stringify(bodies[1])).not.toMatch(/data:image\/|held-id|Draw on the held picture/);
    });

    it.each(['direct', 'runner'] as const)('closes the upstream body when barge-in aborts a pending %s SSE read', async placement => {
        const disconnected = createDeferred<void>();
        await withUpstream((_req, res) => {
            res.on('close', () => disconnected.resolve());
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.write(sse(chat({ content: 'Speaking.' })));
        }, async endpointUrl => {
            const turn = new AbortController();
            const deltas: string[] = [];
            const binding = {
                route: readProviderBrokerGenerationRouteV1('openai-chat')!, modelId: 'selected-model',
                request: bindBackgroundTaskBrokerRequest({ endpointUrl, credentialHeader: 'authorization', credentialValue: 'Bearer requester-fixture' }),
            };
            const listener = placement === 'runner'
                ? await bindBackgroundTaskGeneration(binding).openStreamingEndpoint!(new AbortController().signal) : undefined;
            const send = bindBackgroundTaskStreamingGeneration({
                ...binding, tools: [], request: listener ? bindBackgroundTaskBrokerRequest(listener.endpoint) : binding.request,
            });
            const pending = send({ text: 'Interrupt me', signal: turn.signal, onTextDelta: delta => { deltas.push(delta); } });
            const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
            void rejected.catch(() => undefined);
            try {
                await vi.waitFor(() => expect(deltas).toEqual(['Speaking.']));
            } finally {
                turn.abort();
                try {
                    await rejected;
                    await disconnected.promise;
                } finally {
                    await listener?.cleanup();
                }
            }
        });
    });
});

it('reports the admitted background task turn only while its provider request is active', async () => {
    const started = createDeferred<void>();
    const reply = createDeferred<string>();
    const runtime = createBackgroundTaskRuntime('run', () => {
        started.resolve();
        return reply.promise;
    });

    expect(runtime.readActiveTurnAdmissionWitness?.() ?? null).toBeNull();
    const delivery = runtime.deliverInput('run', { text: 'Write a title' }, {
        localId: 'host-input', turnId: 'host-turn',
    });
    try {
        await started.promise;
        expect(runtime.readActiveTurnAdmissionWitness?.()).toMatchObject({
            inputId: 'host-input', turnId: 'host-turn',
        });
    } finally {
        reply.resolve('Title');
        await delivery;
        await runtime.dispose();
    }
    expect(runtime.readActiveTurnAdmissionWitness?.() ?? null).toBeNull();
});
