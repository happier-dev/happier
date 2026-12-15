import { describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Query } from '@anthropic-ai/claude-agent-sdk';
import type { SessionRuntimeActivitySnapshot } from '@happier-dev/protocol';
import { claudeRemoteAgentSdk } from './claudeRemoteAgentSdk';
import { makeMode } from './claudeRemoteAgentSdk.testkit';
import { createClaudeRuntimeActivityEvidence } from './runtimeActivityEvidence';
import { createStreamedTranscriptWriter } from '@/api/session/streamedTranscriptWriter';
import { createClaudeProviderRuntimeActivityAdapter } from '@/backends/claude/providerActivity/createClaudeProviderRuntimeActivityAdapter';

type RunnerOptions = Parameters<typeof claudeRemoteAgentSdk>[0];
type QueryFactory = NonNullable<RunnerOptions['createQuery']>;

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

describe('claudeRemoteAgentSdk abort during Claude background tasks (#1211)', () => {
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

        // Fake SDK query boundary: implements only the members this runner calls.
        const createQuery = vi.fn<QueryFactory>((params) => ({
            async *[Symbol.asyncIterator]() {
                const input = (params.prompt as AsyncIterable<any>)[Symbol.asyncIterator]();
                const first = await input.next();
                yield { type: 'system', subtype: 'init', session_id: 'sess_fix_b' } as any;
                yield { type: 'system', subtype: 'task_started', task_id: 'task_1', task_type: 'local_bash', session_id: 'sess_fix_b' } as any;
                yield { type: 'system', subtype: 'task_started', task_id: 'task_2', task_type: 'local_bash', session_id: 'sess_fix_b' } as any;
                // Progress from an earlier headless task must not claim the foreground interrupt either.
                yield { type: 'system', subtype: 'task_progress', task_id: 'task_1', session_id: 'sess_fix_b' } as any;
                taskStarted.resolve(undefined);

                await releaseForegroundTurnResult.promise;
                // Output already buffered before the interrupt took effect must not reopen the ending turn.
                yield {
                    type: 'stream_event',
                    session_id: 'sess_fix_b',
                    parent_tool_use_id: null,
                    event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
                } as any;
                yield { type: 'user', session_id: 'sess_fix_b', parent_tool_use_id: null,
                    message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } } as any;
                yield {
                    type: 'result',
                    subtype: 'error_during_execution',
                    session_id: 'sess_fix_b',
                    errors: ['[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null'],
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
        }) as unknown as Query);

        let sentInitial = false;
        const onReady = vi.fn();
        const thinkingEvents: boolean[] = [];
        const runPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath,
            path: dir,
            onThinkingChange: (thinking: boolean) => {
                thinkingEvents.push(thinking);
            },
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
        });

        await taskStarted.promise;
        await new Promise((resolve) => setTimeout(resolve, 0));

        const handler = await waitForInterruptHandler(() => interruptHandler);
        await handler();

        // Abort interrupts the foreground model turn; the user's headless shell keeps running.
        expect(interrupt).toHaveBeenCalledTimes(1);
        expect(stopTask).not.toHaveBeenCalled();
        await vi.waitFor(() => {
            expect(onReady).toHaveBeenCalledExactlyOnceWith('interrupted');
        });
        expect(thinkingEvents).toEqual([true, false]);

        finishAll.resolve(undefined);
        await runPromise;
    });

    it('opens a new turn when Claude reacts to a background result with root tool use', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-bg-fix-d-'));
        const transcriptPath = join(dir, 'sess_fix_d.jsonl');
        await writeFile(transcriptPath, '', 'utf8');

        const { evidence, adapter } = makeRuntimeActivityTracker();
        const thinkingEvents: boolean[] = [];
        const promptStarted = vi.fn();
        const firstTaskStarted = createDeferred<void>();
        const completeForegroundTurn = createDeferred<void>();
        const emitPostResultToolReaction = createDeferred<void>();
        const finishAll = createDeferred<void>();

        const stopTask = vi.fn(async (_taskId: string) => {});

        // Fake SDK query boundary: implements only the members this runner calls.
        const createQuery = vi.fn<QueryFactory>(() => ({
            async *[Symbol.asyncIterator]() {
                yield { type: 'system', subtype: 'init', session_id: 'sess_fix_d' } as any;
                yield { type: 'system', subtype: 'task_started', task_id: 'task_sub_1', session_id: 'sess_fix_d' } as any;
                firstTaskStarted.resolve(undefined);

                await completeForegroundTurn.promise;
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
                        content: [
                            { type: 'text', text: 'Reaction done' },
                            { type: 'tool_use', id: 'toolu_reaction', name: 'Bash', input: { command: 'echo ok' } },
                        ],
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
        }) as unknown as Query);

        let sentInitial = false;
        const emittedMessages: any[] = [];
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
            onMessage: (msg: any) => {
                emittedMessages.push(msg);
            },
            onProviderPromptStarted: () => {
                promptStarted();
            },
            onThinkingChange: (thinking: boolean) => {
                thinkingEvents.push(thinking);
            },
            providerRuntimeActivityEvidence: evidence,
            runtimeActivityAdapter: adapter,
            createQuery,
        });

        await firstTaskStarted.promise;
        await new Promise((resolve) => setTimeout(resolve, 0));

        completeForegroundTurn.resolve(undefined);
        await vi.waitFor(() => {
            expect(thinkingEvents).toEqual([true, false]);
        });
        expect(promptStarted).not.toHaveBeenCalled();

        // Post-result task_notification reaction invokes tool_use -> thinking reopens to true!
        const eventsBeforeReaction = thinkingEvents.length;
        emitPostResultToolReaction.resolve(undefined);
        await vi.waitFor(() => {
            expect(thinkingEvents.length).toBeGreaterThan(eventsBeforeReaction);
            expect(thinkingEvents.at(-1)).toBe(true);
        });

        finishAll.resolve(undefined);
        await runPromise;
        // The reopening message's own text counts as published, so the result fallback must not repeat it.
        const reactionTextEmissions = emittedMessages.filter((msg) =>
            msg?.type === 'assistant'
            && Array.isArray(msg.message?.content)
            && msg.message.content.some((block: any) => block?.type === 'text' && block.text === 'Reaction done'),
        );
        expect(reactionTextEmissions).toHaveLength(1);
    });

    it('keeps a prepared ordinary batch behind a reopened foreground turn', async () => {
        const preparationEntered = createDeferred<void>();
        const finishPreparation = createDeferred<void>();
        const emitReaction = createDeferred<void>();
        const reactionOpened = createDeferred<void>();
        const finishReaction = createDeferred<void>();
        const finishQuery = createDeferred<void>();
        const termination = new AbortController();
        const mode = makeMode();
        let dispatched = false;
        let sentInitial = false;
        let sentOrdinary = false;
        const onReady = vi.fn();
        const createQuery: QueryFactory = ({ prompt }) => ({
            async *[Symbol.asyncIterator]() {
                if (typeof prompt === 'string') throw new Error('Expected prompt stream');
                const input = prompt[Symbol.asyncIterator]();
                const first = await input.next();
                yield { type: 'system', subtype: 'init', session_id: 'sess_review_race' };
                yield { type: 'system', subtype: 'task_started', task_id: 'task_review', session_id: 'sess_review_race' };
                yield { type: 'result', subtype: 'success', session_id: 'sess_review_race', user_message_uuid: first.value?.uuid, result: 'first finished', is_error: false };
                await emitReaction.promise;
                yield { type: 'system', subtype: 'task_notification', status: 'completed', task_id: 'task_review', session_id: 'sess_review_race' };
                yield { type: 'assistant', session_id: 'sess_review_race', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_review', name: 'Bash', input: { command: 'echo review' } }] } };
                const next = input.next().then((step) => { if (!step.done) dispatched = true; return step; });
                await finishReaction.promise;
                yield { type: 'result', subtype: 'success', session_id: 'sess_review_race', result: 'reaction finished', is_error: false };
                const followup = await next;
                yield { type: 'result', subtype: 'success', session_id: 'sess_review_race', user_message_uuid: followup.value?.uuid, result: 'ordinary finished', is_error: false };
                await finishQuery.promise;
            },
            interrupt: vi.fn(),
            stopTask: vi.fn(),
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
        }) as unknown as Query;
        const runner = claudeRemoteAgentSdk({
            sessionId: null, transcriptPath: null, path: process.cwd(), claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            signal: termination.signal,
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async (selection) => {
                if (!sentInitial) {
                    sentInitial = true;
                    return { message: 'initial', mode };
                }
                if (!sentOrdinary && selection?.accepts('send')) {
                    sentOrdinary = true;
                    return { message: 'ordinary', mode, pendingProviderAction: 'send', prepareForProvider: async () => {
                        preparationEntered.resolve();
                        await finishPreparation.promise;
                        return async () => ({ message: 'ordinary', mode, pendingProviderAction: 'send' });
                    } };
                }
                if (selection?.signal && !selection.signal.aborted) {
                    await new Promise<void>(resolve => selection.signal.addEventListener('abort', () => resolve(), { once: true }));
                }
                return null;
            },
            onReady,
            onSessionFound: () => {},
            onMessage: () => {},
            onProviderPromptStarted: () => { reactionOpened.resolve(); },
            createQuery,
        });
        try {
            await Promise.race([preparationEntered.promise, runner]);
            emitReaction.resolve();
            await Promise.race([reactionOpened.promise, runner]);
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(onReady).toHaveBeenCalledTimes(1);
            finishPreparation.resolve();
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(dispatched).toBe(false);
            finishReaction.resolve();
            await vi.waitFor(() => expect(dispatched).toBe(true));
        } finally {
            finishPreparation.resolve();
            emitReaction.resolve();
            finishReaction.resolve();
            finishQuery.resolve();
            termination.abort();
            await runner;
        }
    }, 7000);

    it('interrupts the foreground on the first Abort when a local agent is running', async () => {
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

        // Fake SDK query boundary: implements only the members this runner calls.
        const createQuery = vi.fn<QueryFactory>(() => ({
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
        }) as unknown as Query);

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
        });

        await firstTaskStarted.promise;
        await new Promise((resolve) => setTimeout(resolve, 0));

        const handler = await waitForInterruptHandler(() => interruptHandler);
        await handler();
        const initialCalls = interrupt.mock.calls.length;
        releaseSecondStreamEvent.resolve(undefined);
        releaseResult.resolve(undefined);
        await runPromise;
        expect(initialCalls).toBe(1);
        expect(stopTask).not.toHaveBeenCalled();
    });

    it('keeps Abort active when the interrupt rejects and Claude sends no more output', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-bg-fix-e-'));
        const transcriptPath = join(dir, 'sess_fix_e.jsonl');
        await mkdir(dir, { recursive: true });
        await writeFile(transcriptPath, '', 'utf8');

        const { evidence, adapter } = makeRuntimeActivityTracker();
        let interruptHandler: (() => Promise<void>) | null = null;
        const taskStarted = createDeferred<void>();
        const continueAfterFailedInterrupt = createDeferred<void>();
        const finishAll = createDeferred<void>();

        const interrupt = vi.fn(async () => {
            throw new Error('interrupt transport failed');
        });

        // Fake SDK query boundary: implements only the members this runner calls.
        const createQuery = vi.fn<QueryFactory>((params) => ({
            async *[Symbol.asyncIterator]() {
                const input = (params.prompt as AsyncIterable<any>)[Symbol.asyncIterator]();
                const first = await input.next();
                yield { type: 'system', subtype: 'init', session_id: 'sess_fix_e' } as any;
                yield { type: 'system', subtype: 'task_started', task_id: 'task_1', task_type: 'local_bash', session_id: 'sess_fix_e' } as any;
                taskStarted.resolve(undefined);

                await continueAfterFailedInterrupt.promise;
                // The interrupt failed, so Claude is still working on the same turn.
                yield {
                    type: 'stream_event',
                    session_id: 'sess_fix_e',
                    parent_tool_use_id: null,
                    event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
                } as any;
                await finishAll.promise;
                yield {
                    type: 'result',
                    subtype: 'success',
                    session_id: 'sess_fix_e',
                    result: 'done',
                    is_error: false,
                    user_message_uuid: first.value?.uuid,
                } as any;
            },
            stopTask: vi.fn(async () => {}),
            interrupt,
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
        }) as unknown as Query);

        let sentInitial = false;
        const thinkingEvents: boolean[] = [];
        const runPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath,
            path: dir,
            onThinkingChange: (thinking: boolean) => {
                thinkingEvents.push(thinking);
            },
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
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            setTurnInterrupt: (handler: (() => Promise<void>) | null) => {
                interruptHandler = handler;
            },
            providerRuntimeActivityEvidence: evidence,
            runtimeActivityAdapter: adapter,
            createQuery,
        });

        await taskStarted.promise;
        await new Promise((resolve) => setTimeout(resolve, 0));

        const handler = await waitForInterruptHandler(() => interruptHandler);
        await handler();
        expect(interrupt).toHaveBeenCalledTimes(1);
        const thinkingBeforeMoreOutput = [...thinkingEvents];
        continueAfterFailedInterrupt.resolve(undefined);
        finishAll.resolve(undefined);
        await runPromise;
        expect(thinkingBeforeMoreOutput).toEqual([true]);
    });

    it('does not mark a successor transcript as interrupted when an older interrupt resolves', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-bg-fix-f-'));
        const transcriptPath = join(dir, 'sess_fix_f.jsonl');
        await mkdir(dir, { recursive: true });
        await writeFile(transcriptPath, '', 'utf8');

        const { evidence, adapter } = makeRuntimeActivityTracker();
        let interruptHandler: (() => Promise<void>) | null = null;
        const firstTurnStarted = createDeferred<void>();
        const interruptRequested = createDeferred<void>();
        const interruptAccepted = createDeferred<void>();
        const secondTurnStarted = createDeferred<void>();
        const successorTextProcessed = createDeferred<void>();
        const finishAll = createDeferred<void>();

        const interrupt = vi.fn(async () => {
            interruptRequested.resolve(undefined);
            await interruptAccepted.promise;
        });

        // Fake SDK query boundary: implements only the members this runner calls.
        const createQuery = vi.fn<QueryFactory>((params) => ({
            async *[Symbol.asyncIterator]() {
                const input = (params.prompt as AsyncIterable<any>)[Symbol.asyncIterator]();
                const first = await input.next();
                yield { type: 'system', subtype: 'init', session_id: 'sess_fix_f' } as any;
                firstTurnStarted.resolve(undefined);
                await interruptRequested.promise;
                // The first turn ends before the provider acknowledges the interrupt.
                yield {
                    type: 'result',
                    subtype: 'error_during_execution',
                    session_id: 'sess_fix_f',
                    errors: ['Interrupted by user'],
                    user_message_uuid: first.value?.uuid,
                } as any;
                const second = await input.next();
                secondTurnStarted.resolve(undefined);
                yield {
                    type: 'stream_event',
                    session_id: 'sess_fix_f',
                    parent_tool_use_id: null,
                    event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'Successor is still working' } },
                } as any;
                successorTextProcessed.resolve(undefined);
                await finishAll.promise;
                yield {
                    type: 'result',
                    subtype: 'success',
                    session_id: 'sess_fix_f',
                    result: 'done',
                    is_error: false,
                    user_message_uuid: second.value?.uuid,
                } as any;
            },
            stopTask: vi.fn(async () => {}),
            interrupt,
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
        }) as unknown as Query);

        let sentMessages = 0;
        const thinkingEvents: boolean[] = [];
        type Commit = NonNullable<Parameters<typeof createStreamedTranscriptWriter>[0]['session']['sendAgentMessageCommitted']>;
        const sendAgentMessageCommitted = vi.fn<Commit>(async () => {});
        const writer = createStreamedTranscriptWriter({ provider: 'claude', session: { sendAgentMessageCommitted } });
        const runPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath,
            path: dir,
            onThinkingChange: (thinking: boolean) => {
                thinkingEvents.push(thinking);
            },
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => {
                sentMessages += 1;
                if (sentMessages === 1) return { message: 'initial', mode: makeMode() };
                if (sentMessages === 2) return { message: 'follow-up', mode: makeMode() };
                await finishAll.promise;
                return null;
            },
            streamedTranscriptWriter: writer,
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            setTurnInterrupt: (handler: (() => Promise<void>) | null) => {
                interruptHandler = handler;
            },
            providerRuntimeActivityEvidence: evidence,
            runtimeActivityAdapter: adapter,
            createQuery,
        });

        await firstTurnStarted.promise;
        const handler = await waitForInterruptHandler(() => interruptHandler);
        const pendingInterrupt = handler();
        await secondTurnStarted.promise;
        await vi.waitFor(() => {
            expect(thinkingEvents.at(-1)).toBe(true);
        });
        const secondTurnThinkingEvents = thinkingEvents.length;

        await successorTextProcessed.promise;
        interruptAccepted.resolve(undefined);
        await pendingInterrupt;
        // The late acknowledgement belongs to the first turn and must not release the second.
        expect(thinkingEvents.slice(secondTurnThinkingEvents)).toEqual([]);

        expect(sendAgentMessageCommitted).not.toHaveBeenCalledWith(
            'claude',
            expect.objectContaining({ type: 'message', message: 'Successor is still working' }),
            expect.objectContaining({ meta: expect.objectContaining({
                happierStreamSegmentV1: expect.objectContaining({ segmentState: 'interrupted' }),
            }) }),
        );
        finishAll.resolve(undefined);
        await runPromise;
        expect(sendAgentMessageCommitted).toHaveBeenCalledWith(
            'claude',
            expect.objectContaining({ type: 'message', message: 'Successor is still working' }),
            expect.objectContaining({ meta: expect.objectContaining({
                happierStreamSegmentV1: expect.objectContaining({ segmentState: 'complete' }),
            }) }),
        );
    });

    it('shares one provider interrupt across overlapping Aborts', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-bg-fix-e-'));
        const transcriptPath = join(dir, 'sess_fix_e.jsonl');
        await mkdir(dir, { recursive: true });
        await writeFile(transcriptPath, '', 'utf8');

        const { evidence, adapter } = makeRuntimeActivityTracker();
        let interruptHandler: (() => Promise<void>) | null = null;
        const taskStarted = createDeferred<void>();
        const continueAfterFailedInterrupt = createDeferred<void>();
        const finishAll = createDeferred<void>();

        const requestedInterrupt = createDeferred<void>();
        const interrupt = vi.fn(() => requestedInterrupt.promise);

        // Fake SDK query boundary: implements only the members this runner calls.
        const createQuery = vi.fn<QueryFactory>((params) => ({
            async *[Symbol.asyncIterator]() {
                const input = (params.prompt as AsyncIterable<any>)[Symbol.asyncIterator]();
                const first = await input.next();
                yield { type: 'system', subtype: 'init', session_id: 'sess_fix_e' } as any;
                yield { type: 'system', subtype: 'task_started', task_id: 'task_1', task_type: 'local_bash', session_id: 'sess_fix_e' } as any;
                taskStarted.resolve(undefined);

                await continueAfterFailedInterrupt.promise;
                yield {
                    type: 'result',
                    subtype: 'error_during_execution',
                    session_id: 'sess_fix_e',
                    errors: ['Interrupted by user'],
                    is_error: true,
                    user_message_uuid: first.value?.uuid,
                } as any;
            },
            stopTask: vi.fn(async () => {}),
            interrupt,
            close: vi.fn(),
            setPermissionMode: vi.fn(),
            setModel: vi.fn(),
            setMaxThinkingTokens: vi.fn(),
        }) as unknown as Query);

        let sentInitial = false;
        const thinkingEvents: boolean[] = [];
        const runPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath,
            path: dir,
            onThinkingChange: (thinking: boolean) => {
                thinkingEvents.push(thinking);
            },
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
            onReady: () => {},
            onSessionFound: () => {},
            onMessage: () => {},
            setTurnInterrupt: (handler: (() => Promise<void>) | null) => {
                interruptHandler = handler;
            },
            providerRuntimeActivityEvidence: evidence,
            runtimeActivityAdapter: adapter,
            createQuery,
        });

        await taskStarted.promise;
        await new Promise((resolve) => setTimeout(resolve, 0));

        const handler = await waitForInterruptHandler(() => interruptHandler);
        const firstAbort = handler();
        const secondAbort = handler();
        requestedInterrupt.resolve(undefined);
        await Promise.all([firstAbort, secondAbort]);
        continueAfterFailedInterrupt.resolve(undefined);
        finishAll.resolve(undefined);
        await expect(runPromise).resolves.toBeUndefined();
        expect(interrupt).toHaveBeenCalledOnce();
    });

});
