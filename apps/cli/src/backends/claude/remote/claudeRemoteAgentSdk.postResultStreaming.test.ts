import { describe, expect, it, vi } from 'vitest';

import { ResolvedMentionContextTooLargeError } from '@/agent/runtime/prompt/resolveProviderPromptForDispatch';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import type { SessionTurnMutationV1 } from '@/api/session/mutations/sessionMutationTypes';
import { createStreamedTranscriptWriter } from '@/api/session/streamedTranscriptWriter';
import { createDeferred } from '@/testkit/async/deferred';

import { claudeRemoteAgentSdk } from './claudeRemoteAgentSdk';
import { makeMode } from './claudeRemoteAgentSdk.testkit';

type CreateQuery = NonNullable<Parameters<typeof claudeRemoteAgentSdk>[0]['createQuery']>;

describe('claudeRemoteAgentSdk post-result streaming', () => {
    it('rejects invalid Send Now content without interrupting or stopping the input pump', async () => {
        const finishForeground = createDeferred<void>();
        const validPromptReceived = vi.fn();
        const closed = createDeferred<void>();
        const controller = new AbortController();
        // Let the old ordering advance far enough to reproduce the loss of the active turn.
        const interrupt = vi.fn(async () => { finishForeground.resolve(); });
        const transportFailure = vi.fn(() => { finishForeground.resolve(); });
        const onReady = vi.fn();
        const createQuery = (({ prompt }: Parameters<CreateQuery>[0]) => ({
            async *[Symbol.asyncIterator]() {
                const input = (prompt as AsyncIterable<import('@anthropic-ai/claude-agent-sdk').SDKUserMessage>)[Symbol.asyncIterator]();
                const first = await input.next();
                if (first.done) throw new Error('Expected initial prompt');
                await finishForeground.promise;
                yield { type: 'result', subtype: 'success', user_message_uuid: first.value.uuid };
                const next = await Promise.race([input.next(), closed.promise]);
                if (next && !next.done) validPromptReceived(next.value.message.content);
                await closed.promise;
            },
            interrupt,
            close() { closed.resolve(); },
        })) as unknown as CreateQuery;
        let reads = 0;
        const runner = claudeRemoteAgentSdk({
            sessionId: null, transcriptPath: null, path: '/tmp', claudeExecutablePath: '/tmp/claude',
            signal: controller.signal,
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }), isAborted: () => false,
            nextMessage: async (selection) => {
                if (reads++ === 0) return { message: 'initial', mode: makeMode() };
                if (reads === 2) return {
                    message: 'over budget', mode: makeMode(), pendingProviderAction: 'interrupt_and_send',
                    userMessageLocalIds: ['invalid'],
                    prepareForProvider: async () => { throw new ResolvedMentionContextTooLargeError(101, 100); },
                };
                if (selection?.accepts('send')) return { message: 'next valid prompt', mode: makeMode() };
                if (selection && !selection.signal.aborted) {
                    await new Promise<void>(resolve => selection.signal.addEventListener('abort', () => resolve(), { once: true }));
                }
                return null;
            },
            onReady, onSessionFound() {}, onMessage() {}, onPromptTransportFailure: transportFailure, createQuery,
        });
        try {
            await vi.waitFor(() => expect(interrupt.mock.calls.length + transportFailure.mock.calls.length).toBeGreaterThan(0));
            expect(interrupt).not.toHaveBeenCalled();
            expect(transportFailure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                kind: 'rejected_before_effect', reason: 'payload_too_large', userMessageLocalIds: ['invalid'],
            }));
            await vi.waitFor(() => expect(validPromptReceived).toHaveBeenCalledExactlyOnceWith([
                { type: 'text', text: 'next valid prompt' },
            ]));
            expect(onReady).toHaveBeenCalledExactlyOnceWith();
        } finally {
            finishForeground.resolve();
            controller.abort();
            closed.resolve();
            await runner;
        }
    });

    it('does not classify a successful steer as interrupted by the preceding prompt result', async () => {
        const closed = createDeferred<void>();
        const onReady = vi.fn();
        let interrupt: (() => Promise<void>) | null = null;
        const createQuery = (({ prompt }: Parameters<CreateQuery>[0]) => ({
            async *[Symbol.asyncIterator]() {
                const input = (prompt as AsyncIterable<import('@anthropic-ai/claude-agent-sdk').SDKUserMessage>)[Symbol.asyncIterator]();
                const first = await input.next();
                yield { type: 'system', subtype: 'init', session_id: 'native-steer-result' };
                const steer = await input.next();
                if (first.done || steer.done || !interrupt) throw new Error('Expected initial and steering prompts and an interrupt');
                await interrupt();
                yield {
                    type: 'user', session_id: 'native-steer-result', parent_tool_use_id: null,
                    message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] },
                };
                yield {
                    type: 'result', subtype: 'error_during_execution', session_id: 'native-steer-result',
                    user_message_uuid: first.value.uuid, queued_turn_count: 0, errors: ['Claude execution interrupted'],
                };
                yield {
                    type: 'result', subtype: 'success', session_id: 'native-steer-result',
                    user_message_uuid: steer.value.uuid, queued_turn_count: 0, result: 'steer succeeded',
                };
                await closed.promise;
            },
            async interrupt() {},
            close() { closed.resolve(); },
        })) as unknown as CreateQuery;
        let reads = 0;
        await claudeRemoteAgentSdk({
            sessionId: null, transcriptPath: null, path: '/tmp', claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }), isAborted: () => false,
            nextMessage: async (selection) => {
                if (reads++ === 0) return { message: 'initial', mode: makeMode() };
                if (reads === 2) return { message: 'steer', mode: makeMode(), pendingProviderAction: 'steer' };
                if (selection && !selection.accepts('send') && !selection.signal.aborted) {
                    await new Promise<void>((resolve) => selection.signal.addEventListener('abort', () => resolve(), { once: true }));
                }
                return null;
            },
            onReady, onSessionFound() {}, onMessage() {}, createQuery,
            setTurnInterrupt: (handler) => { interrupt = handler; },
        });
        expect(onReady).toHaveBeenCalledExactlyOnceWith();
    });

    it('reports an unavailable steer if the selected foreground ends during preparation', async () => {
        type RunnerOptions = Parameters<typeof claudeRemoteAgentSdk>[0];
        const preparing = createDeferred<void>();
        const finishPreparation = createDeferred<void>();
        const closed = createDeferred<void>();
        const transportFailure = vi.fn<NonNullable<RunnerOptions['onPromptTransportFailure']>>();
        const createQuery = (({ prompt }: Parameters<CreateQuery>[0]) => ({
            async *[Symbol.asyncIterator]() {
                const input = (prompt as AsyncIterable<import('@anthropic-ai/claude-agent-sdk').SDKUserMessage>)[Symbol.asyncIterator]();
                const initial = await input.next();
                if (initial.done) throw new Error('Expected initial prompt');
                await preparing.promise;
                yield { type: 'result', subtype: 'success', user_message_uuid: initial.value.uuid };
                await closed.promise;
            },
            close() { closed.resolve(); },
        })) as unknown as CreateQuery;
        let reads = 0;
        await claudeRemoteAgentSdk({
            sessionId: null, transcriptPath: null, path: '/tmp', claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }), isAborted: () => false,
            nextMessage: async () => {
                if (reads++ === 0) return { message: 'initial', mode: makeMode() };
                if (reads > 2) return null;
                const prompt = {
                    message: 'stale steer', mode: makeMode(), pendingProviderAction: 'steer' as const,
                    userMessageLocalIds: ['stale'],
                };
                return {
                    ...prompt,
                    prepareForProvider: async () => {
                        preparing.resolve();
                        await finishPreparation.promise;
                        return async () => prompt;
                    },
                };
            },
            onReady() { finishPreparation.resolve(); }, onSessionFound() {}, onMessage() {},
            onPromptTransportFailure: transportFailure, createQuery,
        });
        expect(transportFailure).toHaveBeenCalledWith(expect.objectContaining({
            kind: 'rejected_before_effect', reason: 'steering_unavailable', userMessageLocalIds: ['stale'],
        }));
    });

    it('publishes a result-only task reaction after the last foreground has already settled', async () => {
        const closed = createDeferred<void>();
        const resultPublished = vi.fn();
        const onReady = vi.fn();
        const createQuery = (({ prompt }: Parameters<CreateQuery>[0]) => ({
            async *[Symbol.asyncIterator]() {
                for await (const input of prompt as AsyncIterable<import('@anthropic-ai/claude-agent-sdk').SDKUserMessage>) {
                    yield { type: 'system', subtype: 'init', session_id: 'native-result-only' };
                    yield { type: 'result', subtype: 'success', session_id: 'native-result-only', user_message_uuid: input.uuid };
                    yield {
                        type: 'result', subtype: 'success', session_id: 'native-result-only',
                        origin: { kind: 'task-notification' }, result: 'completion report',
                    };
                    await closed.promise;
                }
            },
            close() { closed.resolve(); },
        })) as unknown as CreateQuery;
        const streamedTranscriptWriter = createStreamedTranscriptWriter({
            provider: 'claude',
            session: { sendAgentMessageCommitted: async () => {} },
        });
        let reads = 0;
        await claudeRemoteAgentSdk({
            sessionId: null, transcriptPath: null, path: '/tmp', claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }), isAborted: () => false,
            nextMessage: async () => reads++ === 0 ? { message: 'initial', mode: makeMode() } : null,
            onReady, onSessionFound() {}, onMessage: resultPublished, createQuery, streamedTranscriptWriter,
        });
        expect(resultPublished).toHaveBeenCalledWith(expect.objectContaining({
            type: 'assistant',
            message: expect.objectContaining({ content: [{ type: 'text', text: 'completion report' }] }),
        }));
        expect(onReady).toHaveBeenCalledTimes(1);
    });

    it('settles a selected Pending prompt when shutdown wins before SDK submission', async () => {
        type RunnerOptions = Parameters<typeof claudeRemoteAgentSdk>[0];
        const controller = new AbortController();
        const selected = createDeferred<Awaited<ReturnType<RunnerOptions['nextMessage']>>>();
        const reading = createDeferred<void>();
        const stopped = createDeferred<void>();
        const transportFailure = vi.fn<NonNullable<RunnerOptions['onPromptTransportFailure']>>();
        let reads = 0;
        const createQuery = (({ prompt }: Parameters<CreateQuery>[0]) => ({
            async *[Symbol.asyncIterator]() {
                const input = (prompt as AsyncIterable<import('@anthropic-ai/claude-agent-sdk').SDKUserMessage>)[Symbol.asyncIterator]();
                await input.next();
                await stopped.promise;
            },
            close() { stopped.resolve(); },
        })) as unknown as CreateQuery;
        const runner = claudeRemoteAgentSdk({
            sessionId: null, transcriptPath: null, path: '/tmp', claudeExecutablePath: '/tmp/claude',
            signal: controller.signal,
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }), isAborted: () => false,
            nextMessage: () => {
                if (reads++ === 0) return Promise.resolve({ message: 'initial', mode: makeMode() });
                reading.resolve();
                return selected.promise;
            },
            onReady() {}, onSessionFound() {}, onMessage() {}, onPromptTransportFailure: transportFailure, createQuery,
        });
        await reading.promise;
        selected.resolve({
            message: 'selected',
            mode: makeMode(),
            pendingProviderAction: 'interrupt_and_send',
            userMessageLocalIds: ['selected'],
        });
        queueMicrotask(() => controller.abort());
        stopped.resolve();
        await runner;
        expect(transportFailure.mock.calls.filter(([failure]) => failure.userMessageLocalIds.includes('selected')))
            .toEqual([[expect.objectContaining({ kind: 'rejected_before_effect' })]]);
    });

    it('closes the SDK query and settles Pending while prompt preparation is stalled', async () => {
        type RunnerOptions = Parameters<typeof claudeRemoteAgentSdk>[0];
        const controller = new AbortController();
        const preparing = createDeferred<AbortSignal>();
        const releasePreparation = createDeferred<void>();
        const nativeStreamEnded = createDeferred<void>();
        const transportFailure = vi.fn<NonNullable<RunnerOptions['onPromptTransportFailure']>>();
        const close = vi.fn();
        const createQuery = (({ prompt }: Parameters<CreateQuery>[0]) => ({
            async *[Symbol.asyncIterator]() {
                const input = (prompt as AsyncIterable<import('@anthropic-ai/claude-agent-sdk').SDKUserMessage>)[Symbol.asyncIterator]();
                await input.next();
                await nativeStreamEnded.promise;
            },
            close,
        })) as unknown as CreateQuery;
        let reads = 0;
        const runner = claudeRemoteAgentSdk({
            sessionId: null, transcriptPath: null, path: '/tmp', claudeExecutablePath: '/tmp/claude',
            signal: controller.signal,
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }), isAborted: () => false,
            nextMessage: async () => {
                if (reads++ === 0) return { message: 'initial', mode: makeMode() };
                const prompt = {
                    message: 'input with slow preparation', mode: makeMode(),
                    pendingProviderAction: 'steer' as const, userMessageLocalIds: ['preparing'],
                };
                return {
                    ...prompt,
                    prepareForProvider: async (signal: AbortSignal) => {
                        preparing.resolve(signal);
                        await releasePreparation.promise;
                        return async () => prompt;
                    },
                };
            },
            onReady() {}, onSessionFound() {}, onMessage() {}, onPromptTransportFailure: transportFailure, createQuery,
        });
        try {
            const preparationSignal = await preparing.promise;
            controller.abort();
            nativeStreamEnded.resolve();
            expect(preparationSignal.aborted).toBe(true);
            await vi.waitFor(() => expect(close).toHaveBeenCalled());
            await runner;
            expect(transportFailure.mock.calls.filter(([failure]) => failure.userMessageLocalIds.includes('preparing')))
                .toEqual([[expect.objectContaining({ kind: 'rejected_before_effect' })]]);
        } finally {
            controller.abort();
            nativeStreamEnded.resolve();
            releasePreparation.resolve();
            await runner;
        }
    });

    it.each(['/checkpoints', '/rewind'])('keeps the provider turn active while handling %s as an explicit action', async (command) => {
        const lifecycle = createSessionTurnLifecycle({ sessionId: 'active-local-command', enqueueSessionTurn: async () => {} });
        const commandHandled = createDeferred<void>();
        const ready = createDeferred<void>();
        const closed = createDeferred<void>();
        let reads = 0;
        const accepted: string[] = [];
        const createQuery = (({ prompt }: Parameters<CreateQuery>[0]) => ({
            async *[Symbol.asyncIterator]() {
                const input = await (prompt as AsyncIterable<import('@anthropic-ai/claude-agent-sdk').SDKUserMessage>)[Symbol.asyncIterator]().next();
                if (input.done) throw new Error('Expected initial prompt');
                yield { ...input.value, isReplay: true, session_id: 'native-active-command' };
                await commandHandled.promise;
                expect(lifecycle.hasActiveTurn()).toBe(true);
                yield { type: 'result', subtype: 'success', session_id: 'native-active-command', queued_turn_count: 0 };
                await closed.promise;
            },
            close() { closed.resolve(); },
        })) as unknown as CreateQuery;
        try {
            await claudeRemoteAgentSdk({
                sessionId: null, transcriptPath: null, path: '/tmp', claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }), isAborted: () => false,
                nextMessage: async () => {
                    const index = reads++;
                    if (index === 0) {
                        await lifecycle.beginTurn({ provider: 'claude' });
                        return { message: 'hello', mode: makeMode(), userMessageLocalIds: ['hello'] };
                    }
                    if (index === 1) {
                        return { message: command, mode: makeMode(), userMessageLocalIds: ['command'], pendingProviderAction: 'steer' };
                    }
                    commandHandled.resolve();
                    await ready.promise;
                    return null;
                },
                onReady: async () => {
                    await lifecycle.completeTurn({ provider: 'claude' });
                    ready.resolve();
                },
                onMessage() {}, onSessionFound() {}, createQuery,
                onPromptAcceptedByProvider: ({ userMessageLocalIds }) => { accepted.push(...userMessageLocalIds); },
            });
            expect(accepted.sort()).toEqual(['command', 'hello']);
            expect(lifecycle.hasActiveTurn()).toBe(false);
        } finally {
            ready.resolve();
            closed.resolve();
            await lifecycle.endSession();
        }
    });

    it.each([
        { command: '/clear', checkpointing: false, canRewind: true },
        { command: '/checkpoints', checkpointing: false, canRewind: true },
        { command: '/rewind', checkpointing: false, canRewind: true },
        { command: '/checkpoints', checkpointing: true, canRewind: true },
        { command: '/rewind checkpoint --confirm', checkpointing: true, canRewind: true },
        { command: '/rewind checkpoint --confirm', checkpointing: true, canRewind: false },
    ])('completes a locally handled $command turn after a provider result (checkpointing=$checkpointing, canRewind=$canRewind)', async ({ command, checkpointing, canRewind }) => {
        const lifecycle = createSessionTurnLifecycle({ sessionId: 'local-command-session', enqueueSessionTurn: async () => {} });
        const ready = createDeferred<void>();
        const closed = createDeferred<void>();
        const accepted: string[] = [];
        let reads = 0;
        let nextPromptUnblocked = false;
        let rewindCompleted = false;
        // The external SDK query is the boundary; the prompt pump and turn lifecycle remain real.
        const createQuery = (({ prompt }: Parameters<CreateQuery>[0]) => ({
            async *[Symbol.asyncIterator]() {
                const input = await (prompt as AsyncIterable<import('@anthropic-ai/claude-agent-sdk').SDKUserMessage>)[Symbol.asyncIterator]().next();
                if (input.done) throw new Error('Expected initial prompt');
                yield { ...input.value, isReplay: true, session_id: 'native-local-command' };
                yield { type: 'result', subtype: 'success', session_id: 'native-local-command', queued_turn_count: 0 };
                await closed.promise;
            },
            async rewindFiles() {
                expect(lifecycle.hasActiveTurn()).toBe(true);
                await Promise.resolve();
                rewindCompleted = true;
                return { canRewind, error: canRewind ? undefined : 'Checkpoint is unavailable' };
            },
            close() { closed.resolve(); },
        })) as unknown as CreateQuery;
        try {
            await claudeRemoteAgentSdk({
                sessionId: null, transcriptPath: null, path: '/tmp', claudeExecutablePath: '/tmp/claude',
                canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }), isAborted: () => false,
                nextMessage: async () => {
                    const index = reads++;
                    if (index === 1) await ready.promise;
                    if (index > 1) {
                        nextPromptUnblocked = !lifecycle.hasActiveTurn();
                        return null;
                    }
                    await lifecycle.beginTurn({ provider: 'claude' });
                    return { message: index === 0 ? 'hello' : command, mode: makeMode({ claudeRemoteEnableFileCheckpointing: checkpointing }), userMessageLocalIds: [index === 0 ? 'hello' : 'command'] };
                },
                onReady: async () => {
                    if (accepted.includes('command') && command.includes('--confirm')) expect(rewindCompleted).toBe(true);
                    await lifecycle.completeTurn({ provider: 'claude' });
                    ready.resolve();
                },
                onMessage() {}, onSessionFound() {}, createQuery,
                onPromptAcceptedByProvider: ({ userMessageLocalIds }) => { accepted.push(...userMessageLocalIds); },
            });
            expect(accepted).toEqual(['hello', 'command']);
            expect(lifecycle.hasActiveTurn()).toBe(false);
            if (command !== '/clear') expect(nextPromptUnblocked).toBe(true);
        } finally {
            closed.resolve();
            await lifecycle.endSession();
        }
    });

    it.each(['user_message_uuid', 'user_message_uuids'] as const)('releases an answered prompt despite session backlog using %s and ignores its late result during the next prompt', async (attributionField) => {
        let finishInput!: () => void;
        const inputFinished = new Promise<void>((resolve) => { finishInput = resolve; });
        let releaseSecondResult!: () => void;
        const secondResultReady = new Promise<void>((resolve) => { releaseSecondResult = resolve; });
        let reachedSecondPrompt = false;
        let reachedPreviousTrailers = false;
        let allowSecondPrompt!: () => void;
        const secondPromptAllowed = new Promise<void>((resolve) => { allowSecondPrompt = resolve; });
        const attribution = (uuid: string | undefined) => attributionField === 'user_message_uuids'
            ? { user_message_uuids: ['foreign-prompt', uuid] }
            : { user_message_uuid: uuid };
        const createQuery = (({ prompt }: Parameters<CreateQuery>[0]) => ({
            async *[Symbol.asyncIterator]() {
                const input = (prompt as AsyncIterable<import('@anthropic-ai/claude-agent-sdk').SDKUserMessage>)[Symbol.asyncIterator]();
                const first = await input.next();
                if (first.done) throw new Error('Expected initial prompt');
                yield { type: 'system', subtype: 'init', session_id: 'claude-resumed' };
                // Consumed during a notification turn; no replay echo was emitted.
                yield { type: 'result', subtype: 'success', session_id: 'claude-resumed', queued_turn_count: 1,
                    origin: { kind: 'task-notification' }, result: 'first answered', ...attribution(first.value.uuid) };
                yield { type: 'result', subtype: 'success', session_id: 'claude-resumed', queued_turn_count: 1,
                    result: 'late queued result', ...attribution(first.value.uuid) };
                yield { type: 'result', subtype: 'success', session_id: 'claude-resumed', queued_turn_count: 0,
                    result: 'late terminal result', ...attribution(first.value.uuid) };
                reachedPreviousTrailers = true;
                const second = await Promise.race([input.next(), inputFinished.then(() => null)]);
                if (!second || second.done) return;
                expect(second.value.message.content).toEqual([{ type: 'text', text: 'second prompt' }]);
                // A late result and idle from the previous work must not finish the new prompt.
                yield { type: 'result', subtype: 'success', session_id: 'claude-resumed', queued_turn_count: 0,
                    result: 'late first result', ...attribution(first.value.uuid) };
                yield { type: 'system', subtype: 'session_state_changed', session_id: 'claude-resumed', state: 'idle' };
                reachedSecondPrompt = true;
                await secondResultReady;
                yield { type: 'result', subtype: 'success', session_id: 'claude-resumed', queued_turn_count: 0,
                    result: 'second answered', ...attribution(second.value.uuid) };
                await inputFinished;
            },
            close() { finishInput(); },
        })) as unknown as CreateQuery;
        const onReady = vi.fn();
        const acceptedLocalIds: Array<readonly string[]> = [];
        const prompts = ['first', 'second'].map((id) => ({
            message: `${id} prompt`, mode: makeMode({ claudeRemoteAgentSdkEnabled: true }), userMessageLocalIds: [id],
        }));
        const runner = claudeRemoteAgentSdk({
            sessionId: null, transcriptPath: null, path: '/tmp', claudeArgs: [], claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }), isAborted: () => false,
            nextMessage: async () => {
                const prompt = prompts.shift();
                if (prompt) {
                    if (prompt.userMessageLocalIds[0] === 'second') await Promise.race([secondPromptAllowed, inputFinished]);
                    return prompt;
                }
                await inputFinished;
                return null;
            },
            onReady, onMessage: () => {}, onSessionFound: () => {}, createQuery,
            onPromptAcceptedByProvider: ({ userMessageLocalIds }) => { acceptedLocalIds.push(userMessageLocalIds); },
        });
        void runner.catch(() => {});
        try {
            await vi.waitFor(() => { expect(onReady).toHaveBeenCalledOnce(); });
            await vi.waitFor(() => { expect(reachedPreviousTrailers).toBe(true); });
            expect(onReady).toHaveBeenCalledOnce();
            allowSecondPrompt();
            await vi.waitFor(() => { expect(reachedSecondPrompt).toBe(true); });
            expect(onReady).toHaveBeenCalledOnce();
            expect(acceptedLocalIds).toEqual([['first']]);
            releaseSecondResult();
            await vi.waitFor(() => { expect(onReady).toHaveBeenCalledTimes(2); });
            expect(acceptedLocalIds).toEqual([['first'], ['second']]);
        } finally {
            allowSecondPrompt(); releaseSecondResult(); finishInput();
            await runner;
        }
    });

    it.each([
        { name: 'successful', subtype: 'success', isError: false, failed: false },
        { name: 'explicit error', subtype: 'error_during_execution', isError: undefined, failed: true },
        { name: 'success-subtype error', subtype: 'success', isError: true, failed: true },
    ] as const)('keeps the submitted turn active when a $name result reports queued user sends', async ({ subtype, isError, failed }) => {
        let releaseQueuedTurn!: () => void;
        const queuedTurn = new Promise<void>((resolve) => { releaseQueuedTurn = resolve; });
        let finishInput!: () => void;
        const inputFinished = new Promise<void>((resolve) => { finishInput = resolve; });
        let reachedQueuedContinuation = false;
        const createQuery = (({ prompt }: Parameters<CreateQuery>[0]) => ({
            async *[Symbol.asyncIterator]() {
                const input = await (prompt as AsyncIterable<import('@anthropic-ai/claude-agent-sdk').SDKUserMessage>)[Symbol.asyncIterator]().next();
                if (input.done) throw new Error('Expected initial prompt');
                yield { ...input.value, isReplay: true, session_id: 'claude-resumed' };
                yield { type: 'system', subtype: 'init', session_id: 'claude-resumed' };
                yield { type: 'result', subtype, is_error: isError, session_id: 'claude-resumed', queued_turn_count: 1, result: 'notification finished' };
                reachedQueuedContinuation = true;
                await queuedTurn;
                yield { type: 'result', subtype: 'success', session_id: 'claude-resumed', queued_turn_count: 0, result: 'user turn finished' };
                await inputFinished;
            },
            close() { finishInput(); },
        })) as unknown as NonNullable<Parameters<typeof claudeRemoteAgentSdk>[0]['createQuery']>;
        const onReady = vi.fn();
        const onMessage = vi.fn();
        const onCompletionEvent = vi.fn();
        const thinkingEvents: boolean[] = [];
        const acceptedLocalIds: Array<readonly string[]> = [];
        let firstInput = true;
        let laterInput = true;
        const nextMessage = vi.fn(async () => {
            if (firstInput) {
                firstInput = false;
                return { message: 'continue', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }), userMessageLocalIds: ['requested'] };
            }
            if (laterInput) {
                laterInput = false;
                return { message: 'later prompt', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }), userMessageLocalIds: ['later'] };
            }
            await inputFinished;
            return null;
        });
        const runner = claudeRemoteAgentSdk({
            sessionId: null, transcriptPath: null, path: '/tmp', claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false, nextMessage, onReady, onMessage, onCompletionEvent,
            onPromptAcceptedByProvider: ({ userMessageLocalIds }) => { acceptedLocalIds.push(userMessageLocalIds); },
            onThinkingChange: (thinking) => { thinkingEvents.push(thinking); },
            onSessionFound: () => {}, createQuery,
        });
        void runner.catch(() => {});
        try {
            await vi.waitFor(() => { expect(reachedQueuedContinuation).toBe(true); });
            expect(onReady).not.toHaveBeenCalled();
            expect(acceptedLocalIds).toEqual([['requested']]);
            expect(thinkingEvents).toEqual([true]);
            expect(onMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'result', queued_turn_count: 1 }));
            if (failed) {
                expect(onCompletionEvent).toHaveBeenCalledWith(expect.stringContaining('notification finished'));
            } else {
                expect(onCompletionEvent).not.toHaveBeenCalled();
            }
            releaseQueuedTurn();
            await vi.waitFor(() => { expect(onReady).toHaveBeenCalledOnce(); });
            expect(thinkingEvents.slice(0, 2)).toEqual([true, false]);
        } finally {
            releaseQueuedTurn(); finishInput();
            await runner;
        }
    });

    it('continues consuming post-result assistant output without reopening the foreground turn', async () => {
        let responseNextCalls = 0;
        let resolveDone: (() => void) | null = null;

        const createQuery = vi.fn((_params: any) => {
            let closed = false;
            const iterator = {
                [Symbol.asyncIterator]() {
                    return this;
                },
                async next() {
                    if (closed) {
                        return { done: true, value: undefined };
                    }
                    responseNextCalls += 1;
                    if (responseNextCalls === 1) {
                        return { done: false, value: { type: 'result' } as any };
                    }
                    if (responseNextCalls === 2) {
                        return {
                            done: false,
                            value: {
                                type: 'assistant',
                                message: { role: 'assistant', content: [{ type: 'text', text: 'after-result' }] },
                            } as any,
                        };
                    }
                    return await new Promise((resolve) => {
                        resolveDone = () => resolve({ done: true, value: undefined });
                    });
                },
            };

            return {
                ...iterator,
                close: vi.fn(() => {
                    closed = true;
                    resolveDone?.();
                }),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        let resolveSecond!: (value: { message: string; mode: any } | null) => void;
        const secondMessagePromise = new Promise<{ message: string; mode: any } | null>((resolve) => {
            resolveSecond = resolve;
        });
        const nextMessage = vi.fn(async (): Promise<{ message: string; mode: any } | null> => {
            if (!didSendFirst) {
                didSendFirst = true;
                return { message: 'hello', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }) };
            }
            return await secondMessagePromise;
        });
        const thinkingEvents: boolean[] = [];
        const onReady = vi.fn();
        const onMessage = vi.fn();

        const runnerPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady,
            onThinkingChange: (thinking: boolean) => thinkingEvents.push(thinking),
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        try {
            // Wait for the runner to spawn the query and begin consuming the stream.
            for (let i = 0; i < 50 && createQuery.mock.calls.length === 0; i++) {
                await new Promise((r) => setTimeout(r, 0));
            }
            expect(createQuery).toHaveBeenCalledTimes(1);

            for (let i = 0; i < 50 && responseNextCalls < 2; i++) {
                await new Promise((r) => setTimeout(r, 0));
            }

            // Expect it to keep consuming the stream even though the next user message isn't available yet.
            expect(responseNextCalls).toBeGreaterThanOrEqual(2);
            expect(onReady).toHaveBeenCalledTimes(1);
            expect(onMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'assistant' }));
            expect(thinkingEvents).toEqual([true, false]);
        } finally {
            resolveSecond(null);
            await runnerPromise;
        }
    });

    it('does not reopen the foreground turn for late post-result stream events without a follow-up prompt', async () => {
        let responseNextCalls = 0;
        let resolveDone: (() => void) | null = null;

        const createQuery = vi.fn((_params: any) => {
            let closed = false;
            const iterator = {
                [Symbol.asyncIterator]() {
                    return this;
                },
                async next() {
                    if (closed) {
                        return { done: true, value: undefined };
                    }
                    responseNextCalls += 1;
                    if (responseNextCalls === 1) {
                        return { done: false, value: { type: 'result' } as any };
                    }
                    if (responseNextCalls === 2) {
                        return {
                            done: false,
                            value: {
                                type: 'stream_event',
                                event: {
                                    type: 'content_block_delta',
                                    delta: { type: 'text_delta', text: 'after-result-stream' },
                                },
                            } as any,
                        };
                    }
                    if (responseNextCalls === 3) {
                        return {
                            done: false,
                            value: {
                                type: 'stream_event',
                                event: { type: 'message_stop' },
                            } as any,
                        };
                    }
                    return await new Promise((resolve) => {
                        resolveDone = () => resolve({ done: true, value: undefined });
                    });
                },
            };

            return {
                ...iterator,
                close: vi.fn(() => {
                    closed = true;
                    resolveDone?.();
                }),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let didSendFirst = false;
        let resolveSecond!: (value: { message: string; mode: any } | null) => void;
        const secondMessagePromise = new Promise<{ message: string; mode: any } | null>((resolve) => {
            resolveSecond = resolve;
        });
        const nextMessage = vi.fn(async (): Promise<{ message: string; mode: any } | null> => {
            if (!didSendFirst) {
                didSendFirst = true;
                return { message: 'hello', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }) };
            }
            return await secondMessagePromise;
        });
        const thinkingEvents: boolean[] = [];
        const onReady = vi.fn();
        const onMessage = vi.fn();

        const runnerPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage,
            onReady,
            onThinkingChange: (thinking: boolean) => thinkingEvents.push(thinking),
            onSessionFound: () => {},
            onMessage,
            createQuery,
        } as any);

        try {
            await vi.waitFor(() => {
                expect(responseNextCalls).toBeGreaterThanOrEqual(3);
            });

            expect(onReady).toHaveBeenCalledTimes(1);
            expect(onMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'assistant' }));
            expect(thinkingEvents).toEqual([true, false]);
        } finally {
            resolveSecond(null);
            await runnerPromise;
        }
    });

    it('reopens and completes the canonical turn for a new owned root message after a resume result', async () => {
        const mutations: SessionTurnMutationV1[] = [];
        const lifecycle = createSessionTurnLifecycle({
            sessionId: 'happier-session',
            enqueueSessionTurn: async (mutation) => { mutations.push(mutation); },
        });
        await lifecycle.beginTurn({ provider: 'claude' });
        let reachedRoot = false;
        let releaseRoot!: () => void;
        const rootReady = new Promise<void>((resolve) => { releaseRoot = resolve; });
        let releaseResult!: () => void;
        const resultReady = new Promise<void>((resolve) => { releaseResult = resolve; });
        let finishInput!: () => void;
        const inputFinished = new Promise<void>((resolve) => { finishInput = resolve; });
        let firstInput = true;
        const thinkingEvents: boolean[] = [];
        const rootStart = {
            type: 'stream_event', session_id: 'owned-session', parent_tool_use_id: null,
            event: { type: 'message_start', message: { role: 'assistant', content: [] } },
        };
        // Only the SDK query transport is stubbed; unused SDK control methods are omitted.
        const createQuery = () => ({
            async *[Symbol.asyncIterator]() {
                yield { type: 'system', subtype: 'init', session_id: 'owned-session' };
                yield { type: 'result', session_id: 'owned-session' };
                yield { ...rootStart, parent_tool_use_id: 'child-task' };
                yield { ...rootStart, session_id: 'foreign-session' };
                yield { ...rootStart, isReplay: true };
                reachedRoot = true;
                await rootReady;
                yield rootStart;
                yield rootStart;
                await resultReady;
                yield { type: 'result', session_id: 'owned-session' };
                await inputFinished;
            },
            close() { finishInput(); },
        }) as unknown as ReturnType<NonNullable<Parameters<typeof claudeRemoteAgentSdk>[0]['createQuery']>>;
        const runner = claudeRemoteAgentSdk({
            sessionId: null, transcriptPath: null, path: '/tmp', claudeArgs: [],
            claudeExecutablePath: '/tmp/claude',
            canCallTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            isAborted: () => false,
            nextMessage: async () => {
                if (firstInput) {
                    firstInput = false;
                    return { message: 'continue', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }) };
                }
                await inputFinished;
                return null;
            },
            onReady: async () => { await lifecycle.completeTurn({ provider: 'claude' }); },
            onProviderPromptStarted: async () => { await lifecycle.beginTurn({ provider: 'claude' }); },
            onThinkingChange: (thinking: boolean) => { thinkingEvents.push(thinking); },
            onSessionFound: () => {}, onMessage: () => {}, createQuery,
        });
        try {
            await vi.waitFor(() => { expect(mutations.map((m) => m.action)).toEqual(['begin', 'complete']); });
            await vi.waitFor(() => { expect(reachedRoot).toBe(true); });
            expect(lifecycle.hasActiveTurn()).toBe(false);
            expect(thinkingEvents).toEqual([true, false]);
            releaseRoot();
            await vi.waitFor(() => { expect(lifecycle.hasActiveTurn()).toBe(true); });
            expect(thinkingEvents).toEqual([true, false, true]);
            releaseResult();
            await vi.waitFor(() => { expect(mutations.map((m) => m.action)).toEqual(['begin', 'complete', 'begin', 'complete']); });
            expect(lifecycle.hasActiveTurn()).toBe(false);
            expect(thinkingEvents).toEqual([true, false, true, false]);
        } finally {
            releaseRoot(); releaseResult(); finishInput();
            await runner;
        }
    });

    it('re-arms turn finalization for the next queued prompt so later results can release another turn', async () => {
        let releaseClosed!: () => void;
        const responseClosed = new Promise<void>((resolve) => {
            releaseClosed = resolve;
        });

        let finishInput!: () => void;
        const inputFinished = new Promise<void>((resolve) => {
            finishInput = resolve;
        });

        const createQuery = vi.fn(({ prompt }: { prompt: AsyncIterable<unknown> }) => {
            const providerInput = prompt[Symbol.asyncIterator]();
            let closed = false;
            const iterator = {
                [Symbol.asyncIterator]() {
                    return this;
                },
                async next() {
                    if (closed) {
                        return { done: true, value: undefined };
                    }

                    if (!this.sentFirstResult) {
                        await providerInput.next();
                        this.sentFirstResult = true;
                        return { done: false, value: { type: 'result' } as any };
                    }

                    if (!this.sentSecondPrompt) {
                        await providerInput.next();
                        this.sentSecondPrompt = true;
                        return {
                            done: false,
                            value: {
                                type: 'assistant',
                                message: { role: 'assistant', content: [{ type: 'text', text: 'second-turn' }] },
                            } as any,
                        };
                    }

                    if (!this.sentSecondResult) {
                        this.sentSecondResult = true;
                        return { done: false, value: { type: 'result' } as any };
                    }

                    return await responseClosed.then(() => ({ done: true, value: undefined }));
                },
                sentFirstResult: false,
                sentSecondPrompt: false,
                sentSecondResult: false,
            };

            return {
                ...iterator,
                close: vi.fn(() => {
                    closed = true;
                    releaseClosed();
                }),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let callCount = 0;
        const nextMessage = vi.fn(async () => {
            callCount += 1;
            if (callCount === 1) {
                return { message: 'first', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }) };
            }
            if (callCount === 2) {
                return { message: 'second', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }) };
            }
            await inputFinished;
            return null;
        });

        const onReady = vi.fn();

        const runnerPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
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
                expect(onReady).toHaveBeenCalledTimes(2);
            });
            await vi.waitFor(() => {
                expect(nextMessage).toHaveBeenCalledTimes(3);
            });
        } finally {
            finishInput();
            releaseClosed();
            await runnerPromise.catch(() => {});
        }
    });

    it('treats a result-only queued turn as a new turn so a second result can release the queue', async () => {
        let releaseClosed!: () => void;
        const responseClosed = new Promise<void>((resolve) => {
            releaseClosed = resolve;
        });

        let finishInput!: () => void;
        const inputFinished = new Promise<void>((resolve) => {
            finishInput = resolve;
        });

        const createQuery = vi.fn(({ prompt }: { prompt: AsyncIterable<unknown> }) => {
            const providerInput = prompt[Symbol.asyncIterator]();
            let closed = false;
            const iterator = {
                [Symbol.asyncIterator]() {
                    return this;
                },
                async next() {
                    if (closed) {
                        return { done: true, value: undefined };
                    }

                    if (!this.sentFirstResult) {
                        await providerInput.next();
                        this.sentFirstResult = true;
                        return { done: false, value: { type: 'result', result: 'first-result' } as any };
                    }

                    if (!this.sentSecondPrompt) {
                        await providerInput.next();
                        this.sentSecondPrompt = true;
                        return { done: false, value: { type: 'result', result: 'second-result-only-turn' } as any };
                    }

                    return await responseClosed.then(() => ({ done: true, value: undefined }));
                },
                sentFirstResult: false,
                sentSecondPrompt: false,
            };

            return {
                ...iterator,
                close: vi.fn(() => {
                    closed = true;
                    releaseClosed();
                }),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let callCount = 0;
        const nextMessage = vi.fn(async () => {
            callCount += 1;
            if (callCount === 1) {
                return { message: 'first', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }) };
            }
            if (callCount === 2) {
                return { message: 'second', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }) };
            }
            await inputFinished;
            return null;
        });

        const onReady = vi.fn();

        const runnerPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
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
                expect(onReady).toHaveBeenCalledTimes(2);
            });
            await vi.waitFor(() => {
                expect(nextMessage).toHaveBeenCalledTimes(3);
            });
        } finally {
            finishInput();
            releaseClosed();
            await runnerPromise.catch(() => {});
        }
    });

    it('treats a queued non-text user message as a new turn so the trailing result can release the queue', async () => {
        let releaseClosed!: () => void;
        const responseClosed = new Promise<void>((resolve) => {
            releaseClosed = resolve;
        });

        let finishInput!: () => void;
        const inputFinished = new Promise<void>((resolve) => {
            finishInput = resolve;
        });

        const createQuery = vi.fn(({ prompt }: { prompt: AsyncIterable<unknown> }) => {
            const providerInput = prompt[Symbol.asyncIterator]();
            let closed = false;
            const iterator = {
                [Symbol.asyncIterator]() {
                    return this;
                },
                async next() {
                    if (closed) {
                        return { done: true, value: undefined };
                    }

                    if (!this.sentFirstResult) {
                        await providerInput.next();
                        this.sentFirstResult = true;
                        return { done: false, value: { type: 'result', result: 'first-result' } as any };
                    }

                    if (!this.sentSecondPrompt) {
                        await providerInput.next();
                        this.sentSecondPrompt = true;
                        return {
                            done: false,
                            value: {
                                type: 'user',
                                message: {
                                    role: 'user',
                                    content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }],
                                },
                            } as any,
                        };
                    }

                    if (!this.sentSecondResult) {
                        this.sentSecondResult = true;
                        return { done: false, value: { type: 'result', result: 'second-turn-finished' } as any };
                    }

                    return await responseClosed.then(() => ({ done: true, value: undefined }));
                },
                sentFirstResult: false,
                sentSecondPrompt: false,
                sentSecondResult: false,
            };

            return {
                ...iterator,
                close: vi.fn(() => {
                    closed = true;
                    releaseClosed();
                }),
                setPermissionMode: vi.fn(),
                setModel: vi.fn(),
                setMaxThinkingTokens: vi.fn(),
                supportedCommands: vi.fn(async () => []),
                supportedModels: vi.fn(async () => []),
            } as any;
        });

        let callCount = 0;
        const nextMessage = vi.fn(async () => {
            callCount += 1;
            if (callCount === 1) {
                return { message: 'first', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }) };
            }
            if (callCount === 2) {
                return { message: 'second', mode: makeMode({ claudeRemoteAgentSdkEnabled: true }) };
            }
            await inputFinished;
            return null;
        });

        const onReady = vi.fn();

        const runnerPromise = claudeRemoteAgentSdk({
            sessionId: null,
            transcriptPath: null,
            path: '/tmp',
            claudeArgs: [],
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
                expect(onReady).toHaveBeenCalledTimes(2);
            });
            await vi.waitFor(() => {
                expect(nextMessage).toHaveBeenCalledTimes(3);
            });
        } finally {
            finishInput();
            releaseClosed();
            await runnerPromise.catch(() => {});
        }
    });
});
