import { describe, expect, it } from 'vitest';

import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { combinePermissionModeQueuedPrompts } from '@/agent/runtime/permissions/queuedPrompt';
import type { PermissionModeQueuedPrompt, PermissionModeQueuedPromptMode } from '@/agent/runtime/permissions/queuedPrompt';
import type { HostProviderInputOutcomeEvidence } from '@happier-dev/agent-session-host/providerInputOutcome';
import { createSessionProviderInputConsumer } from '@/agent/runtime/session/input/sessionProviderInputConsumer';

import { serveFailedStartupInputs } from './serveFailedStartupInputs';

describe('serveFailedStartupInputs', () => {
    it('retires a refused launch when its authoritative input projection is empty', async () => {
        const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'default');
        const consumer = createSessionProviderInputConsumer({
            messageQueue: queue,
            session: {
                waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
                readPendingQueueStateForLiveWork: async () => ({ known: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: 1 }),
            },
        });
        await expect(serveFailedStartupInputs({ consumer, signal: new AbortController().signal,
            diagnostic: { code: 'resource_unavailable', severity: 'error' },
            observe: () => { throw new Error('No input was admitted'); },
            retireAfterInput: true, retryable: true, readHasHeldMessages: async () => false,
        })).resolves.toBe('none');
    });
    it('retires a refused start whose waiting messages stand behind a blocked one', async () => {
        const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'default');
        const consumer = createSessionProviderInputConsumer({
            messageQueue: queue,
            session: {
                waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
                // The Home keeps the order: the first message is blocked with its reason, two wait behind it.
                readPendingQueueStateForLiveWork: async () => ({ known: true, pendingCount: 3, pendingBlockedCount: 1, pendingVersion: 4 }),
                materializeNextPendingMessageSafely: async () => ({ type: 'no_pending' }),
            },
        });
        await expect(serveFailedStartupInputs({ consumer, signal: new AbortController().signal,
            diagnostic: { code: 'agent_resume_state_missing', severity: 'error' },
            observe: () => { throw new Error('No waiting message may be refused'); },
            retireAfterInput: true, retryable: true, readHasHeldMessages: async () => true,
        })).resolves.toBe('held');
    });
    it('refuses the next waiting message once with the start failure', async () => {
        const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'default', {
            batcher: combinePermissionModeQueuedPrompts,
        });
        const waiting = ['first', 'second'];
        const consumer = createSessionProviderInputConsumer({
            messageQueue: queue,
            session: {
                waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
                readPendingQueueStateForLiveWork: async () => ({ known: true, pendingCount: waiting.length, pendingBlockedCount: 0, pendingVersion: 4 }),
                materializeNextPendingMessageSafely: async () => {
                    const localId = waiting.shift();
                    if (!localId) return { type: 'no_pending' };
                    queue.pushIsolate({ text: localId, localId }, { permissionMode: 'default' });
                    return { type: 'materialized', localId, seq: 1, content: null };
                },
            },
        });
        const refused: string[] = [];
        await expect(serveFailedStartupInputs({ consumer, signal: new AbortController().signal,
            diagnostic: { code: 'agent_resume_state_missing', severity: 'error' },
            observe: outcome => { if ('localInputId' in outcome && outcome.localInputId) refused.push(outcome.localInputId); },
            retireAfterInput: true, retryable: true, readHasHeldMessages: async () => false,
        })).resolves.toBe('refused');
        expect(refused).toEqual(['first']);
        expect(waiting).toEqual(['second']);
    });
    it.each([false, true])('retires the failed receiver independently of refusal retryability %s', async retryable => {
        const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(() => 'default', {
            batcher: combinePermissionModeQueuedPrompts,
        });
        queue.pushIsolate({ text: 'Original request', localId: 'original', userMessageSeq: 7 }, { permissionMode: 'default' });
        queue.pushIsolate({ text: 'Later request', localId: 'later' }, { permissionMode: 'default' });
        const consumer = createSessionProviderInputConsumer({
            messageQueue: queue,
            session: { waitForMetadataUpdate: () => new Promise<boolean>(() => {}) },
        });
        const outcomes: HostProviderInputOutcomeEvidence[] = [];
        const signal = new AbortController().signal;
        const refusal = {
            consumer, signal, diagnostic: { code: 'continuation_unreachable', severity: 'error' as const },
            observe: (outcome: HostProviderInputOutcomeEvidence) => { outcomes.push(outcome); },
            retireAfterInput: true, retryable, readHasHeldMessages: async () => false,
        };

        await expect(serveFailedStartupInputs(refusal)).resolves.toBe('refused');

        expect(outcomes).toEqual([{
            type: 'input-rejected', localInputId: 'original', userMessageSeq: 7, userMessageSeqs: [7],
            diagnostic: refusal.diagnostic, retryable,
        }]);
        await expect(consumer.waitForNextInput({ abortSignal: signal })).resolves.toMatchObject({
            message: { localId: 'later' },
        });
        consumer.releaseInputBatch();
    });
});
