import type { PendingInputSelection } from '@/agent/runtime/sessionInput/types';
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Query, SDKMessage, SDKAssistantMessage } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it, vi } from 'vitest';

import { claudeRemoteAgentSdk } from './claudeRemoteAgentSdk';
import { makeMode } from './claudeRemoteAgentSdk.testkit';
import { createClaudeRemoteStreamedTranscriptSession } from './createClaudeRemoteStreamedTranscriptSession';
import { OutgoingMessageQueue } from '../utils/OutgoingMessageQueue';
import { SDKToLogConverter } from '../utils/sdkToLogConverter';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import { createStreamedTranscriptWriter, type StreamedTranscriptWriter } from '@/api/session/streamedTranscriptWriter';

describe('claudeRemoteAgentSdk stream events', () => {
    it('publishes completed main-session context usage and ignores child and replay streams', async () => {
        const sessionId = 'native-main';
        const model = 'claudex-haiku';
        const converter = new SDKToLogConverter({ sessionId, cwd: '/tmp', gitBranch: 'test' });
        const onMainStreamEvent = vi.fn((event: unknown) => converter.observeMainStreamEvent(event));
        const resultRows: ReturnType<SDKToLogConverter['convert']>[] = [];
        const assistantRows: ReturnType<SDKToLogConverter['convert']>[] = [];
        const stream = { type: 'stream_event', session_id: sessionId, parent_tool_use_id: null };
        const start = { type: 'message_start', message: { model, usage: { input_tokens: 0 } } };
        const stop = { type: 'message_stop' };
        const rootUsage = {
            type: 'message_delta',
            usage: { input_tokens: 7_400, cache_read_input_tokens: 28_000, cache_creation_input_tokens: 2_000 },
        };
        const query: Pick<Query, 'close' | 'setPermissionMode' | 'setModel' | 'setMaxThinkingTokens' | 'supportedCommands' | 'supportedModels'> & AsyncIterable<unknown> = {
            async *[Symbol.asyncIterator]() {
                yield { type: 'system', subtype: 'init', session_id: sessionId, model, tools: [] };
                yield { ...stream, event: start };
                const child = { ...stream, parent_tool_use_id: 'child-tool' };
                yield { ...child, event: start };
                yield { ...child, event: { type: 'message_delta', usage: { input_tokens: 555_000 } } };
                yield { ...child, event: stop };
                yield { ...stream, event: rootUsage };
                yield { ...stream, event: stop };
                yield { type: 'assistant', session_id: sessionId, parent_tool_use_id: null,
                    message: { id: 'root-response', role: 'assistant', model,
                        content: [{ type: 'text', text: 'Completed' }], usage: { input_tokens: 720, output_tokens: 2 } } };
                const replay = { ...stream, isReplay: true };
                yield { ...replay, event: start };
                yield { ...replay, event: { type: 'message_delta', usage: { input_tokens: 777_000 } } };
                yield { ...replay, event: stop };
                yield {
                    type: 'result', subtype: 'success', is_error: false, session_id: sessionId, result: 'completed',
                    num_turns: 1, total_cost_usd: 0, duration_ms: 1, duration_api_ms: 1,
                    usage: { input_tokens: 80_000, output_tokens: 10 },
                    modelUsage: { [model]: { contextWindow: 872_000 }, 'child-model': { contextWindow: 1_000_000 } },
                };
            },
            close() {}, async setPermissionMode() {}, async setModel() {}, async setMaxThinkingTokens() {},
            async supportedCommands() { return []; }, async supportedModels() { return []; },
        };
        let sent = false;
        await claudeRemoteAgentSdk({
            sessionId: null, transcriptPath: null, path: '/tmp', claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'deny', message: 'No tools in this test.' }),
            isAborted: () => false,
            nextMessage: async () => {
                if (sent) return null;
                sent = true;
                return { message: 'hello', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }) };
            },
            onReady() {}, onSessionFound() {},
            onMainStreamEvent,
            onMessage(message) {
                const row = converter.convert(message);
                if (message.type === 'result') resultRows.push(row);
                if (message.type === 'assistant') assistantRows.push(row);
            },
            createQuery: () => query as unknown as Query,
        });

        expect(onMainStreamEvent.mock.calls).toEqual([[start], [rootUsage], [stop]]);
        expect(assistantRows).toContainEqual(expect.objectContaining({
            message: expect.objectContaining({
                usage: { input_tokens: 720, output_tokens: 2, context_usage_scope: 'accounting_only' },
            }),
        }));
        expect(resultRows).toMatchObject([{
            message: { usage: { input_tokens: 80_000, context_used_tokens: 37_400, context_window_tokens: 872_000 } },
        }]);
    });

    it('keeps rejected allowance availability and sidechain errors out of parent failure recovery', async () => {
        let sent = false;
        const failures: unknown[] = [];
        const quota: unknown[] = [];
        // The external Agent SDK query is the boundary; stream admission and mapping remain real.
        const query: Pick<Query, typeof Symbol.asyncIterator | 'close' | 'setPermissionMode' | 'setModel' | 'setMaxThinkingTokens' | 'supportedCommands' | 'supportedModels'> = {
            async *[Symbol.asyncIterator]() {
                yield { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'overage', utilization: 1, overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled' } } as SDKMessage;
                const sidechainError = {
                    type: 'assistant', parent_tool_use_id: 'child-task', isApiErrorMessage: true, apiErrorStatus: 429,
                    error: 'rate_limit', uuid: '00000000-0000-4000-8000-000000000001', session_id: 'native-main',
                    message: {
                        id: 'child-message', type: 'message', role: 'assistant', model: 'claude',
                        content: [], container: null, context_management: null, stop_reason: 'end_turn', stop_sequence: null,
                        usage: { input_tokens: 0, output_tokens: 0, cache_creation: null,
                            cache_creation_input_tokens: null, cache_read_input_tokens: null, inference_geo: null,
                            iterations: null, server_tool_use: null, service_tier: null, speed: null },
                    },
                } satisfies SDKAssistantMessage & { isApiErrorMessage: boolean; apiErrorStatus: number };
                yield sidechainError;
                yield { type: 'result', subtype: 'success', is_error: false, session_id: 'native-main', result: 'completed', num_turns: 1, total_cost_usd: 0, duration_ms: 1, duration_api_ms: 1 } as SDKMessage;
            },
            close() {}, async setPermissionMode() {}, async setModel() {}, async setMaxThinkingTokens() {},
            supportedCommands: async () => [], supportedModels: async () => [],
        };
        // Only consumed SDK controls are implemented at this external process boundary.
        const createQuery = () => query as Query;
        await claudeRemoteAgentSdk({
            sessionId: null, transcriptPath: null, path: '/tmp', claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }), isAborted: () => false,
            nextMessage: async () => {
                if (sent) return null;
                sent = true;
                return { message: 'hello', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }) };
            },
            onReady() {}, onSessionFound() {}, onMessage() {},
            onRateLimitEvent: async (details) => { failures.push(details); },
            onQuotaEvidence: async (windows) => { quota.push(...windows); },
            createQuery,
        });
        expect(failures).toEqual([]);
        expect(quota.length).toBeGreaterThan(0);
    });

    const runAgentSdkStreamForCompactionEvents = async (
        streamMessages: unknown[],
        options?: Readonly<{ initialMessage?: string }>,
    ) => {
        const onCompletionEvent = vi.fn();
        let didSendPrompt = false;
        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    for (const message of streamMessages) {
                        yield message as any;
                    }
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => {
                if (didSendPrompt) return null;
                didSendPrompt = true;
                return {
                    message: options?.initialMessage ?? 'hello',
                    mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
                };
            },
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            onCompletionEvent,
            createQuery,
        } as any);

        return onCompletionEvent.mock.calls
            .map((call) => call[0])
            .filter((event): event is Record<string, unknown> =>
                Boolean(event && typeof event === 'object' && (event as { type?: unknown }).type === 'context-compaction')
            );
    };

    it('settles a locally handled /clear command instead of leaving its pending claim delivering', async () => {
        const onPromptAcceptedByProvider = vi.fn();
        const onSessionReset = vi.fn();
        const createQuery = vi.fn();
        const lifecycle = createSessionTurnLifecycle({ sessionId: 'clear-session', enqueueSessionTurn: async () => {} });
        await lifecycle.beginTurn({ provider: 'claude' });

        try {
            await claudeRemoteAgentSdk({
                sessionId: null,
                transcriptPath: null,
                path: '/tmp',
                claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
                isAborted: () => false,
                nextMessage: async () => ({
                    message: '/clear',
                    mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
                    maxUserMessageSeq: 4,
                    userMessageLocalIds: ['clear-local-4'],
                }),
                onReady: async () => {
                    expect(onPromptAcceptedByProvider).toHaveBeenCalledOnce();
                    await lifecycle.completeTurn({ provider: 'claude' });
                },
                onSessionFound: () => {},
                onMessage: () => {},
                onSessionReset,
                onPromptAcceptedByProvider,
                createQuery,
            });

            expect(lifecycle.hasActiveTurn()).toBe(false);
            expect(onSessionReset).toHaveBeenCalledTimes(1);
            expect(createQuery).not.toHaveBeenCalled();
            expect(onPromptAcceptedByProvider).toHaveBeenCalledExactlyOnceWith({
                maxUserMessageSeq: 4,
                userMessageLocalIds: ['clear-local-4'],
            });
        } finally {
            await lifecycle.endSession();
        }
    });

    it('rejects the claimed prompt before effect when Agent SDK preflight fails', async () => {
        const onPromptTransportFailure = vi.fn();

        await expect(claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: ['--mcp-config', '{invalid-json'],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
                maxUserMessageSeq: 5,
                userMessageLocalIds: ['preflight-local-5'],
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            onPromptTransportFailure,
        } as any)).rejects.toThrow('Invalid --mcp-config');

        expect(onPromptTransportFailure).toHaveBeenCalledExactlyOnceWith({
            kind: 'rejected_before_effect',
            maxUserMessageSeq: 5,
            userMessageLocalIds: ['preflight-local-5'],
        });
    });

    it('keeps a prompt accepted after its exact native acknowledgment even if the query later fails', async () => {
        const onPromptAcceptedByProvider = vi.fn();
        const onPromptTransportFailure = vi.fn();
        let didSendPrompt = false;
        const createQuery = vi.fn((params: any) => ({
            async *[Symbol.asyncIterator]() {
                const consumed = await (params.prompt as AsyncIterable<unknown>)[Symbol.asyncIterator]().next();
                if (consumed.done) throw new Error('expected claimed prompt');
                yield { ...(consumed.value as object), isReplay: true, session_id: 'native-session' };
                throw new Error('SDK stopped after accepting prompt input');
            },
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
            supportedCommands: vi.fn(async () => []),
            supportedModels: vi.fn(async () => []),
        }));

        await expect(claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => {
                if (didSendPrompt) return null;
                didSendPrompt = true;
                return {
                    message: 'hello',
                    mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
                    maxUserMessageSeq: 6,
                    userMessageLocalIds: ['agent-sdk-local-6'],
                };
            },
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            onPromptAcceptedByProvider,
            onPromptTransportFailure,
            createQuery,
        } as any)).rejects.toThrow('after accepting prompt input');

        expect(onPromptAcceptedByProvider).toHaveBeenCalledExactlyOnceWith({
            maxUserMessageSeq: 6,
            userMessageLocalIds: ['agent-sdk-local-6'],
        });
        expect(onPromptTransportFailure).not.toHaveBeenCalled();
    });

    it('waits for native acknowledgment without depending on the SDK child-process stdin implementation', async () => {
        const onPromptAcceptedByProvider = vi.fn();
        let didSendPrompt = false;
        let acceptedAtCreateQuery = -1;
        const createQuery = vi.fn((params: any) => {
            acceptedAtCreateQuery = onPromptAcceptedByProvider.mock.calls.length;
            return {
                async *[Symbol.asyncIterator]() {
                    const consumed = await (params.prompt as AsyncIterable<unknown>)[Symbol.asyncIterator]().next();
                    if (consumed.done) throw new Error('expected Agent SDK prompt');
                    expect(onPromptAcceptedByProvider).not.toHaveBeenCalled();
                    yield { ...(consumed.value as object), isReplay: true, session_id: 'native-session' };
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        const run = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => {
                if (didSendPrompt) return null;
                didSendPrompt = true;
                return {
                    message: 'hello',
                    mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
                    maxUserMessageSeq: 12,
                    userMessageLocalIds: ['agent-sdk-local-12'],
                };
            },
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            onPromptAcceptedByProvider,
            createQuery,
        } as any);

        await run;
        expect(createQuery).toHaveBeenCalledTimes(1);
        expect(acceptedAtCreateQuery).toBe(0);
        expect(onPromptAcceptedByProvider).toHaveBeenCalledTimes(1);
        expect(onPromptAcceptedByProvider).toHaveBeenCalledWith({
            maxUserMessageSeq: 12,
            userMessageLocalIds: ['agent-sdk-local-12'],
        });
    });

    it('streams a steer without interrupting and publishes the earlier tool call and result before its acceptance', async () => {
        let nextMessageCall = 0;
        let receivedSecondPrompt: any = null;
        let secondPromptArrivedBeforeResult = false;
        const steerabilityChanges: boolean[] = [];
        const interrupt = vi.fn(async () => {});
        const published: string[] = [];
        const accepted = vi.fn(({ userMessageLocalIds }: { userMessageLocalIds: readonly string[] }) => {
            published.push(...userMessageLocalIds);
        });
        const onMessage = vi.fn((message: SDKMessage) => {
            if (message.type === 'assistant' || message.type === 'user') {
                published.push(`${message.type}:${message.uuid}`);
            }
        });
        const createQuery = vi.fn((params: any) => ({
            async *[Symbol.asyncIterator]() {
                const promptIterator = (params.prompt as AsyncIterable<unknown>)[Symbol.asyncIterator]();
                const first = await promptIterator.next();
                if (first.done) throw new Error('Expected initial prompt');
                yield { ...(first.value as object), isReplay: true, session_id: 'native-session' };
                const timeout = Symbol('timeout');
                const second = await Promise.race([
                    promptIterator.next(),
                    new Promise<typeof timeout>((resolve) => setTimeout(() => resolve(timeout), 100)),
                ]);
                if (second !== timeout && !second.done) {
                    receivedSecondPrompt = second.value;
                    secondPromptArrivedBeforeResult = true;
                    const streamRow = {
                        type: 'stream_event',
                        session_id: 'native-session',
                        parent_tool_use_id: null,
                    };
                    yield {
                        ...streamRow,
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'tool_use', id: 'incumbent-tool', name: 'Read', input: {} },
                        },
                    };
                    yield { ...streamRow, event: { type: 'content_block_stop' } };
                    yield {
                        ...streamRow,
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'tool_result', tool_use_id: 'incumbent-tool', content: 'done' },
                        },
                    };
                    yield { ...streamRow, event: { type: 'content_block_stop' } };
                    yield { ...(second.value as object), isReplay: true, session_id: 'native-session' };
                }
                yield { type: 'result' } as any;
            },
            interrupt,
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
            supportedCommands: vi.fn(async () => []),
            supportedModels: vi.fn(async () => []),
        }));

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => {
                nextMessageCall += 1;
                if (nextMessageCall === 1) {
                    return { message: 'initial', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }), userMessageLocalIds: ['initial-local'] };
                }
                if (nextMessageCall === 2) {
                    return {
                        message: 'steer this turn',
                        mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
                        pendingProviderAction: 'steer' as const,
                        userMessageLocalIds: ['steer-local'],
                    };
                }
                return await new Promise<never>(() => {});
            },
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            onPromptAcceptedByProvider: accepted,
            onInFlightSteerAvailabilityChange: (available: boolean) => steerabilityChanges.push(available),
            createQuery,
        } as any);

        expect(secondPromptArrivedBeforeResult).toBe(true);
        expect(receivedSecondPrompt).toEqual(expect.objectContaining({
            message: expect.objectContaining({
                content: [expect.objectContaining({ text: 'steer this turn' })],
            }),
        }));
        expect(interrupt).not.toHaveBeenCalled();
        expect(steerabilityChanges).toContain(true);
        expect(accepted.mock.calls.map(([outcome]) => outcome.userMessageLocalIds)).toEqual([['initial-local'], ['steer-local']]);
        // The native prompt echoes are suppressed. The tool rows retain their order ahead of the steer.
        expect(published).toEqual(['initial-local', 'assistant:incumbent-tool', 'user:incumbent-tool', 'steer-local']);
    });

    it('interrupts the active Agent SDK turn before streaming an exact interrupt-and-send action', async () => {
        let nextMessageCall = 0;
        let didInterrupt = false;
        let noteInterrupt!: () => void;
        const interrupted = new Promise<void>((resolve) => { noteInterrupt = resolve; });
        let interruptObservedBeforeSecondPrompt = false;
        const interrupt = vi.fn(async () => {
            didInterrupt = true;
            noteInterrupt();
        });
        const createQuery = vi.fn((params: any) => ({
            async *[Symbol.asyncIterator]() {
                const promptIterator = (params.prompt as AsyncIterable<unknown>)[Symbol.asyncIterator]();
                await promptIterator.next();
                await interrupted;
                yield {
                    type: 'result',
                    subtype: 'error_during_execution',
                    is_error: true,
                    result: 'Request interrupted by user',
                } as any;
                const timeout = Symbol('timeout');
                const second = await Promise.race([
                    promptIterator.next(),
                    new Promise<typeof timeout>((resolve) => setTimeout(() => resolve(timeout), 100)),
                ]);
                if (second !== timeout && !second.done) {
                    interruptObservedBeforeSecondPrompt = didInterrupt;
                }
                yield { type: 'result' } as any;
            },
            interrupt,
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
            supportedCommands: vi.fn(async () => []),
            supportedModels: vi.fn(async () => []),
        }));

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => {
                nextMessageCall += 1;
                if (nextMessageCall === 1) {
                    return { message: 'initial', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }) };
                }
                if (nextMessageCall === 2) {
                    return {
                        message: 'interrupt then run this',
                        mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
                        pendingProviderAction: 'interrupt_and_send' as const,
                        userMessageLocalIds: ['interrupt-local'],
                    };
                }
                return await new Promise<never>(() => {});
            },
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        expect(interrupt).toHaveBeenCalledTimes(1);
        expect(interruptObservedBeforeSecondPrompt).toBe(true);
        expect(createQuery).toHaveBeenCalledTimes(1);
    });

    it('keeps Agent SDK provider input closed when Runtime Activity observer activation rejects', async () => {
        let providerReadSettled = false;
        let didSendPrompt = false;
        const readinessOrder: string[] = [];
        const createQuery = vi.fn((params: any) => {
            readinessOrder.push('query-installed');
            void (params.prompt as AsyncIterable<unknown>)[Symbol.asyncIterator]().next().then(() => {
                providerReadSettled = true;
            });
            return {
                async *[Symbol.asyncIterator]() {
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });
        const runtimeActivityAdapter = {
            readCurrentState: () => 'idle' as const,
            publishBeforeRuntimeStart: vi.fn(async () => {}),
            activateObservation: vi.fn(async () => {
                readinessOrder.push('runtime-offered');
                throw new Error('observer activation failed');
            }),
            observeActivity: vi.fn(async () => {}),
            publishCurrent: vi.fn(async () => {}),
            handleRuntimeLoss: vi.fn(async () => {}),
        };
        const onPromptAcceptedByProvider = vi.fn();

        await expect(claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => {
                if (didSendPrompt) return null;
                didSendPrompt = true;
                return {
                    message: 'must remain closed',
                    mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
                };
            },
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            onPromptAcceptedByProvider,
            onWorkflowActivityObserverReady: () => { readinessOrder.push('workflow-armed'); },
            runtimeActivityAdapter,
            createQuery,
        })).rejects.toThrow('observer activation failed');

        await Promise.resolve();
        expect(createQuery).toHaveBeenCalledTimes(1);
        expect(runtimeActivityAdapter.activateObservation).toHaveBeenCalledTimes(1);
        expect(readinessOrder).toEqual(['query-installed', 'workflow-armed', 'runtime-offered']);
        expect(providerReadSettled).toBe(false);
        expect(onPromptAcceptedByProvider).not.toHaveBeenCalled();
    });

    it('does not replace an exact terminal result with Runtime Activity observation loss', async () => {
        let didSendPrompt = false;
        const runtimeActivityAdapter = {
            activateObservation: vi.fn(async () => {}),
            observeActivity: vi.fn(async () => {}),
            publishCurrent: vi.fn(async () => {}),
            handleRuntimeLoss: vi.fn(async () => {}),
        };
        const createQuery = vi.fn(() => ({
            async *[Symbol.asyncIterator]() {
                yield {
                    type: 'result',
                    subtype: 'error_during_execution',
                    is_error: true,
                    result: 'rate limited',
                } as any;
            },
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
            supportedCommands: vi.fn(async () => []),
            supportedModels: vi.fn(async () => []),
        } as any));

        await expect(claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => {
                if (didSendPrompt) return null;
                didSendPrompt = true;
                return {
                    message: 'continue',
                    mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
                };
            },
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            runtimeActivityAdapter,
            createQuery,
        } as any)).rejects.toThrow('error_during_execution: rate limited');

        expect(runtimeActivityAdapter.publishCurrent).toHaveBeenCalledWith('claude_agent_sdk_foreground_result');
        expect(runtimeActivityAdapter.handleRuntimeLoss).not.toHaveBeenCalled();
    });

    it('keeps Runtime Activity fail-closed when the Agent SDK stream fails without a terminal result', async () => {
        let didSendPrompt = false;
        const runtimeActivityAdapter = {
            activateObservation: vi.fn(async () => {}),
            observeActivity: vi.fn(async () => {}),
            publishCurrent: vi.fn(async () => {}),
            handleRuntimeLoss: vi.fn(async () => {}),
        };
        const createQuery = vi.fn(() => ({
            async *[Symbol.asyncIterator]() {
                throw new Error('stream failed before result');
            },
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
            supportedCommands: vi.fn(async () => []),
            supportedModels: vi.fn(async () => []),
        } as any));

        await expect(claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => {
                if (didSendPrompt) return null;
                didSendPrompt = true;
                return {
                    message: 'continue',
                    mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
                };
            },
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            runtimeActivityAdapter,
            createQuery,
        } as any)).rejects.toThrow('stream failed before result');

        expect(runtimeActivityAdapter.publishCurrent).not.toHaveBeenCalled();
        expect(runtimeActivityAdapter.handleRuntimeLoss).toHaveBeenCalledWith('claude_agent_sdk_stream_finalized');
    });

    it('keeps Runtime Activity fail-closed when terminal-result reconciliation fails', async () => {
        let didSendPrompt = false;
        const runtimeActivityAdapter = {
            activateObservation: vi.fn(async () => {}),
            observeActivity: vi.fn(async () => {}),
            publishCurrent: vi.fn(async () => { throw new Error('runtime activity publish failed'); }),
            handleRuntimeLoss: vi.fn(async () => {}),
        };
        const createQuery = vi.fn(() => ({
            async *[Symbol.asyncIterator]() {
                yield {
                    type: 'result',
                    subtype: 'error_during_execution',
                    is_error: true,
                    result: 'rate limited',
                } as any;
            },
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
            supportedCommands: vi.fn(async () => []),
            supportedModels: vi.fn(async () => []),
        } as any));

        await expect(claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => {
                if (didSendPrompt) return null;
                didSendPrompt = true;
                return {
                    message: 'continue',
                    mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
                };
            },
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            runtimeActivityAdapter,
            createQuery,
        } as any)).rejects.toThrow('runtime activity publish failed');

        expect(runtimeActivityAdapter.handleRuntimeLoss).toHaveBeenCalledWith('claude_agent_sdk_stream_finalized');
    });

    it('streams Agent SDK stream_event text deltas through StreamedTranscriptWriter (no synthetic partial messages)', async () => {
        const onMessage = vi.fn();
        const streamedTranscriptWriter = {
            appendAssistantDelta: vi.fn(),
            appendThinkingDelta: vi.fn(),
            overrideAssistantText: vi.fn(),
            overrideThinkingText: vi.fn(),
            flushAll: vi.fn(async () => {}),
        };

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_1',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'text_delta', text: 'Hel' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_2',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'text_delta', text: 'lo' },
                        },
                    } as any;
                    yield {
                        type: 'assistant',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        message: { role: 'assistant', content: [{ type: 'text', text: 'Hello' }] },
                    } as any;
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true, model: 'claude-3' } as any),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            streamedTranscriptWriter,
            createQuery,
        } as any);

        expect(createQuery).toHaveBeenCalledWith(expect.objectContaining({
            options: expect.objectContaining({
                includePartialMessages: true,
            }),
        }));
        expect(onMessage.mock.calls.some(([msg]) => msg?.type === 'stream_event')).toBe(false);
        expect(streamedTranscriptWriter.appendAssistantDelta).toHaveBeenCalledWith('Hel', { sidechainId: null });
        expect(streamedTranscriptWriter.appendAssistantDelta).toHaveBeenCalledWith('lo', { sidechainId: null });
        expect(streamedTranscriptWriter.overrideAssistantText).toHaveBeenCalledWith('Hello', { sidechainId: null });
        expect(streamedTranscriptWriter.flushAll).toHaveBeenCalledWith({ reason: 'turn-end' });
    });

    it('streams Agent SDK thinking deltas and overrides the final thinking text when assembled assistant arrives', async () => {
        const onMessage = vi.fn();
        const streamedTranscriptWriter = {
            appendAssistantDelta: vi.fn(),
            appendThinkingDelta: vi.fn(),
            overrideAssistantText: vi.fn(() => true),
            overrideThinkingText: vi.fn(() => true),
            flushAll: vi.fn(async () => {}),
        };

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_t1',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'thinking_delta', thinking: 'I should ' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_t2',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'thinking_delta', thinking: 'respond.' },
                        },
                    } as any;
                    yield {
                        type: 'assistant',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        message: {
                            role: 'assistant',
                            content: [
                                { type: 'thinking', thinking: 'I should respond.' },
                                { type: 'text', text: 'Done.' },
                            ],
                        },
                    } as any;
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true, model: 'claude-3' } as any),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            streamedTranscriptWriter,
            createQuery,
        } as any);

        expect(streamedTranscriptWriter.appendThinkingDelta).toHaveBeenCalledWith('I should ', { sidechainId: null });
        expect(streamedTranscriptWriter.appendThinkingDelta).toHaveBeenCalledWith('respond.', { sidechainId: null });
        expect(streamedTranscriptWriter.overrideThinkingText).toHaveBeenCalledWith('I should respond.', { sidechainId: null });
        expect(streamedTranscriptWriter.overrideAssistantText).toHaveBeenCalledWith('Done.', { sidechainId: null });
        expect(streamedTranscriptWriter.flushAll).toHaveBeenCalledWith({ reason: 'turn-end' });
    });

    it('does not re-emit streamed assistant text after a tool boundary flushed its writer segment', async () => {
        const onMessage = vi.fn();
        let writerSegmentFlushed = false;
        const streamedTranscriptWriter = {
            appendAssistantDelta: vi.fn(),
            appendThinkingDelta: vi.fn(),
            overrideAssistantText: vi.fn(() => !writerSegmentFlushed),
            overrideThinkingText: vi.fn(() => !writerSegmentFlushed),
            flushAll: vi.fn(async ({ reason }: { reason: string }) => {
                if (reason === 'tool-call-boundary') writerSegmentFlushed = true;
            }),
        };

        const createQuery = vi.fn((_params: any) => ({
            async *[Symbol.asyncIterator]() {
                yield {
                    type: 'stream_event',
                    uuid: 'evt_text',
                    session_id: 'sess_1',
                    parent_tool_use_id: null,
                    event: {
                        type: 'content_block_delta',
                        delta: { type: 'text_delta', text: 'I will inspect that.' },
                    },
                } as any;
                yield {
                    type: 'stream_event',
                    uuid: 'evt_tool',
                    session_id: 'sess_1',
                    parent_tool_use_id: null,
                    event: {
                        type: 'content_block_start',
                        content_block: { type: 'tool_use', id: 'tool_1', name: 'Read', input: {} },
                    },
                } as any;
                yield {
                    type: 'assistant',
                    session_id: 'sess_1',
                    parent_tool_use_id: null,
                    message: {
                        role: 'assistant',
                        content: [
                            { type: 'text', text: 'I will inspect that.' },
                            { type: 'tool_use', id: 'tool_1', name: 'Read', input: {} },
                        ],
                    },
                } as any;
                yield { type: 'result' } as any;
            },
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
            supportedCommands: vi.fn(async () => []),
            supportedModels: vi.fn(async () => []),
        } as any));

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true, model: 'claude-3' } as any),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            streamedTranscriptWriter,
            createQuery,
        } as any);

        const assembledAssistant = onMessage.mock.calls
            .map(([message]) => message)
            .find((message) => message?.type === 'assistant' && message?.message?.content?.some(
                (block: any) => block?.type === 'tool_use' && block?.id === 'tool_1',
            ));
        expect(assembledAssistant).toBeDefined();
        expect(assembledAssistant.message.content).toEqual([
            expect.objectContaining({ type: 'tool_use', id: 'tool_1' }),
        ]);
    });

    it('keeps assembled assistant text/thinking when no live streamed segment exists to replace them', async () => {
        const onMessage = vi.fn();
        const streamedTranscriptWriter = {
            appendAssistantDelta: vi.fn(),
            appendThinkingDelta: vi.fn(),
            overrideAssistantText: vi.fn(() => false),
            overrideThinkingText: vi.fn(() => false),
            flushAll: vi.fn(async () => {}),
        };

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'assistant',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        message: {
                            role: 'assistant',
                            content: [
                                { type: 'thinking', thinking: 'Reasoning' },
                                { type: 'text', text: 'Answer' },
                            ],
                        },
                    } as any;
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true, model: 'claude-3' } as any),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            streamedTranscriptWriter,
            createQuery,
        } as any);

        expect(streamedTranscriptWriter.overrideThinkingText).toHaveBeenCalledWith('Reasoning', { sidechainId: null });
        expect(streamedTranscriptWriter.overrideAssistantText).toHaveBeenCalledWith('Answer', { sidechainId: null });

        expect(onMessage).toHaveBeenCalledWith(expect.objectContaining({
            type: 'assistant',
            message: expect.objectContaining({
                content: [
                    expect.objectContaining({ type: 'thinking', thinking: 'Reasoning' }),
                    expect.objectContaining({ type: 'text', text: 'Answer' }),
                ],
            }),
        }));
    });

    it('synthesizes an assistant message from stream_event text when no assembled assistant arrives and no content_block_stop is emitted', async () => {
        const onMessage = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_start',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'text', text: 'He' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_1',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'text_delta', text: 'llo' },
                        },
                    } as any;
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true, model: 'claude-3' } as any),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        expect(onMessage).toHaveBeenCalledWith(expect.objectContaining({
            type: 'assistant',
            message: expect.objectContaining({
                content: [expect.objectContaining({ type: 'text', text: 'Hello' })],
            }),
        }));
    });

    it('does not emit a duplicate synthetic assistant when a later assembled assistant covers the buffered stream text', async () => {
        const onMessage = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_start',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'text', text: 'He' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_1',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'text_delta', text: 'llo' },
                        },
                    } as any;
                    yield {
                        type: 'assistant',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        message: {
                            role: 'assistant',
                            content: [{ type: 'text', text: 'Hello' }],
                        },
                    } as any;
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true, model: 'claude-3' } as any),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        const assistantMessages = onMessage.mock.calls
            .map(([msg]) => msg)
            .filter((msg) => msg?.type === 'assistant');

        expect(assistantMessages).toHaveLength(1);
        expect(assistantMessages[0]).toEqual(expect.objectContaining({
            message: expect.objectContaining({
                content: [expect.objectContaining({ type: 'text', text: 'Hello' })],
            }),
        }));
    });

    it('flushes a streamed assistant reply when the Agent SDK ends the message without a content_block_stop event', async () => {
        const onMessage = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_1',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'text_delta', text: 'Hel' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_2',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'text_delta', text: 'lo' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_message_stop',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'message_stop',
                        },
                    } as any;
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true, model: 'claude-3' } as any),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        expect(onMessage).toHaveBeenCalledWith(expect.objectContaining({
            type: 'assistant',
            message: expect.objectContaining({
                content: [expect.objectContaining({ type: 'text', text: 'Hello' })],
            }),
        }));
    });

    it('falls back to the result text when Claude never emits an assembled assistant message or text stream deltas', async () => {
        const onMessage = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_t1',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'thinking_delta', thinking: 'Let me think.' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_message_stop',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'message_stop',
                        },
                    } as any;
                    yield {
                        type: 'result',
                        subtype: 'success',
                        result: 'Final fallback answer',
                    } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true, model: 'claude-3' } as any),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        expect(onMessage).toHaveBeenCalledWith(expect.objectContaining({
            type: 'assistant',
            message: expect.objectContaining({
                content: [expect.objectContaining({ type: 'text', text: 'Final fallback answer' })],
            }),
        }));
    });

    it('flushes any buffered stream text before shutdown when the iterator ends without a terminal boundary', async () => {
        const onMessage = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_start',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'text', text: 'Hel' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_delta',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'text_delta', text: 'lo' },
                        },
                    } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true, model: 'claude-3' } as any),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        expect(onMessage).toHaveBeenCalledWith(expect.objectContaining({
            type: 'assistant',
            message: expect.objectContaining({
                content: [expect.objectContaining({ type: 'text', text: 'Hello' })],
            }),
        }));
    });

    it('keeps buffered stream-event assistant messages isolated per sidechain when stream events interleave', async () => {
        const onMessage = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_main_start',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'text', text: 'Main ' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_sidechain_start',
                        session_id: 'sess_1',
                        parent_tool_use_id: 'tool_1',
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'text', text: 'Sidechain ' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_main_delta',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'text_delta', text: 'reply' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_sidechain_delta',
                        session_id: 'sess_1',
                        parent_tool_use_id: 'tool_1',
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'text_delta', text: 'reply' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_main_stop',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'message_stop',
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_sidechain_stop',
                        session_id: 'sess_1',
                        parent_tool_use_id: 'tool_1',
                        event: {
                            type: 'message_stop',
                        },
                    } as any;
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true, model: 'claude-3' } as any),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        const assistantMessages = onMessage.mock.calls
            .map(([msg]) => msg)
            .filter((msg) => msg?.type === 'assistant');

        expect(assistantMessages).toEqual(expect.arrayContaining([
            expect.objectContaining({
                parent_tool_use_id: null,
                message: expect.objectContaining({
                    content: [expect.objectContaining({ type: 'text', text: 'Main reply' })],
                }),
            }),
            expect.objectContaining({
                parent_tool_use_id: 'tool_1',
                message: expect.objectContaining({
                    content: [expect.objectContaining({ type: 'text', text: 'Sidechain reply' })],
                }),
            }),
        ]));
    });

    it('reconstructs tool_use blocks from stream_event tool deltas so tool trace is not lost', async () => {
        const onMessage = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_start',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_delta',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'input_json_delta', partial_json: '{\"command\":\"echo hi\"}' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_stop',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_stop',
                        },
                    } as any;
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true, model: 'claude-3' } as any),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        expect(onMessage.mock.calls.some(([msg]) => msg?.type === 'stream_event')).toBe(false);
        expect(onMessage).toHaveBeenCalledWith(expect.objectContaining({
            type: 'assistant',
            uuid: 'toolu_1',
            message: expect.objectContaining({
                model: 'claude-3',
                content: [expect.objectContaining({ type: 'tool_use', id: 'toolu_1', name: 'Bash' })],
            }),
        }));
    });

    it('keeps streamed tool_use reconstruction isolated per sidechain when tool stream events interleave', async () => {
        const onMessage = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_main_start',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'tool_use', id: 'toolu_main', name: 'Bash', input: {} },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_main_delta',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'input_json_delta', partial_json: '{\"command\":\"pwd\"}' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_side_start',
                        session_id: 'sess_1',
                        parent_tool_use_id: ' tool_parent_1\n',
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'tool_use', id: 'toolu_side', name: 'Bash', input: {} },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_side_delta',
                        session_id: 'sess_1',
                        parent_tool_use_id: ' tool_parent_1\n',
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'input_json_delta', partial_json: '{\"command\":\"ls\"}' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_alias_start',
                        session_id: 'sess_1',
                        parent_tool_use_id: 'tool_parent_1',
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'tool_use', id: 'toolu_alias', name: 'Bash', input: {} },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_alias_delta',
                        session_id: 'sess_1',
                        parent_tool_use_id: 'tool_parent_1',
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'input_json_delta', partial_json: '{\"command\":\"echo alias\"}' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_main_stop',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: { type: 'content_block_stop' },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_side_stop',
                        session_id: 'sess_1',
                        parent_tool_use_id: ' tool_parent_1\n',
                        event: { type: 'content_block_stop' },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_alias_stop',
                        session_id: 'sess_1',
                        parent_tool_use_id: 'tool_parent_1',
                        event: { type: 'content_block_stop' },
                    } as any;
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true, model: 'claude-3' } as any),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        const toolUseMessages = onMessage.mock.calls
            .map(([msg]) => msg)
            .filter((msg) => msg?.type === 'assistant' && Array.isArray(msg?.message?.content))
            .filter((msg) => msg.message.content.some((c: any) => c?.type === 'tool_use'));

        expect(toolUseMessages).toEqual(expect.arrayContaining([
            expect.objectContaining({
                parent_tool_use_id: null,
                uuid: 'toolu_main',
                message: expect.objectContaining({
                    content: [expect.objectContaining({
                        type: 'tool_use',
                        id: 'toolu_main',
                        name: 'Bash',
                        input: { command: 'pwd' },
                    })],
                }),
            }),
            expect.objectContaining({
                parent_tool_use_id: ' tool_parent_1\n',
                uuid: 'toolu_side',
                message: expect.objectContaining({
                    content: [expect.objectContaining({
                        type: 'tool_use',
                        id: 'toolu_side',
                        name: 'Bash',
                        input: { command: 'ls' },
                    })],
                }),
            }),
            expect.objectContaining({
                parent_tool_use_id: 'tool_parent_1',
                uuid: 'toolu_alias',
                message: expect.objectContaining({
                    content: [expect.objectContaining({
                        type: 'tool_use',
                        id: 'toolu_alias',
                        name: 'Bash',
                        input: { command: 'echo alias' },
                    })],
                }),
            }),
        ]));
    });

    it('normalizes Claude Agent Teams tool_use names while reconstructing tool_use blocks from stream_event', async () => {
        const onMessage = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_start',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'tool_use', id: 'toolu_1', name: 'TeamCreate', input: {} },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_stop',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: { type: 'content_block_stop' },
                    } as any;
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        expect(onMessage.mock.calls.some(([msg]) => msg?.type === 'stream_event')).toBe(false);
        expect(onMessage).toHaveBeenCalledWith(expect.objectContaining({
            type: 'assistant',
            message: expect.objectContaining({
                content: [expect.objectContaining({ type: 'tool_use', id: 'toolu_1', name: 'AgentTeamCreate' })],
            }),
        }));
    });

    it('does not emit duplicate tool_use when the assembled SDK assistant message also includes the same tool_use block', async () => {
        const onMessage = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_start',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_delta',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'input_json_delta', partial_json: '{\"command\":\"echo hi\"}' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_stop',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: { type: 'content_block_stop' },
                    } as any;

                    // Some Agent SDK versions emit the assembled assistant message containing tool_use
                    // in addition to the raw stream events.
                    yield {
                        type: 'assistant',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        message: {
                            role: 'assistant',
                            content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo hi' } }],
                        },
                    } as any;

                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        const toolUseMessages = onMessage.mock.calls
            .map(([msg]) => msg)
            .filter((msg) => msg?.type === 'assistant' && Array.isArray(msg?.message?.content))
            .filter((msg) => msg.message.content.some((c: any) => c?.type === 'tool_use' && c?.id === 'toolu_1'));

        expect(toolUseMessages).toHaveLength(1);
    });

    it('does not emit duplicate tool_use when system/status messages interleave before the assembled assistant tool_use message', async () => {
        const onMessage = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_start',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_delta',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'input_json_delta', partial_json: '{\"command\":\"echo hi\"}' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_stop',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: { type: 'content_block_stop' },
                    } as any;

                    // Interleaving system messages can appear before the assembled assistant message.
                    yield {
                        type: 'system',
                        subtype: 'status',
                        session_id: 'sess_1',
                        uuid: 'sys_1',
                    } as any;

                    yield {
                        type: 'assistant',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        message: {
                            role: 'assistant',
                            content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo hi' } }],
                        },
                    } as any;

                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        const toolUseMessages = onMessage.mock.calls
            .map(([msg]) => msg)
            .filter((msg) => msg?.type === 'assistant' && Array.isArray(msg?.message?.content))
            .filter((msg) => msg.message.content.some((c: any) => c?.type === 'tool_use' && c?.id === 'toolu_1'));

        expect(toolUseMessages).toHaveLength(1);
    });

    it('does not emit duplicate tool_use when stream events for a tool_use arrive after the assembled assistant tool_use message', async () => {
        const onMessage = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    // Assembled assistant tool_use arrives first.
                    yield {
                        type: 'assistant',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        message: {
                            role: 'assistant',
                            content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo hi' } }],
                        },
                    } as any;

                    // Late stream events for the same tool_use should not cause a synthetic duplicate.
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_start',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_delta',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'input_json_delta', partial_json: '{\"command\":\"echo hi\"}' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_stop',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: { type: 'content_block_stop' },
                    } as any;

                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        const toolUseMessages = onMessage.mock.calls
            .map(([msg]) => msg)
            .filter((msg) => msg?.type === 'assistant' && Array.isArray(msg?.message?.content))
            .filter((msg) => msg.message.content.some((c: any) => c?.type === 'tool_use' && c?.id === 'toolu_1'));

        expect(toolUseMessages).toHaveLength(1);
    });

    it('strips duplicate tool_use blocks from later assistant messages that also include non-tool content', async () => {
        const onMessage = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    // Tool use arrives as raw stream events only (so we synthesize a tool_use message).
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_tool_start',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_tool_delta',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'input_json_delta', partial_json: '{\"command\":\"echo hi\"}' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_tool_stop',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: { type: 'content_block_stop' },
                    } as any;

                    // Tool result is delivered as an assembled user message. This forces the synthetic tool_use flush.
                    yield {
                        type: 'user',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        message: {
                            role: 'user',
                            content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'OK', is_error: false }],
                        },
                    } as any;

                    // Some Agent SDK versions can later emit an assistant message that contains both text and a tool_use
                    // block we've already emitted. The duplicate tool_use must be stripped while preserving the text.
                    yield {
                        type: 'assistant',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        message: {
                            role: 'assistant',
                            content: [
                                { type: 'text', text: 'Ran tool.' },
                                { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'echo hi' } },
                            ],
                        },
                    } as any;

                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        const toolUseBlocksSeen = onMessage.mock.calls
            .map(([msg]) => msg)
            .flatMap((msg) => (Array.isArray(msg?.message?.content) ? msg.message.content : []))
            .filter((c: any) => c?.type === 'tool_use' && c?.id === 'toolu_1');

        expect(toolUseBlocksSeen).toHaveLength(1);

        const laterAssistant = onMessage.mock.calls
            .map(([msg]) => msg)
            .find((msg) => msg?.type === 'assistant' && Array.isArray(msg?.message?.content) && msg.message.content.some((c: any) => c?.type === 'text'));

        expect(laterAssistant).toBeTruthy();
        expect(laterAssistant.message.content.some((c: any) => c?.type === 'tool_use' && c?.id === 'toolu_1')).toBe(false);
        expect(laterAssistant.message.content.some((c: any) => c?.type === 'text' && c?.text === 'Ran tool.')).toBe(true);
    });

    it('reconstructs tool_result blocks from stream_event deltas so tool trace is not lost', async () => {
        const onMessage = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_start',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'tool_result', tool_use_id: 'toolu_1' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_delta',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'text_delta', text: 'OK' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_stop',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_stop',
                        },
                    } as any;
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        expect(onMessage.mock.calls.some(([msg]) => msg?.happierPartial === true)).toBe(false);
        expect(onMessage).toHaveBeenCalledWith(expect.objectContaining({
            type: 'user',
            message: expect.objectContaining({
                content: [expect.objectContaining({ type: 'tool_result', tool_use_id: 'toolu_1' })],
            }),
        }));
    });

    it('captures initial tool_result content from content_block_start when no text_delta events are emitted', async () => {
        const onMessage = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_start',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'tool_result', tool_use_id: 'toolu_1', content: 'Spawned successfully.\nagent_id: Alpha@team\n' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_stop',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_stop',
                        },
                    } as any;
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        const toolResult = onMessage.mock.calls
            .map(([msg]) => msg)
            .find((msg) => msg?.type === 'user' && Array.isArray((msg as any)?.message?.content) && (msg as any).message.content.some((c: any) => c?.type === 'tool_result'));
        expect(toolResult).toBeTruthy();
        const block = (toolResult as any).message.content.find((c: any) => c?.type === 'tool_result' && c?.tool_use_id === 'toolu_1');
        expect(block?.content).toContain('Spawned successfully');
        expect(block?.content).toContain('agent_id:');
    });

    it('keeps streamed tool_result reconstruction isolated per sidechain when tool result stream events interleave', async () => {
        const onMessage = vi.fn();

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_main_start',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'tool_result', tool_use_id: 'toolu_main' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_main_delta',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'text_delta', text: 'PWD' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_side_start',
                        session_id: 'sess_1',
                        parent_tool_use_id: 'tool_parent_1',
                        event: {
                            type: 'content_block_start',
                            content_block: { type: 'tool_result', tool_use_id: 'toolu_side' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_side_delta',
                        session_id: 'sess_1',
                        parent_tool_use_id: 'tool_parent_1',
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'text_delta', text: 'LS' },
                        },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_main_stop',
                        session_id: 'sess_1',
                        parent_tool_use_id: null,
                        event: { type: 'content_block_stop' },
                    } as any;
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_side_stop',
                        session_id: 'sess_1',
                        parent_tool_use_id: 'tool_parent_1',
                        event: { type: 'content_block_stop' },
                    } as any;
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true, model: 'claude-3' } as any),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        const toolResultMessages = onMessage.mock.calls
            .map(([msg]) => msg)
            .filter((msg) => msg?.type === 'user' && Array.isArray(msg?.message?.content))
            .filter((msg) => msg.message.content.some((c: any) => c?.type === 'tool_result'));

        expect(toolResultMessages).toEqual(expect.arrayContaining([
            expect.objectContaining({
                parent_tool_use_id: null,
                uuid: 'toolu_main',
                message: expect.objectContaining({
                    content: [expect.objectContaining({
                        type: 'tool_result',
                        tool_use_id: 'toolu_main',
                        content: 'PWD',
                    })],
                }),
            }),
            expect.objectContaining({
                parent_tool_use_id: 'tool_parent_1',
                uuid: 'toolu_side',
                message: expect.objectContaining({
                    content: [expect.objectContaining({
                        type: 'tool_result',
                        tool_use_id: 'toolu_side',
                        content: 'LS',
                    })],
                }),
            }),
        ]));
    });

    it('allows standalone /compact session init to finish so queued prompts keep flowing without waiting for stop', async () => {
        const onReady = vi.fn();
        const onSessionFound = vi.fn();

        let releaseStream!: () => void;
        const streamClosed = new Promise<void>((resolve) => {
            releaseStream = resolve;
        });

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'system',
                        subtype: 'init',
                        session_id: 'sess_compacted_2',
                    } as any;
                    await streamClosed;
                },
                close: vi.fn(() => {
                    releaseStream();
                }),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (!didSendFirst) {
                didSendFirst = true;
                return {
                    message: '/compact',
                    mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
                };
            }

            return {
                message: 'follow-up after compaction',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
            };
        });

        const runnerPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady,
            onSessionFound,
            onMessage: () => {},
            createQuery,
        } as any);

        try {
            await vi.waitFor(() => {
                expect(onReady).toHaveBeenCalledTimes(1);
            });
            await vi.waitFor(() => {
                // One additional long-lived wait arms exact active-turn actions; it does not
                // send the ordinary follow-up before the compact boundary releases the turn.
                expect(nextMessage).toHaveBeenCalledTimes(3);
            });
            expect(onSessionFound).toHaveBeenCalledWith('sess_compacted_2', expect.anything());
        } finally {
            releaseStream();
            await runnerPromise.catch(() => {});
        }
    });

    it('does not let stream_event-only next-turn output keep the result-finalize guard stuck after compaction (queued prompts keep flowing)', async () => {
        const onReady = vi.fn();

        let releaseStream!: () => void;
        const streamClosed = new Promise<void>((resolve) => {
            releaseStream = resolve;
        });

        const receivedPrompts: unknown[] = [];
        const createQuery = vi.fn(({ prompt }: { prompt: string | AsyncIterable<SDKUserMessage> }) => {
            return {
                async *[Symbol.asyncIterator]() {
                    if (typeof prompt === 'string') throw new Error('Expected prompt stream');
                    const input = prompt[Symbol.asyncIterator]();
                    receivedPrompts.push((await input.next()).value?.message.content);
                    // Standalone /compact can finish without a normal result, then the next queued
                    // prompt may emit stream_event output before an assembled assistant message.
                    yield {
                        type: 'system',
                        subtype: 'init',
                        session_id: 'sess_compacted_2',
                    } as any;

                    const followup = (await input.next()).value;
                    receivedPrompts.push(followup?.message.content);

                    // Next turn starts emitting assistant output as stream events only (no assembled
                    // assistant message), then ends with a result message.
                    yield {
                        type: 'stream_event',
                        uuid: 'evt_text_1',
                        session_id: 'sess_compacted_2',
                        parent_tool_use_id: null,
                        event: {
                            type: 'content_block_delta',
                            delta: { type: 'text_delta', text: 'ok' },
                        },
                    } as any;
                    yield { type: 'result', subtype: 'success', user_message_uuid: followup?.uuid } as any;
                    receivedPrompts.push((await input.next()).value?.message.content);

                    await streamClosed;
                },
                close: vi.fn(() => {
                    releaseStream();
                }),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let call = 0;
        const nextMessage = vi.fn(async (selection?: PendingInputSelection) => {
            if (selection && !selection.accepts(undefined)) {
                if (!selection.signal.aborted) {
                    await new Promise<void>((resolve) => selection.signal.addEventListener('abort', () => resolve(), { once: true }));
                }
                return null;
            }
            call++;
            if (call === 1) {
                return { message: '/compact', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }) };
            }
            if (call === 2) {
                return { message: 'follow-up after compaction', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }) };
            }
            if (call === 3) {
                return { message: 'third queued prompt', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }) };
            }
            return null;
        });

        const runnerPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady,
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        try {
            await vi.waitFor(() => {
                expect(receivedPrompts).toEqual([
                    [{ type: 'text', text: '/compact' }],
                    [{ type: 'text', text: 'follow-up after compaction' }],
                    [{ type: 'text', text: 'third queued prompt' }],
                ]);
            });
            expect(onReady).toHaveBeenCalled();
        } finally {
            releaseStream();
            await runnerPromise.catch(() => {});
        }
    });

    it('keeps AskUserQuestion work active after provider auto compact_boundary', async () => {
        const onReady = vi.fn();
        const onSessionFound = vi.fn();
        const onCompletionEvent = vi.fn();
        const onThinkingChange = vi.fn();
        const onMessage = vi.fn();

        let releaseStream!: () => void;
        const streamClosed = new Promise<void>((resolve) => {
            releaseStream = resolve;
        });

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'system',
                        subtype: 'compact_boundary',
                        session_id: 'sess_compacted_boundary_2',
                        compact_metadata: {
                            trigger: 'auto',
                            pre_tokens: 175_000,
                        },
                    } as any;
                    yield {
                        type: 'assistant',
                        parent_tool_use_id: null,
                        session_id: 'sess_compacted_boundary_2',
                        uuid: 'assistant_after_compact_question',
                        message: {
                            id: 'msg_after_compact_question',
                            type: 'message',
                            role: 'assistant',
                            model: 'fake-claude',
                            content: [{
                                type: 'tool_use',
                                id: 'toolu_question_after_compact',
                                name: 'AskUserQuestion',
                                input: { questions: [{ question: 'Continue?', options: [] }] },
                            }],
                            stop_reason: null,
                            stop_sequence: null,
                            usage: { input_tokens: 1, output_tokens: 1 },
                        },
                    } as any;
                    await streamClosed;
                },
                close: vi.fn(() => {
                    releaseStream();
                }),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        const nextMessage = vi.fn(async () => ({
            message: 'long-running prompt that auto-compacts',
            mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
        }));

        const runnerPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady,
            onSessionFound,
            onMessage,
            onCompletionEvent,
            onThinkingChange,
            createQuery,
        } as any);

        try {
            await vi.waitFor(() => {
                expect(onCompletionEvent).toHaveBeenCalledWith(expect.objectContaining({
                    type: 'context-compaction',
                    phase: 'completed',
                }));
            });
            expect(onSessionFound).toHaveBeenCalledWith('sess_compacted_boundary_2', expect.objectContaining({
                source: 'compact',
            }));
            expect(onCompletionEvent).toHaveBeenCalledWith(expect.objectContaining({
                type: 'context-compaction',
                phase: 'completed',
                provider: 'claude',
                source: 'provider-event',
                trigger: 'auto',
                providerSessionId: 'sess_compacted_boundary_2',
                tokenCountBefore: 175_000,
                tokenCountSource: 'claude-compact-metadata.pre_tokens',
                lifecycleId: expect.any(String),
            }));
            expect(onReady).not.toHaveBeenCalled();
            expect(nextMessage).toHaveBeenCalledTimes(2);
            expect(onThinkingChange.mock.calls.map((call) => call[0])).toEqual([true]);
            expect(onMessage).toHaveBeenCalledWith(expect.objectContaining({
                type: 'assistant',
                message: expect.objectContaining({
                    content: expect.arrayContaining([
                        expect.objectContaining({
                            type: 'tool_use',
                            name: 'AskUserQuestion',
                        }),
                    ]),
                }),
            }));
        } finally {
            releaseStream();
            await runnerPromise.catch(() => {});
        }
    });

    it('derives replayed compact_boundary lifecycle identity from the raw boundary evidence', async () => {
        const firstBoundary = {
            type: 'system',
            subtype: 'compact_boundary',
            session_id: 'sess_replayed_compaction',
            uuid: 'f93ad896-fae2-4eb4-82ce-03d4b7ce356e',
            timestamp: '2026-07-07T14:42:06.029Z',
        };
        const replayedBoundary = {
            type: 'system',
            subtype: 'compact_boundary',
            session_id: 'sess_replayed_compaction',
            uuid: 'e11e1611-a694-4a9d-9ebc-8e7d882fff91',
            timestamp: '2026-07-07T14:56:33.493Z',
        };

        const firstRunEvents = await runAgentSdkStreamForCompactionEvents([
            firstBoundary,
            replayedBoundary,
            { type: 'result' },
        ]);
        const replayRunEvents = await runAgentSdkStreamForCompactionEvents([
            replayedBoundary,
            { type: 'result' },
        ]);

        expect(firstRunEvents).toHaveLength(2);
        expect(replayRunEvents).toHaveLength(1);
        expect(firstRunEvents[1]).toMatchObject({
            phase: 'completed',
            providerEventId: 'claude:context-compaction:boundary:session:sess_replayed_compaction:uuid:e11e1611-a694-4a9d-9ebc-8e7d882fff91:timestamp:2026-07-07T14%3A56%3A33.493Z',
            lifecycleId: 'claude:context-compaction:boundary:session:sess_replayed_compaction:uuid:e11e1611-a694-4a9d-9ebc-8e7d882fff91:timestamp:2026-07-07T14%3A56%3A33.493Z',
        });
        expect(replayRunEvents[0]).toMatchObject({
            providerEventId: firstRunEvents[1]?.providerEventId,
            lifecycleId: firstRunEvents[1]?.lifecycleId,
        });
    });

    it('does not infer compaction completion from an isCompactSummary resume row alone', async () => {
        const compactionEvents = await runAgentSdkStreamForCompactionEvents([
            {
                type: 'user',
                isCompactSummary: true,
                parentUuid: 'e11e1611-a694-4a9d-9ebc-8e7d882fff91',
                timestamp: '2026-07-07T14:56:33.492Z',
                message: {
                    role: 'user',
                    content: 'Compaction summary',
                },
            },
            { type: 'result' },
        ]);

        expect(compactionEvents).toEqual([]);
    });

    it('does not collapse multiple compact_boundary events when boundary-specific evidence is missing', async () => {
        const compactionEvents = await runAgentSdkStreamForCompactionEvents([
            {
                type: 'system',
                subtype: 'compact_boundary',
                session_id: 'sess_without_boundary_uuid',
            },
            {
                type: 'system',
                subtype: 'compact_boundary',
                session_id: 'sess_without_boundary_uuid',
            },
            { type: 'result' },
        ]);

        expect(compactionEvents).toHaveLength(2);
        expect(compactionEvents[0]?.providerEventId).toBeUndefined();
        expect(compactionEvents[1]?.providerEventId).toBeUndefined();
        expect(compactionEvents[0]?.lifecycleId).toBe('claude:context-compaction:sess_without_boundary_uuid:1');
        expect(compactionEvents[1]?.lifecycleId).toBe('claude:context-compaction:sess_without_boundary_uuid:2');
    });

    it('allows standalone /compact compact_boundary to finish before pumping queued prompts', async () => {
        const onReady = vi.fn();
        const onSessionFound = vi.fn();
        const onCompletionEvent = vi.fn();
        const onThinkingChange = vi.fn();

        let releaseStream!: () => void;
        const streamClosed = new Promise<void>((resolve) => {
            releaseStream = resolve;
        });

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'system',
                        subtype: 'compact_boundary',
                        session_id: 'sess_manual_compacted_boundary_2',
                        compact_metadata: {
                            trigger: 'manual',
                            pre_tokens: 175_000,
                        },
                    } as any;
                    await streamClosed;
                },
                close: vi.fn(() => {
                    releaseStream();
                }),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        const nextMessage = vi.fn(async () => {
            if (!didSendFirst) {
                didSendFirst = true;
                return {
                    message: '/compact',
                    mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
                };
            }

            return {
                message: 'follow-up after compact boundary',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true }),
            };
        });

        const runnerPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady,
            onSessionFound,
            onMessage: () => {},
            onCompletionEvent,
            onThinkingChange,
            createQuery,
        } as any);

        try {
            await vi.waitFor(() => {
                expect(onReady).toHaveBeenCalledTimes(1);
            });
            await vi.waitFor(() => {
                expect(nextMessage).toHaveBeenCalledTimes(3);
            });
            expect(onSessionFound).toHaveBeenCalledWith('sess_manual_compacted_boundary_2', expect.anything());
            expect(onCompletionEvent).toHaveBeenCalledWith(expect.objectContaining({
                type: 'context-compaction',
                phase: 'started',
                provider: 'claude',
                source: 'user-command',
                trigger: 'manual',
                lifecycleId: expect.any(String),
            }));
            expect(onCompletionEvent).toHaveBeenCalledWith(expect.objectContaining({
                type: 'context-compaction',
                phase: 'completed',
                provider: 'claude',
                source: 'provider-event',
                trigger: 'manual',
                providerSessionId: 'sess_manual_compacted_boundary_2',
                tokenCountBefore: 175_000,
                tokenCountSource: 'claude-compact-metadata.pre_tokens',
                lifecycleId: onCompletionEvent.mock.calls[0]?.[0]?.lifecycleId,
            }));
            expect(onThinkingChange.mock.calls.map((call) => call[0]).slice(0, 2)).toEqual([true, false]);
        } finally {
            releaseStream();
            await runnerPromise.catch(() => {});
        }
    });

    it('does not surface Claude compact hook stdout as transcript content', async () => {
        const onMessage = vi.fn();
        const compactHookStdout = [
            '<local-command-stdout>Compacted PreCompact [/Users/leeroy/.vibe-island/bin/vibe-island-bridge --source claude] completed successfully',
            "PreCompact [python3 '/Users/leeroy/.claude/hooks/claude-island-state.py'] completed successfully",
            "PostCompact [python3 '/Users/leeroy/.claude/hooks/claude-island-state.py'] completed successfully</local-command-stdout>",
        ].join('\n');

        const createQuery = vi.fn((_params: any) => {
            return {
                async *[Symbol.asyncIterator]() {
                    yield {
                        type: 'assistant',
                        uuid: 'hook_stdout',
                        session_id: 'sess_compact_hooks',
                        message: {
                            role: 'assistant',
                            model: 'claude-sonnet',
                            content: [{ type: 'text', text: compactHookStdout }],
                        },
                    } as any;
                    yield { type: 'result' } as any;
                },
                close: vi.fn(),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        await claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => ({
                message: 'hello',
                mode: makeMode({ claudeRemoteAgentSdkEnabled: true, model: 'claude-3' } as any),
            }),
            onReady: () => {},
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        expect(onMessage.mock.calls.map(([message]) => JSON.stringify(message)).join('\n')).not.toContain('<local-command-stdout>');
        expect(onMessage.mock.calls.map(([message]) => JSON.stringify(message)).join('\n')).not.toContain('PreCompact');
    });
});

describe('claudeRemoteAgentSdk transcript order at turn boundaries', () => {
    const createClaudeTranscript = () => {
        const admittedRows: string[] = [];
        const messageQueue = new OutgoingMessageQueue(rows => {
            for (const { message } of rows) admittedRows.push(`sdk:${String(message.uuid ?? message.type)}`);
        });
        let segmentCount = 0;
        const writer = createStreamedTranscriptWriter({
            provider: 'claude',
            session: createClaudeRemoteStreamedTranscriptSession({
                sendAgentMessageEphemeral: () => ({ accepted: true, epoch: 0 }),
                enqueueAgentMessageCommitted: async (_provider, body) => {
                    admittedRows.push(body.type === 'message' ? `text:${body.message}` : body.type);
                    return { persisted: true, delivered: false };
                },
            }, messageQueue),
            makeLocalId: () => `segment-${++segmentCount}`,
            initialCheckpointDelayMs: 10_000,
            checkpointIntervalMs: 10_000,
            checkpointMinChars: 999,
        });
        writer.setCommitProvenance({ kind: 'non_dependent', source: 'external' });
        messageQueue.enqueue({ type: 'assistant', uuid: 'earlier-row', message: { role: 'assistant', content: [] } });
        return { admittedRows, messageQueue, writer };
    };

    const createGate = () => {
        let open = () => {};
        const opened = new Promise<void>((resolve) => {
            open = resolve;
        });
        return { open: () => open(), opened };
    };

    const rootTextDelta = (text: string) => ({
        type: 'stream_event',
        session_id: 'sess_1',
        parent_tool_use_id: null,
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
    });

    const runClaude = (params: {
        stream: (prompt: AsyncIterable<SDKUserMessage>) => AsyncGenerator<unknown>;
        writer: StreamedTranscriptWriter;
        onMessage: (message: any) => void;
        setTurnInterrupt?: (next: (() => Promise<void>) | null) => void;
        onReady?: (outcome?: 'interrupted') => void;
        onPromptAcceptedByProvider?: () => void;
    }) => {
        let didSendPrompt = false;
        // The external Agent SDK query is the boundary; the runner, writer and queue are real.
        const query = {
            interrupt: async () => {},
            close: () => {},
            setPermissionMode: async () => {},
            setModel: async () => {},
            setMaxThinkingTokens: async () => {},
            supportedCommands: async () => [],
            supportedModels: async () => [],
        };
        return claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => {
                if (didSendPrompt) return null;
                didSendPrompt = true;
                return { message: 'hello', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }), userMessageLocalIds: ['pending-input'] };
            },
            onReady: params.onReady ?? (() => {}),
            onSessionFound: () => {},
            onMessage: params.onMessage,
            onPromptAcceptedByProvider: params.onPromptAcceptedByProvider,
            setTurnInterrupt: params.setTurnInterrupt,
            streamedTranscriptWriter: params.writer,
            createQuery: ({ prompt }: { prompt: AsyncIterable<SDKUserMessage> }) => ({
                ...query, [Symbol.asyncIterator]: () => params.stream(prompt),
            }) as unknown as Query,
        } as any);
    };

    it('admits streamed text between the earlier SDK row and the next tool call', async () => {
        const { admittedRows, messageQueue, writer } = createClaudeTranscript();
        const emitted: any[] = [];
        const streamEnd = createGate();
        const run = runClaude({
            writer,
            onMessage: (message) => {
                emitted.push(message);
                messageQueue.enqueue(message);
            },
            stream: async function* () {
                yield rootTextDelta('I will inspect that.');
                yield {
                    type: 'stream_event',
                    session_id: 'sess_1',
                    parent_tool_use_id: null,
                    event: { type: 'content_block_start', content_block: { type: 'tool_use', id: 'tool_1', name: 'Read', input: {} } },
                };
                yield {
                    type: 'assistant',
                    uuid: 'tool-row',
                    session_id: 'sess_1',
                    parent_tool_use_id: null,
                    message: {
                        role: 'assistant',
                        content: [
                            { type: 'text', text: 'I will inspect that.' },
                            { type: 'tool_use', id: 'tool_1', name: 'Read', input: {} },
                        ],
                    },
                };
                await streamEnd.opened;
                yield { type: 'result', subtype: 'success', session_id: 'sess_1' };
            },
        });
        try {
            await vi.waitFor(() => expect(emitted.map((message) => message.uuid)).toContain('tool-row'), { timeout: 1_000 });
        } finally {
            streamEnd.open();
            await run.finally(() => messageQueue.flush());
            messageQueue.destroy();
        }

        expect(admittedRows.slice(0, 3)).toEqual(['sdk:earlier-row', 'text:I will inspect that.', 'sdk:tool-row']);
    });

    it('admits dirty streamed output before an attributed result settles the next Pending input', async () => {
        const { admittedRows, messageQueue, writer } = createClaudeTranscript();
        await runClaude({
            writer,
            onMessage: (message) => messageQueue.enqueue(message),
            onPromptAcceptedByProvider: () => {
                void messageQueue.runInOrder(async () => { admittedRows.push('settled:pending-input'); });
            },
            stream: async function* (prompt) {
                const submitted = (await prompt[Symbol.asyncIterator]().next()).value;
                yield rootTextDelta('Output before acceptance');
                yield { type: 'result', subtype: 'success', session_id: 'sess_1', user_message_uuid: submitted?.uuid };
            },
        }).finally(() => messageQueue.flush());
        messageQueue.destroy();
        expect(admittedRows.slice(0, 3)).toEqual([
            'sdk:earlier-row', 'text:Output before acceptance', 'settled:pending-input',
        ]);
    });

    it('admits interrupted text ahead of the interruption marker and settles the turn', async () => {
        const { admittedRows, messageQueue, writer } = createClaudeTranscript();
        const turnInterrupt: { current: (() => Promise<void>) | null } = { current: null };
        const textConsumed = createGate();
        const interruptRequested = createGate();
        const streamEnd = createGate();
        let settledOutcome: string | null = null;
        const run = runClaude({
            writer,
            onMessage: (message) => messageQueue.enqueue(message),
            setTurnInterrupt: (next) => {
                if (next) turnInterrupt.current = next;
            },
            onReady: (outcome) => {
                settledOutcome = outcome ?? 'ready';
            },
            stream: async function* () {
                yield rootTextDelta('Partial answer');
                textConsumed.open();
                await interruptRequested.opened;
                // Claude answers an accepted interrupt with this row and an error result.
                yield {
                    type: 'user',
                    uuid: 'interrupt-marker',
                    session_id: 'sess_1',
                    parent_tool_use_id: null,
                    message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] },
                };
                yield { type: 'result', subtype: 'error_during_execution', is_error: true, session_id: 'sess_1' };
                await streamEnd.opened;
            },
        });
        try {
            await textConsumed.opened;
            const interrupt = turnInterrupt.current;
            if (!interrupt) throw new Error('Expected the runner to register its turn interrupt');
            await interrupt();
            interruptRequested.open();
            await vi.waitFor(() => expect(settledOutcome).toBe('interrupted'), { timeout: 1_000 });
        } finally {
            streamEnd.open();
            await run.finally(() => messageQueue.flush());
            messageQueue.destroy();
        }

        expect(admittedRows.slice(0, 3)).toEqual(['sdk:earlier-row', 'text:Partial answer', 'sdk:interrupt-marker']);
    });

    it.each([
        { streamedText: 'Answer one', resultTextRows: 0 },
        { streamedText: null, resultTextRows: 1 },
    ])('keeps reading past a result that retains queued prompts (streamed text: $streamedText)', async ({ streamedText, resultTextRows }) => {
        const { messageQueue, writer } = createClaudeTranscript();
        const emitted: any[] = [];
        const streamEnd = createGate();
        const run = runClaude({
            writer,
            onMessage: (message) => {
                emitted.push(message);
                messageQueue.enqueue(message);
            },
            stream: async function* () {
                if (streamedText) yield rootTextDelta(streamedText);
                // Claude still owes answers to queued prompts, so it keeps working after this result.
                yield { type: 'result', subtype: 'success', session_id: 'sess_1', result: 'Answer one', queued_turn_count: 1 };
                yield {
                    type: 'assistant',
                    uuid: 'next-answer-row',
                    session_id: 'sess_1',
                    parent_tool_use_id: null,
                    message: { role: 'assistant', content: [{ type: 'text', text: 'Answer two' }] },
                };
                await streamEnd.opened;
            },
        });
        try {
            await vi.waitFor(() => expect(emitted.map((message) => message.uuid)).toContain('next-answer-row'), { timeout: 1_000 });
        } finally {
            streamEnd.open();
            await run.finally(() => messageQueue.flush());
            messageQueue.destroy();
        }

        // Admitted streamed text is the answer, so the result text is only a fallback when nothing streamed.
        const resultTextMessages = emitted.filter((message) => message.type === 'assistant'
            && message.message?.content?.some((block: any) => block?.type === 'text' && block.text === 'Answer one'));
        expect(resultTextMessages).toHaveLength(resultTextRows);
    });
});
