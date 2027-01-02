import { describe, expect, it } from 'vitest';

import {
    createClaudeTestSessionRuntime,
    type ClaudeRuntimeTurnOperations,
} from './sessionRuntime.testkit.js';
import type { ClaudeProviderPromptDeliveryOutcome } from './providerOperations.js';
import type { ClaudeProviderEvent } from './providerEvents.js';
import type { ClaudeUnifiedPromptDeliveryOutcome } from './terminal/unified/turnOperations.js';

function createRecordingOperations<TOutcome = ClaudeProviderPromptDeliveryOutcome>(): Readonly<{
    operations: ClaudeRuntimeTurnOperations<(outcome: TOutcome) => void>;
    normalPrompts: Array<Readonly<{
        prompt: string;
        meta?: Readonly<{
            userMessageSeq?: number | null;
            userMessageSeqs?: readonly number[];
        }>;
    }>>;
    steers: Array<Readonly<{
        message: string;
        meta?: Readonly<{
            userMessageSeq?: number | null;
            userMessageSeqs?: readonly number[];
        }>;
    }>>;
    emitDeliveryOutcome(outcome: TOutcome): void;
}> {
    const normalPrompts: Array<Readonly<{
        prompt: string;
        meta?: Readonly<{
            userMessageSeq?: number | null;
            userMessageSeqs?: readonly number[];
        }>;
    }>> = [];
    const steers: Array<Readonly<{
        message: string;
        meta?: Readonly<{
            userMessageSeq?: number | null;
            userMessageSeqs?: readonly number[];
        }>;
    }>> = [];
    const eventHandlers = new Set<(event: ClaudeProviderEvent) => void>();
    let deliveryOutcomeHandler: ((outcome: TOutcome) => void) | null = null;
    const operations: ClaudeRuntimeTurnOperations<(outcome: TOutcome) => void> = {
        beginTurnLifecycle() {},
        async startProviderSession() {
            return null;
        },
        async sendTurnPrompt(prompt, meta) {
            normalPrompts.push({ prompt, meta });
            return { kind: 'accepted' };
        },
        async steerInFlightTurn(message, meta) {
            steers.push({ message, meta });
            return { kind: 'accepted' };
        },
        async waitForTurnCompletion() {},
        subscribeRuntimeEvents(handler) {
            eventHandlers.add(handler);
            return () => {
                eventHandlers.delete(handler);
            };
        },
        async respondToPermission() {
            return { delivered: true };
        },
        async cancelTurn() {},
        readSessionIdentity() {
            return { sessionId: null };
        },
        async updateSessionRuntimeConfig() {},
        setOnPromptDeliveryOutcome(handler) {
            deliveryOutcomeHandler = handler;
        },
        async resetOrDisposeRuntime() {},
    };

    return {
        operations,
        normalPrompts,
        steers,
        emitDeliveryOutcome(outcome) {
            deliveryOutcomeHandler?.(outcome);
        },
    };
}

describe('createClaudeTestSessionRuntime', () => {

    it('drops non-integer or negative userMessageSeq values before runtime delivery', async () => {
        const { operations, normalPrompts, steers } = createRecordingOperations();
        const runtime = createClaudeTestSessionRuntime(operations);

        await expect(runtime.send({ text: 'fractional prompt' }, { userMessageSeq: 4.5 }))
            .resolves
            .toEqual({ status: 'accepted' });
        await expect(runtime.send({ text: 'negative steer' }, { deliverAs: 'steer', userMessageSeq: -1 }))
            .resolves
            .toEqual({ status: 'accepted' });

        expect(normalPrompts).toEqual([
            {
                prompt: 'fractional prompt',
                meta: undefined,
            },
        ]);
        expect(steers).toEqual([
            {
                message: 'negative steer',
                meta: undefined,
            },
        ]);
    });

    it('forwards typed prompt delivery outcomes from Claude operations with stable identity intact', () => {
        const { operations, emitDeliveryOutcome } = createRecordingOperations();
        const runtime = createClaudeTestSessionRuntime(operations);
        const outcomes: ClaudeProviderPromptDeliveryOutcome[] = [];
        runtime.setOnPromptDeliveryOutcome((outcome) => outcomes.push(outcome));

        emitDeliveryOutcome({
            type: 'custody_observed',
            localInputId: 'local-custody',
            localInputIds: ['local-custody'],
            userMessageSeq: 45,
            userMessageSeqs: [45],
        });

        expect(outcomes).toEqual([{
            type: 'custody_observed',
            localInputId: 'local-custody',
            localInputIds: ['local-custody'],
            userMessageSeq: 45,
            userMessageSeqs: [45],
        }]);
    });

    it('forwards a native queued steer refusal and unsubscribes on disposal', async () => {
        const { operations, emitDeliveryOutcome } = createRecordingOperations<ClaudeUnifiedPromptDeliveryOutcome>();
        const runtime = createClaudeTestSessionRuntime(operations);
        const outcomes: ClaudeUnifiedPromptDeliveryOutcome[] = [];
        runtime.setOnPromptDeliveryOutcome((outcome) => outcomes.push(outcome));

        const refusal = {
            type: 'steer_not_received',
            code: 'conditional_steer_unavailable',
            localIds: ['local-steer'],
            userMessageSeq: 46,
            userMessageSeqs: [46],
            retryable: true,
            reason: 'Claude exited before consuming the queued steer.',
        } satisfies ClaudeUnifiedPromptDeliveryOutcome;

        emitDeliveryOutcome(refusal);
        expect(outcomes).toEqual([refusal]);

        await runtime.dispose();
        emitDeliveryOutcome(refusal);
        expect(outcomes).toEqual([refusal]);
    });
});
