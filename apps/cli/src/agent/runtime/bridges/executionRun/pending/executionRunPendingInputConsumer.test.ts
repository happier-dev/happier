import { describe, expect, it, vi } from 'vitest';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';

import type { ExecutionRunAdmittedPendingInputV1 } from '@/api/session/client/transport/sessionClientInteractionApi';
import type {
    DurableProviderInputAcceptanceV1,
    SessionProviderInputOutcome,
} from '@happier-dev/agent-session-host/providerInputOutcome';

import {
    createExecutionRunPendingInputConsumer,
    type ExecutionRunPendingInputPortLike,
    type ExecutionRunPendingInputDelivery,
} from './executionRunPendingInputConsumer';
import { createRetainedExecutionRunInputDelivery } from './retainedExecutionRunInputDelivery';
import { createTestExecutionRunHostRuntime } from '../testkit';

type QueuedRow = Readonly<{
    localId: string;
    text: string;
    providerAction?: ExecutionRunAdmittedPendingInputV1['pendingProviderAction'];
    requestedAction?: ExecutionRunAdmittedPendingInputV1['pendingRequestedAction'];
}>;

/**
 * A fake of the SessionClient custody boundary only. Claim ordering, one-in-flight
 * custody, and durable acceptance are the real contract this consumer depends on.
 */
function createPortFake(rows: QueuedRow[], options: {
    commitDurableAnchorOnSettlement?: boolean;
    home?: Pick<ExecutionRunPendingInputPortLike, 'materializeNextPendingMessageSafely' | 'readHomeConnection' | 'waitForHomeConnection'>;
} = {}) {
    const commitDurableAnchorOnSettlement = options.commitDurableAnchorOnSettlement ?? true;
    const metadata = createTestMetadata();
    const settlements: SessionProviderInputOutcome[] = [];
    const released: string[] = [];
    let consume: ((input: ExecutionRunAdmittedPendingInputV1) => boolean) | null = null;
    const custody = new Set<string>();
    const durable = new Map<string, DurableProviderInputAcceptanceV1>();
    let metadataWaiters: (() => void)[] = [];
    let disposed = false;

    const port: ExecutionRunPendingInputPortLike = {
        getMetadataSnapshot: () => metadata,
        waitForMetadataUpdate: async () => await new Promise<boolean>((resolve) => {
            metadataWaiters.push(() => resolve(true));
        }),
        shouldAttemptPendingMaterialization: () => !disposed,
        reconcilePendingProviderInputCustodyBeforeMaterialization: async () => custody.size === 0,
        materializeNextPendingMessageSafely: async () => {
            if (disposed || custody.size > 0) return { type: 'no_pending' };
            const row = rows.shift();
            if (!row) return { type: 'no_pending' };
            custody.add(row.localId);
            durable.set(row.localId, 'unknown');
            consume?.({
                role: 'user',
                content: { type: 'text', text: row.text },
                localId: row.localId,
                authorAccountId: 'author-a',
                inputAdmissionReceipt: null,
                pendingProviderAction: row.providerAction ?? 'send',
                ...(row.requestedAction ? { pendingRequestedAction: row.requestedAction } : {}),
            } as ExecutionRunAdmittedPendingInputV1);
            return { type: 'materialized', localId: row.localId, seq: null, content: null };
        },
        observeProviderInputSettlement: async (outcome) => {
            settlements.push(outcome);
            if (outcome.kind === 'accepted') {
                custody.delete(outcome.localId);
                if (commitDurableAnchorOnSettlement) durable.set(outcome.localId, 'accepted');
            }
            if (outcome.kind === 'rejected_before_effect') {
                custody.delete(outcome.localId);
                durable.set(outcome.localId, 'not_accepted');
            }
            return true;
        },
        readHomeConnection: () => 1,
        waitForHomeConnection: async () => {},
        releaseUndeliveredInput: (localId) => {
            if (custody.delete(localId)) released.push(localId);
        },
        readDurableProviderInputAcceptanceV1: async (localId) => durable.get(localId) ?? 'unknown',
        dispose: () => {
            disposed = true;
        },
        ...options.home,
    };

    return {
        port,
        settlements,
        released,
        bind(binding: { consume: (input: ExecutionRunAdmittedPendingInputV1) => boolean }) {
            consume = binding.consume;
            return port;
        },
        wakePendingChange() {
            const waiters = metadataWaiters;
            metadataWaiters = [];
            for (const waiter of waiters) waiter();
        },
        get inFlightCustody() {
            return [...custody];
        },
        forceDurable(localId: string, value: DurableProviderInputAcceptanceV1) {
            durable.set(localId, value);
        },
    };
}

function createDeliveryFake(
    behavior: (input: ExecutionRunAdmittedPendingInputV1) => Awaited<ReturnType<ExecutionRunPendingInputDelivery['deliver']>>
        | { status: 'accepted'; userMessageSeq: number | null },
) {
    const delivered: ExecutionRunAdmittedPendingInputV1[] = [];
    let onOutcome: ((outcome: SessionProviderInputOutcome) => void) | null = null;
    return {
        delivered,
        delivery: {
            subscribeProviderInputOutcomes(handler) {
                onOutcome = handler;
                return () => { onOutcome = null; };
            },
            deliver: vi.fn(async (input: ExecutionRunAdmittedPendingInputV1) => {
                delivered.push(input);
                const result = behavior(input);
                if (result.status === 'accepted') {
                    onOutcome?.({ kind: 'accepted', localId: input.localId!, userMessageSeq: result.userMessageSeq });
                    return { status: 'admitted' as const };
                }
                return result;
            }),
        } satisfies ExecutionRunPendingInputDelivery,
    };
}

async function settleMicrotasks(): Promise<void> {
    for (let index = 0; index < 40; index += 1) await Promise.resolve();
}

describe('createExecutionRunPendingInputConsumer', () => {
    it('waits event-first when admission is observed before delayed Pending materialization', async () => {
        const rows: QueuedRow[] = [];
        const fake = createPortFake(rows);
        const delivery = createDeliveryFake(() => ({ status: 'accepted', userMessageSeq: 12 }));
        const consumer = createExecutionRunPendingInputConsumer({
            recipient: { kind: 'execution_run', runId: 'run-a' },
            sidechainId: 'chain-a',
            bindPendingInput: (binding) => fake.bind(binding),
            readRuntimeActivity: () => ({ turnInFlight: false, supportsSteer: true }),
            isCurrent: () => true,
            delivery: delivery.delivery,
        });

        let settled = false;
        const admission = consumer.awaitAcceptedUserAnchor('input-late').then((value) => {
            settled = true;
            return value;
        });
        await settleMicrotasks();
        expect(settled).toBe(false);

        rows.push({ localId: 'input-late', text: 'initial' });
        fake.wakePendingChange();
        consumer.wake();

        await expect(admission).resolves.toBe('accepted');
        expect(delivery.delivered.map((input) => input.localId)).toEqual(['input-late']);
        await consumer.dispose();
    });

    it('claims, delivers and settles exactly one admitted input for this run target', async () => {
        const fake = createPortFake([{ localId: 'input-1', text: 'first' }]);
        const delivery = createDeliveryFake(() => ({ status: 'accepted', userMessageSeq: 12 }));
        const consumer = createExecutionRunPendingInputConsumer({
            recipient: { kind: 'execution_run', runId: 'run-a' },
            sidechainId: 'chain-a',
            bindPendingInput: (binding) => fake.bind(binding),
            readRuntimeActivity: () => ({ turnInFlight: false, supportsSteer: true }),
            isCurrent: () => true,
            delivery: delivery.delivery,
        });

        await settleMicrotasks();

        expect(delivery.delivered.map((input) => input.localId)).toEqual(['input-1']);
        expect(fake.settlements).toEqual([
            { kind: 'accepted', localId: 'input-1', userMessageSeq: 12 },
        ]);
        await expect(consumer.awaitAcceptedUserAnchor('input-1')).resolves.toBe('accepted');
        await consumer.dispose();
    });

    it('holds Agent output until the durable accepted user anchor is readable, not merely settled', async () => {
        // The settlement promise resolves, but the durable reader still cannot prove the
        // committed anchor. Output must not be released on the settlement promise alone.
        const fake = createPortFake(
            [{ localId: 'input-1', text: 'first' }],
            { commitDurableAnchorOnSettlement: false },
        );
        const delivery = createDeliveryFake(() => ({ status: 'accepted', userMessageSeq: null }));
        const consumer = createExecutionRunPendingInputConsumer({
            recipient: { kind: 'execution_run', runId: 'run-a' },
            sidechainId: 'chain-a',
            bindPendingInput: (binding) => fake.bind(binding),
            readRuntimeActivity: () => ({ turnInFlight: true, supportsSteer: false }),
            isCurrent: () => true,
            delivery: delivery.delivery,
        });
        await settleMicrotasks();
        expect(fake.settlements).toMatchObject([{ kind: 'accepted', localId: 'input-1' }]);
        const pendingAnchor = consumer.awaitAcceptedUserAnchor('input-1');
        await consumer.dispose();
        await expect(pendingAnchor).resolves.toBe('unknown');
    });

    it('does not claim a second input for this target while the first is unclassified', async () => {
        const fake = createPortFake([
            { localId: 'input-1', text: 'first' },
            { localId: 'input-2', text: 'second' },
        ]);
        let release!: () => void;
        const held = new Promise<void>((resolve) => { release = resolve; });
        const delivery = createDeliveryFake(() => ({ status: 'accepted', userMessageSeq: 1 }));
        const slow: ExecutionRunPendingInputDelivery = {
            subscribeProviderInputOutcomes: delivery.delivery.subscribeProviderInputOutcomes,
            deliver: async (input) => {
                await held;
                return await delivery.delivery.deliver(input);
            },
        };
        const consumer = createExecutionRunPendingInputConsumer({
            recipient: { kind: 'execution_run', runId: 'run-a' },
            sidechainId: 'chain-a',
            bindPendingInput: (binding) => fake.bind(binding),
            readRuntimeActivity: () => ({ turnInFlight: false, supportsSteer: true }),
            isCurrent: () => true,
            delivery: slow,
        });

        await settleMicrotasks();
        expect(fake.inFlightCustody).toEqual(['input-1']);
        expect(delivery.delivered).toHaveLength(0);

        release();
        await settleMicrotasks();
        expect(delivery.delivered.map((input) => input.localId)).toEqual(['input-1', 'input-2']);
        await consumer.dispose();
    });

    it('revokes the target immediately without waiting for an in-flight provider delivery', async () => {
        const fake = createPortFake([{ localId: 'input-1', text: 'first' }]);
        const deliveryStarted = vi.fn();
        const consumer = createExecutionRunPendingInputConsumer({
            recipient: { kind: 'execution_run', runId: 'run-a' },
            sidechainId: 'chain-a',
            bindPendingInput: (binding) => fake.bind(binding),
            readRuntimeActivity: () => ({ turnInFlight: false, supportsSteer: true }),
            isCurrent: () => true,
            delivery: {
                deliver: async (): Promise<never> => {
                    deliveryStarted();
                    return await new Promise<never>(() => undefined);
                },
            },
        });

        await settleMicrotasks();
        expect(deliveryStarted).toHaveBeenCalledOnce();

        let disposed = false;
        const disposal = consumer.dispose().then(() => { disposed = true; });
        await settleMicrotasks();

        expect(disposed).toBe(true);
        await disposal;
    });

    it.each(['previous answer save', 'provider confirmation'] as const)('preserves input custody when the %s fails', async (failure) => {
        const row = { localId: 'next-input', text: 'Next question' };
        const rows = [row];
        const fake = createPortFake(rows);
        const sent: string[] = [];
        let accept: ((outcome: SessionProviderInputOutcome) => void) | undefined;
        const backend = {
            ...createTestExecutionRunHostRuntime({
                async onSendPrompt(_runtimeId, prompt) {
                    sent.push(prompt);
                    if (failure === 'provider confirmation') throw new Error('Provider response lost');
                    accept?.({ kind: 'accepted', localId: row.localId, userMessageSeq: 12 });
                },
            }),
            subscribeProviderInputOutcomes(handler: (outcome: SessionProviderInputOutcome) => void) {
                accept = handler;
                return () => { accept = undefined; };
            },
        };
        const terminal = Promise.withResolvers<void>();
        const controller: ExecutionRunBackendController = {
            kind: 'backend', controllerOccurrenceId: 'occurrence-a', backend, backendSupportsResume: true,
            runtimeId: 'native-a', buffer: '', sidechainStreamBuffer: '', sidechainStreamKey: '', streamWriter: null,
            cancelled: false, turnCount: 0, turnEpoch: 0, turnInFlight: false, turnCancelReason: null, turnCancelEpoch: null,
            admittedLiveInterventions: [], admittedLiveInterventionsSignal: null, lastMarkerWriteAtMs: 0,
            terminalPromise: terminal.promise, resolveTerminal: terminal.resolve,
        };
        let saveAvailable = failure !== 'previous answer save';
        const retained = createRetainedExecutionRunInputDelivery({
            runId: 'run-a', runs: new Map(), controller, authorizeProviderEffect: async () => ({ ok: true }),
            readInitialProfileContext: () => 'Initial context',
            prepareNextBoundedTurn: async (input) => {
                if (!saveAvailable) throw new Error('Previous answer could not be saved');
                return input;
            },
        });
        const consumer = createExecutionRunPendingInputConsumer({
            recipient: { kind: 'execution_run', runId: 'run-a' },
            sidechainId: 'chain-a',
            bindPendingInput: (binding) => fake.bind(binding),
            readRuntimeActivity: () => ({ turnInFlight: false, supportsSteer: true }),
            isCurrent: () => true,
            delivery: retained.delivery,
        });

        try {
            await consumer.drain();
            if (failure === 'previous answer save') {
                expect(sent).toEqual([]);
                expect(fake.settlements).toMatchObject([{
                    kind: 'rejected_before_effect', localId: row.localId, retryable: true,
                    reason: 'provider_unavailable_before_acceptance',
                    diagnostic: { code: 'execution_run_input_preparation_unavailable' },
                }]);
                expect(fake.inFlightCustody).toEqual([]);
                saveAvailable = true;
                // The person retries the same row after the Home recovers.
                rows.push(row);
                await consumer.drain();
                expect(fake.settlements.at(-1)).toMatchObject({ kind: 'accepted', localId: row.localId });
                expect(fake.inFlightCustody).toEqual([]);
            } else {
                // A wake after the lost confirmation cannot release this claim.
                consumer.wake();
                await consumer.drain();
                expect(fake.settlements).toEqual([]);
                expect(fake.inFlightCustody).toEqual([row.localId]);
            }
            expect(sent).toEqual([expect.stringMatching(/^Initial context[\s\S]*Next question$/)]);
        } finally {
            await consumer.dispose();
            retained.dispose();
        }
    });

    it('releases a directly refused message for the reopened Run without blocking it', async () => {
        const localId = 'question-after-key-expiry';
        const fake = createPortFake([{ localId, text: 'Next question' }]);
        const delivery = createDeliveryFake(() => ({
            status: 'rejected',
            diagnostic: { code: 'provider_endpoint_unauthorized', severity: 'error' },
            retryable: false,
        }));
        let originalRunIsCurrent = true;
        const consumer = createExecutionRunPendingInputConsumer({
            recipient: { kind: 'execution_run', runId: 'run-a' },
            sidechainId: 'chain-a',
            bindPendingInput: (binding) => fake.bind(binding),
            readRuntimeActivity: () => ({ turnInFlight: false, supportsSteer: false }),
            isCurrent: () => originalRunIsCurrent,
            delivery: delivery.delivery,
            async reopenForInput(outcome, release) {
                if (outcome.reason !== 'provider_rejected_before_acceptance'
                    || outcome.diagnostic.code !== 'provider_endpoint_unauthorized') return false;
                release();
                originalRunIsCurrent = false;
                return true;
            },
        });

        try {
            await consumer.drain();
            expect(fake.released).toEqual([localId]);
            expect(fake.settlements).toEqual([]);
            expect(fake.inFlightCustody).toEqual([]);
        } finally {
            await consumer.dispose();
        }
    });

    it('settles a refused delivery before any provider effect', async () => {
        const fake = createPortFake([{ localId: 'input-1', text: 'first' }]);
        const delivery = createDeliveryFake(() => ({
            status: 'rejected_before_effect',
            reason: 'steering_unavailable',
            diagnostic: { code: 'steering_unavailable', message: 'This run cannot steer.', severity: 'error' },
            retryable: false,
        }));
        const refusalAcceptance: DurableProviderInputAcceptanceV1[] = [];
        const consumer = createExecutionRunPendingInputConsumer({
            recipient: { kind: 'execution_run', runId: 'run-a' },
            sidechainId: 'chain-a',
            bindPendingInput: (binding) => fake.bind(binding),
            readRuntimeActivity: () => ({ turnInFlight: true, supportsSteer: false }),
            isCurrent: () => true,
            delivery: delivery.delivery,
            onInputRejectedBeforeEffect: async (outcome) => {
                refusalAcceptance.push(await fake.port.readDurableProviderInputAcceptanceV1(outcome.localId));
            },
        });

        await settleMicrotasks();
        expect(fake.settlements).toMatchObject([
            { kind: 'rejected_before_effect', localId: 'input-1', reason: 'steering_unavailable' },
        ]);
        await expect(consumer.awaitAcceptedUserAnchor('input-1')).resolves.toBe('not_accepted');
        expect(refusalAcceptance).toEqual(['not_accepted']);
        await consumer.dispose();
    });

    it.each(['replacement', 'cancel'] as const)('returns a late refused message without telling the Run after occurrence %s', async retirement => {
        const fake = createPortFake([{ localId: 'input-1', text: 'first' }]);
        let releaseDelivery!: (outcome: Awaited<ReturnType<ExecutionRunPendingInputDelivery['deliver']>>) => void;
        const delivery = new Promise<Awaited<ReturnType<ExecutionRunPendingInputDelivery['deliver']>>>(resolve => { releaseDelivery = resolve; });
        const refusals: SessionProviderInputOutcome[] = [];
        let current = true;
        const consumer = createExecutionRunPendingInputConsumer({
            recipient: { kind: 'execution_run', runId: 'run-a' }, sidechainId: 'chain-a', bindPendingInput: binding => fake.bind(binding),
            readRuntimeActivity: () => ({ turnInFlight: false, supportsSteer: false }), isCurrent: () => current,
            delivery: { deliver: async () => await delivery },
            onInputRejectedBeforeEffect: async outcome => { refusals.push(outcome); },
        });
        await settleMicrotasks();
        expect(fake.inFlightCustody).toEqual(['input-1']);
        if (retirement === 'cancel') await consumer.dispose();
        else current = false;
        releaseDelivery({ status: 'rejected_before_effect', reason: 'provider_unavailable_before_acceptance',
            diagnostic: { code: 'generation_retired', severity: 'error' }, retryable: true });
        await settleMicrotasks();
        // The message goes back as not sent; the replacement Run hears nothing of it.
        expect(fake.settlements).toMatchObject([{ localId: 'input-1', kind: 'rejected_before_effect' }]);
        expect(refusals).toEqual([]);
        await consumer.dispose();
    });

    it('retains the proven refusal when its Pending settlement transport is unavailable', async () => {
        const fake = createPortFake([{ localId: 'input-1', text: 'first' }]);
        vi.spyOn(fake.port, 'observeProviderInputSettlement').mockRejectedValue(new Error('Pending transport unavailable'));
        const refusals: SessionProviderInputOutcome[] = [];
        const consumer = createExecutionRunPendingInputConsumer({
            recipient: { kind: 'execution_run', runId: 'run-a' }, sidechainId: 'chain-a', bindPendingInput: binding => fake.bind(binding),
            readRuntimeActivity: () => ({ turnInFlight: false, supportsSteer: false }), isCurrent: () => true,
            delivery: { deliver: async () => ({ status: 'rejected_before_effect', reason: 'provider_unavailable_before_acceptance',
                diagnostic: { code: 'generation_retired', severity: 'error' }, retryable: true }) },
            onInputRejectedBeforeEffect: async outcome => { refusals.push(outcome); },
        });
        await settleMicrotasks();
        expect(refusals).toMatchObject([{ localId: 'input-1', kind: 'rejected_before_effect' }]);
        expect(fake.inFlightCustody).toEqual(['input-1']);
        const anchor = consumer.awaitAcceptedUserAnchor('input-1');
        await consumer.dispose();
        await expect(anchor).resolves.toBe('unknown');
    });

    it('reports target-local foreground state from this run, never the parent Session', () => {
        const fake = createPortFake([]);
        let turnInFlight = false;
        let supportsSteer = true;
        const bindings: { foregroundState: () => string }[] = [];
        const consumer = createExecutionRunPendingInputConsumer({
            recipient: { kind: 'execution_run', runId: 'run-a' },
            sidechainId: 'chain-a',
            bindPendingInput: (binding) => {
                bindings.push(binding);
                return fake.bind(binding);
            },
            readRuntimeActivity: () => ({ turnInFlight, supportsSteer }),
            isCurrent: () => true,
            delivery: { deliver: async () => ({ status: 'admitted' }) },
        });

        const foregroundState = bindings[0]!.foregroundState;
        expect(foregroundState()).toBe('ready');
        turnInFlight = true;
        expect(foregroundState()).toBe('active_steerable');
        supportsSteer = false;
        expect(foregroundState()).toBe('active_unsteerable');
        void consumer.dispose();
    });

    it('stops claiming once the controller occurrence is superseded', async () => {
        const rows = [{ localId: 'input-1', text: 'first' }];
        const fake = createPortFake(rows);
        const delivery = createDeliveryFake(() => ({ status: 'accepted', userMessageSeq: 1 }));
        let current = true;
        const consumer = createExecutionRunPendingInputConsumer({
            recipient: { kind: 'execution_run', runId: 'run-a' },
            sidechainId: 'chain-a',
            bindPendingInput: (binding) => fake.bind(binding),
            readRuntimeActivity: () => ({ turnInFlight: false, supportsSteer: true }),
            isCurrent: () => current,
            delivery: delivery.delivery,
        });

        await settleMicrotasks();
        expect(delivery.delivered.map((input) => input.localId)).toEqual(['input-1']);

        current = false;
        rows.push({ localId: 'input-2', text: 'second' });
        consumer.wake();
        await settleMicrotasks();
        expect(delivery.delivered.map((input) => input.localId)).toEqual(['input-1']);
        await consumer.dispose();
    });

    it.each([
        { ends: 'the Home is back', looksAfter: 1 },
        { ends: 'the Session gives its connection up', looksAfter: 0 },
    ])('asks the Home once in an outage and is done when $ends', async ({ looksAfter }) => {
        vi.useFakeTimers();
        try {
            let connection: number | null = null;
            let looks = 0;
            let endOutage!: () => void;
            const fake = createPortFake([], { home: {
                readHomeConnection: () => connection,
                waitForHomeConnection: async () => await new Promise<void>((resolve, reject) => {
                    endOutage = () => {
                        if (looksAfter === 0) return reject(new Error('session is closed'));
                        connection = 1;
                        resolve();
                    };
                }),
                materializeNextPendingMessageSafely: async () => {
                    looks += 1;
                    return connection === null ? { type: 'retryable_transport' } : { type: 'no_pending' };
                },
            } });
            const consumer = createExecutionRunPendingInputConsumer({
                recipient: { kind: 'execution_run', runId: 'run-a' },
                sidechainId: 'chain-a',
                bindPendingInput: (binding) => fake.bind(binding),
                readRuntimeActivity: () => ({ turnInFlight: false, supportsSteer: true }),
                isCurrent: () => true,
                delivery: createDeliveryFake(() => ({ status: 'accepted', userMessageSeq: 1 })).delivery,
            });
            await vi.advanceTimersByTimeAsync(0);
            looks = 0;

            const look = consumer.drain();
            await vi.advanceTimersByTimeAsync(10 * 60_000);
            expect(looks).toBe(1);

            endOutage();
            await look;
            expect(looks).toBe(1 + looksAfter);
            await consumer.dispose();
        } finally {
            vi.useRealTimers();
        }
    });
});
