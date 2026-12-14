import { describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SessionRuntimeActivitySnapshot } from '@happier-dev/protocol';
import { claudeRemoteAgentSdk } from './claudeRemoteAgentSdk';
import { makeMode } from './claudeRemoteAgentSdk.testkit';
import { createClaudeRuntimeActivityEvidence } from './runtimeActivityEvidence';
import { createClaudeProviderRuntimeActivityAdapter } from '@/backends/claude/providerActivity/createClaudeProviderRuntimeActivityAdapter';

function createDeferred<T>() {
    let resolve: (value: T) => void = () => {};
    let reject: (reason?: unknown) => void = () => {};
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

async function waitForInterruptHandler(
    getter: () => (() => Promise<void>) | null,
    maxAttempts = 100,
): Promise<() => Promise<void>> {
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const handler = getter();
        if (handler) return handler;
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
    throw new Error('interrupt handler was not registered');
}

function makeRuntimeActivityTracker() {
    const evidence = createClaudeRuntimeActivityEvidence();
    const published: Array<{ snapshot: SessionRuntimeActivitySnapshot; reason: string }> = [];
    const adapter = createClaudeProviderRuntimeActivityAdapter({
        providerActivityLedger: evidence.providerActivityLedger,
        contributionHandle: {
            report: async (snapshot, reason) => {
                published.push({ snapshot, reason });
            },
            markUnknown: async (reason) => {
                published.push({ snapshot: { state: 'unknown', activeCount: 0 }, reason });
            },
            dispose: async () => {},
        },
    });
    return { evidence, adapter, published };
}

describe('claudeRemoteAgentSdk background task interrupt & pending stall fixes (#1211)', () => {
    it('stops all concurrent active background tasks on interruptTurn()', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-bg-fix-a-'));
        const transcriptPath = join(dir, 'sess_fix_a.jsonl');
        await writeFile(transcriptPath, '', 'utf8');

        const { evidence, adapter } = makeRuntimeActivityTracker();
        let interruptHandler: (() => Promise<void>) | null = null;
        const resultEmitted = createDeferred<void>();
        const finishQuery = createDeferred<void>();

        const stopTask = vi.fn(async (taskId: string) => {
            await adapter.observeActivity({
                activity: { type: 'terminal', sessionId: 'sess_fix_a', taskId, terminalStatus: 'stopped' },
                evidence: 'live',
            });
        });
        const interrupt = vi.fn(async () => {});

        const createQuery = vi.fn((_params: any) => ({
            async *[Symbol.asyncIterator]() {
                yield { type: 'system', subtype: 'init', session_id: 'sess_fix_a' } as any;
                yield { type: 'system', subtype: 'task_started', task_id: 'task_1', task_type: 'local_bash', session_id: 'sess_fix_a' } as any;
                yield { type: 'system', subtype: 'task_started', task_id: 'task_2', task_type: 'local_bash', session_id: 'sess_fix_a' } as any;
                yield { type: 'result', subtype: 'success', session_id: 'sess_fix_a', result: 'Started 2 bg tasks', is_error: false } as any;
                resultEmitted.resolve(undefined);
                await finishQuery.promise;
            },
            stopTask,
            interrupt,
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
        }));

        let sentInitial = false;
        const runPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath,
            path: dir,
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => {
                if (!sentInitial) {
                    sentInitial = true;
                    return { message: 'start bg tasks', mode: makeMode() };
                }
                await finishQuery.promise;
                return null;
            },
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            setTurnInterrupt: (handler: (() => Promise<void>) | null) => {
                interruptHandler = handler;
            },
            providerRuntimeActivityEvidence: evidence,
            runtimeActivityAdapter: adapter,
            createQuery,
        } as any);

        await resultEmitted.promise;
        await vi.waitFor(() => {
            expect(adapter.readCurrentState()).toBe('active');
        });
        expect(evidence.providerActivityLedger.getObservedActiveProviderTaskCount()).toBe(2);

        const handler = await waitForInterruptHandler(() => interruptHandler);
        await handler();

        expect(stopTask).toHaveBeenCalledTimes(2);
        expect(stopTask).toHaveBeenCalledWith('task_1');
        expect(stopTask).toHaveBeenCalledWith('task_2');
        expect(interrupt).not.toHaveBeenCalled();
        expect(adapter.readCurrentState()).toBe('idle');
        expect(evidence.providerActivityLedger.getObservedActiveProviderTaskCount()).toBe(0);

        finishQuery.resolve(undefined);
        await runPromise;
    });

    it('interrupts active foreground turn even when a headless local_bash task started during the turn', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-bg-fix-b-'));
        const transcriptPath = join(dir, 'sess_fix_b.jsonl');
        await mkdir(dir, { recursive: true });
        await writeFile(transcriptPath, '', 'utf8');

        const { evidence, adapter } = makeRuntimeActivityTracker();
        let interruptHandler: (() => Promise<void>) | null = null;
        const taskStarted = createDeferred<void>();
        const releaseForegroundTurnResult = createDeferred<void>();
        const finishAll = createDeferred<void>();

        const stopTask = vi.fn(async (taskId: string) => {
            await adapter.observeActivity({
                activity: { type: 'terminal', sessionId: 'sess_fix_b', taskId, terminalStatus: 'stopped' },
                evidence: 'live',
            });
        });
        const interrupt = vi.fn(async () => {
            releaseForegroundTurnResult.resolve(undefined);
        });

        const createQuery = vi.fn((params: any) => ({
            async *[Symbol.asyncIterator]() {
                const input = (params.prompt as AsyncIterable<any>)[Symbol.asyncIterator]();
                const first = await input.next();
                yield { type: 'system', subtype: 'init', session_id: 'sess_fix_b' } as any;
                yield { type: 'system', subtype: 'task_started', task_id: 'task_1', task_type: 'local_bash', session_id: 'sess_fix_b' } as any;
                taskStarted.resolve(undefined);

                await releaseForegroundTurnResult.promise;
                yield {
                    type: 'result',
                    subtype: 'error_during_execution',
                    session_id: 'sess_fix_b',
                    errors: ['Interrupted by user'],
                    user_message_uuid: first.value?.uuid,
                } as any;
                await finishAll.promise;
            },
            stopTask,
            interrupt,
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
        }));

        let sentInitial = false;
        const onReady = vi.fn();
        const runPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath,
            path: dir,
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => {
                if (!sentInitial) {
                    sentInitial = true;
                    return { message: 'initial', mode: makeMode() };
                }
                await finishAll.promise;
                return null;
            },
            onReady,
            onSessionFound: () => {},
            onMessage: () => {},
            setTurnInterrupt: (handler: (() => Promise<void>) | null) => {
                interruptHandler = handler;
            },
            providerRuntimeActivityEvidence: evidence,
            runtimeActivityAdapter: adapter,
            createQuery,
        } as any);

        await taskStarted.promise;
        await new Promise((resolve) => setTimeout(resolve, 0));

        const handler = await waitForInterruptHandler(() => interruptHandler);
        await handler();

        expect(stopTask).toHaveBeenCalledWith('task_1');
        expect(interrupt).toHaveBeenCalledTimes(1);
        await vi.waitFor(() => {
            expect(onReady).toHaveBeenCalledTimes(1);
        });

        finishAll.resolve(undefined);
        await runPromise;
    });

    it('keeps nextMessagePump alive after deferring Send as new so Send to agent now interrupts immediately and deferred prompts still drain', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-bg-fix-c-'));
        const transcriptPath = join(dir, 'sess_fix_c.jsonl');
        await mkdir(dir, { recursive: true });
        await writeFile(transcriptPath, '', 'utf8');

        const pushedUserPrompts: string[] = [];
        const firstPromptSeen = createDeferred<void>();
        const releaseInterruptedFirstTurn = createDeferred<void>();
        const finishAll = createDeferred<void>();

        const stopTask = vi.fn(async (_taskId: string) => {});
        const interrupt = vi.fn(async () => {
            releaseInterruptedFirstTurn.resolve(undefined);
        });

        const createQuery = vi.fn((params: any) => ({
            async *[Symbol.asyncIterator]() {
                const input = (params.prompt as AsyncIterable<any>)[Symbol.asyncIterator]();
                const readText = (msg: any) => msg?.message?.content?.[0]?.text ?? msg?.message?.content;

                const first = await input.next();
                if (!first.done) pushedUserPrompts.push(String(readText(first.value)));
                yield { type: 'system', subtype: 'init', session_id: 'sess_fix_c' } as any;
                firstPromptSeen.resolve(undefined);

                await releaseInterruptedFirstTurn.promise;

                const second = await input.next();
                if (!second.done) pushedUserPrompts.push(String(readText(second.value)));
                yield {
                    type: 'result',
                    subtype: 'error_during_execution',
                    session_id: 'sess_fix_c',
                    errors: ['Interrupted by user'],
                    user_message_uuid: first.value?.uuid,
                } as any;
                yield {
                    type: 'result',
                    subtype: 'success',
                    session_id: 'sess_fix_c',
                    result: 'Handled send-to-agent-now',
                    user_message_uuid: second.value?.uuid,
                    is_error: false,
                } as any;

                const third = await input.next();
                if (!third.done) pushedUserPrompts.push(String(readText(third.value)));
                yield {
                    type: 'result',
                    subtype: 'success',
                    session_id: 'sess_fix_c',
                    result: 'Handled deferred send-as-new',
                    user_message_uuid: third.value?.uuid,
                    is_error: false,
                } as any;

                await finishAll.promise;
            },
            stopTask,
            interrupt,
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
        }));

        type NextPrompt = {
            message: string;
            mode: ReturnType<typeof makeMode>;
            userMessageLocalIds?: readonly string[];
            pendingProviderAction?: 'interrupt_and_send' | 'steer';
        };
        const queue: NextPrompt[] = [
            { message: 'initial', mode: makeMode(), userMessageLocalIds: ['u-initial'] },
        ];
        let waitingResolver: ((value: NextPrompt | null) => void) | null = null;
        let preemptionWakeResolver: ((value: boolean) => void) | null = null;
        let nextMessageCalls = 0;
        let resolvedNextMessageCalls = 0;
        const pushQueuedPrompt = (prompt: NextPrompt | null) => {
            if (waitingResolver) {
                const resolve = waitingResolver;
                waitingResolver = null;
                resolvedNextMessageCalls += 1;
                resolve(prompt);
            } else if (prompt) {
                queue.push(prompt);
                const wake = preemptionWakeResolver;
                if (wake) {
                    preemptionWakeResolver = null;
                    wake(true);
                }
            }
        };

        const runPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath,
            path: dir,
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            waitForDeferredPreemptionWake: (signal: AbortSignal) => new Promise<boolean>((resolve) => {
                if (signal.aborted) {
                    resolve(false);
                    return;
                }
                const onAbort = () => {
                    if (preemptionWakeResolver === finish) {
                        preemptionWakeResolver = null;
                    }
                    resolve(false);
                };
                const finish = (value: boolean) => {
                    signal.removeEventListener('abort', onAbort);
                    resolve(value);
                };
                signal.addEventListener('abort', onAbort, { once: true });
                preemptionWakeResolver = finish;
            }),
            nextMessage: async () => {
                nextMessageCalls += 1;
                if (queue.length > 0) {
                    resolvedNextMessageCalls += 1;
                    return queue.shift()!;
                }
                return await new Promise<NextPrompt | null>((resolve) => {
                    waitingResolver = resolve;
                });
            },
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            createQuery,
        } as any);

        await firstPromptSeen.promise;
        await new Promise((resolve) => setTimeout(resolve, 0));

        // 1. User sends "Send as new" (ordinary enqueue -> pendingProviderAction: undefined) while Turn 1 is active.
        pushQueuedPrompt({ message: 'send-as-new', mode: makeMode(), userMessageLocalIds: ['u-as-new'] });
        await vi.waitFor(() => {
            expect(resolvedNextMessageCalls).toBe(2);
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(pushedUserPrompts).toEqual(['initial']);

        // 2. While Turn 1 is STILL blocked, user sends "Send to agent now" (interrupt_and_send).
        // Pump must stay alive, pull it immediately, interrupt Turn 1, and deliver it before the deferred prompt.
        pushQueuedPrompt({
            message: 'send-to-agent-now',
            mode: makeMode(),
            userMessageLocalIds: ['u-now'],
            pendingProviderAction: 'interrupt_and_send',
        });

        await vi.waitFor(() => {
            expect(interrupt).toHaveBeenCalledTimes(1);
            expect(pushedUserPrompts).toEqual(['initial', 'send-to-agent-now', 'send-as-new']);
        });
        expect(nextMessageCalls).toBeGreaterThanOrEqual(3);

        finishAll.resolve(undefined);
        pushQueuedPrompt(null);
        await runPromise;
    });

    it('restores thinking=true when foreground turn continues after abort or reopens via post-result tool_use reaction', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-bg-fix-d-'));
        const transcriptPath = join(dir, 'sess_fix_d.jsonl');
        await writeFile(transcriptPath, '', 'utf8');

        const { evidence, adapter } = makeRuntimeActivityTracker();
        const thinkingEvents: boolean[] = [];
        const promptStarted = vi.fn();
        let interruptHandler: (() => Promise<void>) | null = null;
        const firstTaskStarted = createDeferred<void>();
        const emitPostAbortContinuation = createDeferred<void>();
        const emitPostResultToolReaction = createDeferred<void>();
        const finishAll = createDeferred<void>();

        const stopTask = vi.fn(async (_taskId: string) => {});

        const createQuery = vi.fn((_params: any) => ({
            async *[Symbol.asyncIterator]() {
                yield { type: 'system', subtype: 'init', session_id: 'sess_fix_d' } as any;
                yield { type: 'system', subtype: 'task_started', task_id: 'task_sub_1', session_id: 'sess_fix_d' } as any;
                firstTaskStarted.resolve(undefined);

                await emitPostAbortContinuation.promise;
                // Foreground turn did NOT finish after stopTask; it kept streaming a new tool call!
                yield {
                    type: 'stream_event',
                    session_id: 'sess_fix_d',
                    parent_tool_use_id: null,
                    event: {
                        type: 'content_block_start',
                        index: 0,
                        content_block: { type: 'tool_use', id: 'toolu_after_abort', name: 'Read', input: {} },
                    },
                } as any;
                yield { type: 'result', subtype: 'success', session_id: 'sess_fix_d', result: 'First phase done', is_error: false } as any;

                await emitPostResultToolReaction.promise;
                // Post-result task_notification reaction starts tool execution without stream_event message_start.
                yield {
                    type: 'system',
                    subtype: 'task_notification',
                    task_id: 'task_sub_1',
                    status: 'completed',
                    session_id: 'sess_fix_d',
                } as any;
                yield {
                    type: 'assistant',
                    session_id: 'sess_fix_d',
                    parent_tool_use_id: null,
                    message: {
                        role: 'assistant',
                        content: [{ type: 'tool_use', id: 'toolu_reaction', name: 'Bash', input: { command: 'echo ok' } }],
                    },
                } as any;
                await finishAll.promise;
                yield { type: 'result', subtype: 'success', session_id: 'sess_fix_d', result: 'Reaction done', is_error: false } as any;
            },
            stopTask,
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
        }));

        let sentInitial = false;
        const runPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath,
            path: dir,
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => {
                if (!sentInitial) {
                    sentInitial = true;
                    return { message: 'start', mode: makeMode() };
                }
                await finishAll.promise;
                return null;
            },
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            onProviderPromptStarted: () => {
                promptStarted();
            },
            onThinkingChange: (thinking: boolean) => {
                thinkingEvents.push(thinking);
            },
            setTurnInterrupt: (handler: (() => Promise<void>) | null) => {
                interruptHandler = handler;
            },
            providerRuntimeActivityEvidence: evidence,
            runtimeActivityAdapter: adapter,
            createQuery,
        } as any);

        await firstTaskStarted.promise;
        await new Promise((resolve) => setTimeout(resolve, 0));

        const handler = await waitForInterruptHandler(() => interruptHandler);
        await handler();
        expect(thinkingEvents).toEqual([true, false]);

        // Foreground continues after partial abort -> thinking must flip back to true so UI shows Abort again!
        emitPostAbortContinuation.resolve(undefined);
        await vi.waitFor(() => {
            expect(thinkingEvents).toEqual([true, false, true, false]);
        });
        expect(promptStarted).toHaveBeenCalled();

        // Post-result task_notification reaction invokes tool_use -> thinking reopens to true!
        const eventsBeforeReaction = thinkingEvents.length;
        emitPostResultToolReaction.resolve(undefined);
        await vi.waitFor(() => {
            expect(thinkingEvents.length).toBeGreaterThan(eventsBeforeReaction);
            expect(thinkingEvents.at(-1)).toBe(true);
        });

        finishAll.resolve(undefined);
        await runPromise;
        expect(thinkingEvents.at(-1)).toBe(false);
    });

    it('preserves detached headless background tasks on Send to agent now (interrupt_and_send)', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-bg-fix-e-'));
        const transcriptPath = join(dir, 'sess_fix_e.jsonl');
        await writeFile(transcriptPath, '', 'utf8');

        const { evidence, adapter } = makeRuntimeActivityTracker();
        let waitingResolver: ((value: any) => void) | null = null;
        const firstResultDone = createDeferred<void>();
        const interruptAndSendDelivered = createDeferred<void>();
        const finishAll = createDeferred<void>();

        const stopTask = vi.fn(async (_taskId: string) => {});
        const interrupt = vi.fn(async () => {});

        const createQuery = vi.fn((params: any) => ({
            async *[Symbol.asyncIterator]() {
                const input = (params.prompt as AsyncIterable<any>)[Symbol.asyncIterator]();
                const first = await input.next();
                yield { type: 'system', subtype: 'init', session_id: 'sess_fix_e' } as any;
                yield { type: 'system', subtype: 'task_started', task_id: 'task_bg_1', task_type: 'local_bash', session_id: 'sess_fix_e' } as any;
                yield {
                    type: 'result',
                    subtype: 'success',
                    session_id: 'sess_fix_e',
                    result: 'Detached task started',
                    user_message_uuid: first.value?.uuid,
                    is_error: false,
                } as any;
                firstResultDone.resolve(undefined);

                const second = await input.next();
                if (!second.done) {
                    interruptAndSendDelivered.resolve(undefined);
                    yield {
                        type: 'result',
                        subtype: 'success',
                        session_id: 'sess_fix_e',
                        result: 'Replied after interrupt_and_send',
                        user_message_uuid: second.value?.uuid,
                        is_error: false,
                    } as any;
                }
                await finishAll.promise;
            },
            stopTask,
            interrupt,
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
        }));

        let sentInitial = false;
        const runPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath,
            path: dir,
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => {
                if (!sentInitial) {
                    sentInitial = true;
                    return { message: 'initial', mode: makeMode() };
                }
                return await new Promise((resolve) => {
                    waitingResolver = resolve;
                });
            },
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            providerRuntimeActivityEvidence: evidence,
            runtimeActivityAdapter: adapter,
            createQuery,
        } as any);

        await firstResultDone.promise;
        await vi.waitFor(() => {
            expect(adapter.readCurrentState()).toBe('active');
            expect(waitingResolver).not.toBeNull();
        });

        const firstPendingNext = waitingResolver!;
        waitingResolver = null;
        firstPendingNext({
            message: 'send to agent now',
            mode: makeMode(),
            pendingProviderAction: 'interrupt_and_send',
        });

        await interruptAndSendDelivered.promise;
        expect(interrupt).toHaveBeenCalledTimes(1);
        expect(stopTask).not.toHaveBeenCalled();
        expect(adapter.readCurrentState()).toBe('active');

        finishAll.resolve(undefined);
        await new Promise((resolve) => setTimeout(resolve, 0));
        const endPendingNext = waitingResolver as ((value: any) => void) | null;
        endPendingNext?.(null);
        await runPromise;
    });

    it('escalates a subsequent interruptTurn() to response.interrupt() if an already-stopped foreground task keeps running', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-bg-fix-f-'));
        const transcriptPath = join(dir, 'sess_fix_f.jsonl');
        await writeFile(transcriptPath, '', 'utf8');

        const { evidence, adapter } = makeRuntimeActivityTracker();
        const thinkingEvents: boolean[] = [];
        let interruptHandler: (() => Promise<void>) | null = null;
        const firstTaskStarted = createDeferred<void>();
        const releaseSecondStreamEvent = createDeferred<void>();
        const releaseResult = createDeferred<void>();

        const stopTask = vi.fn(async (_taskId: string) => {});
        const interrupt = vi.fn(async () => {
            releaseResult.resolve(undefined);
        });

        const createQuery = vi.fn((_params: any) => ({
            async *[Symbol.asyncIterator]() {
                yield { type: 'system', subtype: 'init', session_id: 'sess_fix_f' } as any;
                yield { type: 'system', subtype: 'task_started', task_id: 'task_sub_1', session_id: 'sess_fix_f' } as any;
                firstTaskStarted.resolve(undefined);

                await releaseSecondStreamEvent.promise;
                yield {
                    type: 'stream_event',
                    session_id: 'sess_fix_f',
                    parent_tool_use_id: null,
                    event: {
                        type: 'content_block_start',
                        index: 0,
                        content_block: { type: 'text', text: '' },
                    },
                } as any;

                await releaseResult.promise;
                yield {
                    type: 'result',
                    subtype: 'error_during_execution',
                    session_id: 'sess_fix_f',
                    errors: ['Interrupted by user'],
                } as any;
            },
            stopTask,
            interrupt,
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
        }));

        let sentInitial = false;
        const runPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath,
            path: dir,
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => {
                if (!sentInitial) {
                    sentInitial = true;
                    return { message: 'start', mode: makeMode() };
                }
                await releaseResult.promise;
                return null;
            },
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            onThinkingChange: (thinking: boolean) => {
                thinkingEvents.push(thinking);
            },
            setTurnInterrupt: (handler: (() => Promise<void>) | null) => {
                interruptHandler = handler;
            },
            providerRuntimeActivityEvidence: evidence,
            runtimeActivityAdapter: adapter,
            createQuery,
        } as any);

        await firstTaskStarted.promise;
        await new Promise((resolve) => setTimeout(resolve, 0));

        const handler = await waitForInterruptHandler(() => interruptHandler);
        // 1st abort calls stopTask('task_sub_1') without interrupt().
        await handler();
        expect(stopTask).toHaveBeenCalledTimes(1);
        expect(interrupt).not.toHaveBeenCalled();

        // Turn keeps streaming -> thinking restores to true so UI re-exposes Abort.
        releaseSecondStreamEvent.resolve(undefined);
        await vi.waitFor(() => {
            expect(thinkingEvents).toEqual([true, false, true]);
        });

        // 2nd abort sees 'task_sub_1' already had stopTask requested -> escalates to response.interrupt()!
        await handler();
        expect(interrupt).toHaveBeenCalledTimes(1);

        await runPromise;
    });

    it('waits for old-turn onReady() before releasing deferred ordinary prompt to start a new turn', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-bg-fix-g-'));
        const transcriptPath = join(dir, 'sess_fix_g.jsonl');
        await writeFile(transcriptPath, '', 'utf8');

        const { evidence, adapter } = makeRuntimeActivityTracker();
        const firstPromptSeen = createDeferred<void>();
        const deferredPromptBuffered = createDeferred<void>();
        const onReadyStarted = createDeferred<void>();
        const releaseOnReady = createDeferred<void>();
        const secondPromptSeen = createDeferred<void>();
        const events: string[] = [];
        const thinkingEvents: boolean[] = [];
        let beforePromptCalls = 0;

        const readText = (msg: any): string => {
            const content = msg?.message?.content;
            if (typeof content === 'string') return content;
            if (Array.isArray(content)) {
                return content.map((part: any) => (typeof part?.text === 'string' ? part.text : '')).join('');
            }
            return '';
        };

        const createQuery = vi.fn((params: any) => ({
            async *[Symbol.asyncIterator]() {
                const input = params.prompt[Symbol.asyncIterator]();
                const first = await input.next();
                if (!first.done) events.push(`input:${readText(first.value)}`);
                yield { type: 'system', subtype: 'init', session_id: 'sess_fix_g' } as any;
                firstPromptSeen.resolve(undefined);

                await deferredPromptBuffered.promise;
                yield {
                    type: 'result',
                    subtype: 'success',
                    session_id: 'sess_fix_g',
                    result: 'First turn done',
                    user_message_uuid: first.value?.uuid,
                    is_error: false,
                } as any;

                const second = await input.next();
                if (!second.done) events.push(`input:${readText(second.value)}`);
                secondPromptSeen.resolve(undefined);
                yield {
                    type: 'result',
                    subtype: 'success',
                    session_id: 'sess_fix_g',
                    result: 'Follow-up turn done',
                    user_message_uuid: second.value?.uuid,
                    is_error: false,
                } as any;
            },
            stopTask: vi.fn(async () => {}),
            interrupt: vi.fn(async () => {}),
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
        }));

        let nextMessageCount = 0;
        const runPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath,
            path: dir,
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            waitForDeferredPreemptionWake: (signal: AbortSignal) => new Promise<boolean>((resolve) => {
                deferredPromptBuffered.resolve(undefined);
                if (signal.aborted) {
                    resolve(false);
                    return;
                }
                signal.addEventListener('abort', () => resolve(false), { once: true });
            }),
            nextMessage: async () => {
                nextMessageCount += 1;
                if (nextMessageCount === 1) {
                    return { message: 'initial', mode: makeMode(), userMessageLocalIds: ['u-1'] };
                }
                if (nextMessageCount === 2) {
                    await firstPromptSeen.promise;
                    return { message: 'follow-up', mode: makeMode(), userMessageLocalIds: ['u-2'] };
                }
                await secondPromptSeen.promise;
                return null;
            },
            onBeforeProviderPrompt: async () => {
                beforePromptCalls += 1;
                events.push(`beforePrompt:${beforePromptCalls}`);
            },
            onReady: async () => {
                if (beforePromptCalls === 1) {
                    events.push('onReady:first:start');
                    onReadyStarted.resolve(undefined);
                    await releaseOnReady.promise;
                    events.push('onReady:first:end');
                }
            },
            onSessionFound: () => {},
            onMessage: () => {},
            onThinkingChange: (thinking: boolean) => {
                thinkingEvents.push(thinking);
                events.push(`thinking:${String(thinking)}`);
            },
            providerRuntimeActivityEvidence: evidence,
            runtimeActivityAdapter: adapter,
            createQuery,
        } as any);

        await onReadyStarted.promise;
        await new Promise((resolve) => setTimeout(resolve, 15));

        expect(beforePromptCalls).toBe(1);
        expect(thinkingEvents).toEqual([true, false]);

        releaseOnReady.resolve(undefined);
        await runPromise;

        expect(beforePromptCalls).toBe(2);
        expect(events.indexOf('onReady:first:end')).toBeGreaterThan(-1);
        expect(events.indexOf('beforePrompt:2')).toBeGreaterThan(events.indexOf('onReady:first:end'));
        const secondThinkingTrueIdx = events.indexOf('thinking:true', events.indexOf('onReady:first:start'));
        expect(secondThinkingTrueIdx).toBeGreaterThan(events.indexOf('onReady:first:end'));
    });

    it('retains a preemption wake fired while opts.nextMessage() is returning a deferred ordinary prompt', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-bg-fix-h-'));
        const transcriptPath = join(dir, 'sess_fix_h.jsonl');
        await writeFile(transcriptPath, '', 'utf8');

        const { evidence, adapter } = makeRuntimeActivityTracker();
        const firstPromptSeen = createDeferred<void>();
        const secondFetchStarted = createDeferred<void>();
        const releaseSecondFetch = createDeferred<{ message: string; mode: ReturnType<typeof makeMode>; userMessageLocalIds: readonly string[] }>();
        const releaseFirstResult = createDeferred<void>();
        const finishAll = createDeferred<void>();
        const pushedUserPrompts: string[] = [];

        const readText = (msg: any): string => {
            const content = msg?.message?.content;
            if (typeof content === 'string') return content;
            if (Array.isArray(content)) {
                return content.map((part: any) => (typeof part?.text === 'string' ? part.text : '')).join('');
            }
            return '';
        };

        const interrupt = vi.fn(async () => {
            releaseFirstResult.resolve(undefined);
        });

        const createQuery = vi.fn((params: any) => ({
            async *[Symbol.asyncIterator]() {
                const input = params.prompt[Symbol.asyncIterator]();
                const first = await input.next();
                if (!first.done) pushedUserPrompts.push(readText(first.value));
                yield { type: 'system', subtype: 'init', session_id: 'sess_fix_h' } as any;
                firstPromptSeen.resolve(undefined);

                await releaseFirstResult.promise;

                const second = await input.next();
                if (!second.done) pushedUserPrompts.push(readText(second.value));
                yield {
                    type: 'result',
                    subtype: 'error_during_execution',
                    session_id: 'sess_fix_h',
                    errors: ['Interrupted by user'],
                    user_message_uuid: first.value?.uuid,
                } as any;
                yield {
                    type: 'result',
                    subtype: 'success',
                    session_id: 'sess_fix_h',
                    result: 'Preempt handled',
                    user_message_uuid: second.value?.uuid,
                    is_error: false,
                } as any;

                const third = await input.next();
                if (!third.done) pushedUserPrompts.push(readText(third.value));
                yield {
                    type: 'result',
                    subtype: 'success',
                    session_id: 'sess_fix_h',
                    result: 'Deferred handled',
                    user_message_uuid: third.value?.uuid,
                    is_error: false,
                } as any;

                await finishAll.promise;
            },
            stopTask: vi.fn(async () => {}),
            interrupt,
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
        }));

        const wakeState: { resolver: ((value: boolean) => void) | null } = { resolver: null };
        let wakeSignaledBeforeArmed = false;
        let nextCall = 0;

        const runPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath,
            path: dir,
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            waitForDeferredPreemptionWake: (signal: AbortSignal) => new Promise<boolean>((resolve) => {
                if (wakeSignaledBeforeArmed) {
                    wakeSignaledBeforeArmed = false;
                    resolve(true);
                    return;
                }
                if (signal.aborted) {
                    resolve(false);
                    return;
                }
                const onAbort = () => {
                    if (wakeState.resolver === finish) wakeState.resolver = null;
                    resolve(false);
                };
                const finish = (value: boolean) => {
                    signal.removeEventListener('abort', onAbort);
                    resolve(value);
                };
                signal.addEventListener('abort', onAbort, { once: true });
                wakeState.resolver = finish;
            }),
            nextMessage: async () => {
                nextCall += 1;
                if (nextCall === 1) {
                    return { message: 'initial', mode: makeMode(), userMessageLocalIds: ['u-1'] };
                }
                if (nextCall === 2) {
                    await firstPromptSeen.promise;
                    secondFetchStarted.resolve(undefined);
                    return releaseSecondFetch.promise;
                }
                if (nextCall === 3) {
                    return {
                        message: 'send-to-agent-now',
                        mode: makeMode(),
                        userMessageLocalIds: ['u-3'],
                        pendingProviderAction: 'interrupt_and_send',
                    };
                }
                return null;
            },
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            onThinkingChange: () => {},
            providerRuntimeActivityEvidence: evidence,
            runtimeActivityAdapter: adapter,
            createQuery,
        } as any);

        await secondFetchStarted.promise;

        // Fire the preemption wake BEFORE opts.nextMessage() resolves with the ordinary prompt.
        if (wakeState.resolver) {
            const wake = wakeState.resolver;
            wakeState.resolver = null;
            wake(true);
        } else {
            wakeSignaledBeforeArmed = true;
        }

        releaseSecondFetch.resolve({
            message: 'send-as-new',
            mode: makeMode(),
            userMessageLocalIds: ['u-2'],
        });

        await vi.waitFor(() => {
            expect(interrupt).toHaveBeenCalledTimes(1);
            expect(pushedUserPrompts).toEqual(['initial', 'send-to-agent-now', 'send-as-new']);
        });

        finishAll.resolve(undefined);
        await runPromise;
    });

    it('settles deferred ordinary prompt as rejected_before_effect on teardown instead of submitting during finally', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-bg-fix-i-'));
        const transcriptPath = join(dir, 'sess_fix_i.jsonl');
        await writeFile(transcriptPath, '', 'utf8');

        const { evidence, adapter } = makeRuntimeActivityTracker();
        const firstPromptSeen = createDeferred<void>();
        const deferredBuffered = createDeferred<void>();
        const pushedUserPrompts: string[] = [];
        const acceptedUserMessageIds: string[] = [];
        const transportFailures: Array<{ kind: string; userMessageLocalIds: readonly string[] }> = [];

        const readText = (msg: any): string => {
            const content = msg?.message?.content;
            if (typeof content === 'string') return content;
            if (Array.isArray(content)) {
                return content.map((part: any) => (typeof part?.text === 'string' ? part.text : '')).join('');
            }
            return '';
        };

        const createQuery = vi.fn((params: any) => ({
            async *[Symbol.asyncIterator]() {
                const input = params.prompt[Symbol.asyncIterator]();
                const first = await input.next();
                if (!first.done) pushedUserPrompts.push(readText(first.value));
                yield { type: 'system', subtype: 'init', session_id: 'sess_fix_i' } as any;
                yield {
                    type: 'user',
                    uuid: first.value?.uuid,
                    session_id: 'sess_fix_i',
                    parent_tool_use_id: null,
                    message: { role: 'user', content: 'initial' },
                } as any;
                firstPromptSeen.resolve(undefined);

                // Wait until the deferred ordinary prompt is buffered, then exit stream without result.
                await deferredBuffered.promise;
            },
            stopTask: vi.fn(async () => {}),
            interrupt: vi.fn(async () => {}),
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
        }));

        let nextCall = 0;
        const runPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath,
            path: dir,
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            waitForDeferredPreemptionWake: (signal: AbortSignal) => new Promise<boolean>((resolve) => {
                deferredBuffered.resolve(undefined);
                if (signal.aborted) {
                    resolve(false);
                    return;
                }
                signal.addEventListener('abort', () => resolve(false), { once: true });
            }),
            nextMessage: async () => {
                nextCall += 1;
                if (nextCall === 1) {
                    return { message: 'initial', mode: makeMode(), userMessageLocalIds: ['u-initial'] };
                }
                if (nextCall === 2) {
                    await firstPromptSeen.promise;
                    return { message: 'deferred-on-teardown', mode: makeMode(), userMessageLocalIds: ['u-teardown'] };
                }
                return null;
            },
            onPromptAcceptedByProvider: (payload: { userMessageLocalIds: readonly string[] }) => {
                acceptedUserMessageIds.push(...payload.userMessageLocalIds);
            },
            onPromptTransportFailure: (payload: { kind: string; userMessageLocalIds: readonly string[] }) => {
                transportFailures.push(payload);
            },
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            onThinkingChange: () => {},
            providerRuntimeActivityEvidence: evidence,
            runtimeActivityAdapter: adapter,
            createQuery,
        } as any);

        await runPromise;

        expect(pushedUserPrompts).toEqual(['initial']);
        expect(acceptedUserMessageIds).toEqual(['u-initial']);
        expect(transportFailures).toEqual([
            {
                kind: 'rejected_before_effect',
                maxUserMessageSeq: null,
                userMessageLocalIds: ['u-teardown'],
            },
        ]);
    });

    it('falls back to waiting for foreground turn completion without spinning when waitForDeferredPreemptionWake rejects', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-bg-fix-j-'));
        const transcriptPath = join(dir, 'sess_fix_j.jsonl');
        await writeFile(transcriptPath, '', 'utf8');

        const { evidence, adapter } = makeRuntimeActivityTracker();
        const firstPromptSeen = createDeferred<void>();
        const wakeRejected = createDeferred<void>();
        const releaseFirstResult = createDeferred<void>();
        const pushedUserPrompts: string[] = [];

        const readText = (msg: any): string => {
            const content = msg?.message?.content;
            if (typeof content === 'string') return content;
            if (Array.isArray(content)) {
                return content.map((part: any) => (typeof part?.text === 'string' ? part.text : '')).join('');
            }
            return '';
        };

        const createQuery = vi.fn((params: any) => ({
            async *[Symbol.asyncIterator]() {
                const input = params.prompt[Symbol.asyncIterator]();
                const first = await input.next();
                if (!first.done) pushedUserPrompts.push(readText(first.value));
                yield { type: 'system', subtype: 'init', session_id: 'sess_fix_j' } as any;
                firstPromptSeen.resolve(undefined);

                await releaseFirstResult.promise;
                yield {
                    type: 'result',
                    subtype: 'success',
                    session_id: 'sess_fix_j',
                    result: 'First done',
                    user_message_uuid: first.value?.uuid,
                    is_error: false,
                } as any;

                const second = await input.next();
                if (!second.done) pushedUserPrompts.push(readText(second.value));
                yield {
                    type: 'result',
                    subtype: 'success',
                    session_id: 'sess_fix_j',
                    result: 'Second done',
                    user_message_uuid: second.value?.uuid,
                    is_error: false,
                } as any;
            },
            stopTask: vi.fn(async () => {}),
            interrupt: vi.fn(async () => {}),
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
        }));

        const waitForDeferredPreemptionWake = vi.fn(async (_signal: AbortSignal) => {
            wakeRejected.resolve(undefined);
            throw new Error('wake transport failure');
        });

        let nextCall = 0;
        const runPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath,
            path: dir,
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            waitForDeferredPreemptionWake,
            nextMessage: async () => {
                nextCall += 1;
                if (nextCall === 1) {
                    return { message: 'initial', mode: makeMode(), userMessageLocalIds: ['u-1'] };
                }
                if (nextCall === 2) {
                    await firstPromptSeen.promise;
                    return { message: 'after-wake-error', mode: makeMode(), userMessageLocalIds: ['u-2'] };
                }
                await releaseFirstResult.promise;
                return null;
            },
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            onThinkingChange: () => {},
            providerRuntimeActivityEvidence: evidence,
            runtimeActivityAdapter: adapter,
            createQuery,
        } as any);

        await wakeRejected.promise;
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(waitForDeferredPreemptionWake).toHaveBeenCalledTimes(1);
        expect(pushedUserPrompts).toEqual(['initial']);

        releaseFirstResult.resolve(undefined);
        await runPromise;

        // Turn 1's rejection did not spin (remained 1 call until Turn 2 began and armed its own watcher).
        expect(waitForDeferredPreemptionWake).toHaveBeenCalledTimes(2);
        expect(pushedUserPrompts).toEqual(['initial', 'after-wake-error']);
    });
});
