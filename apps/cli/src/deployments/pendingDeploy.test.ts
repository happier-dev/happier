import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeploymentDeployInputV1Schema } from '@happier-dev/protocol';
import { buildDeploymentAccountChangeV1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { buildDeploymentReceiptCompletionWakeV1 } from '@happier-dev/protocol/plugins/events/hostReferencesV1';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import {
    createDeploymentEnvironmentDetailV1,
    createDeploymentReceiptDetailV1,
} from '@happier-dev/deployments/testing/v1';
import { createStablePluginEventsBroker } from '@/plugins/runtime/invocation/services/events';
import { projectDeploymentReceiptInvalidationsForHost } from './receiptEventInvalidation';
import { waitForPendingDeploymentForHost, waitForPlatformDeploymentReceiptForHost } from './pendingDeploy';

// Socket observation is the network boundary; admission and the waiter stay real.
vi.mock('@/session/transport/socket/sessionSocketAgentState', () => ({
    observeSessionSocketEvents: (_connection: unknown, events: { onConnected(): void }) => {
        queueMicrotask(() => events.onConnected());
        return { async dispose() {} };
    },
}));

it.each([false, true])('accepted pending deploy consumes its captured intent once (replaced=%s)', async replaced => {
    const detail = createDeploymentEnvironmentDetailV1();
    const candidate = createDeploymentReceiptDetailV1();
    const link = detail.targetLinks[0]!.targetLink;
    const intent = { sourceIntent: candidate.content.sourceIntent, requestKey: 'pending-once',
        actionOperationId: 'pending-operation', targetLinkId: link.id };
    const pendingDeploy = { t: 'plain' as const, v: intent };
    const input = DeploymentDeployInputV1Schema.parse({ serverId: detail.environment.serverId,
        environmentId: detail.environment.id, expectedRevision: detail.environment.revision,
        targetLinkId: link.id, expectedTargetLinkRevision: link.revision, requestKey: intent.requestKey,
        contentArtifactId: candidate.deployment.contentArtifactId, contentHeaderVersion: candidate.deployment.contentHeaderVersion,
        contentBodyVersion: candidate.deployment.contentBodyVersion, whenBusy: 'supersede', pendingDeploy });
    let resourceReads = 0;
    const settled = { ok: true as const, environmentId: detail.environment.id, revision: detail.environment.revision,
        deploymentId: candidate.deployment.id, deploymentRevision: candidate.deployment.revision, state: 'running' as const };
    const host = {
        credentials: { token: 'unused-network-boundary', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
        serverHttpBaseUrl: 'https://home.invalid', async assertCurrent() {}, async cancel() {},
        async readEnvironment() { return { ok: true, environment: detail.environment,
            targetLinks: detail.targetLinks.map(row => row.targetLink),
            pendingDeploy: replaced ? { ...pendingDeploy, v: { ...intent, requestKey: 'another-request' } } : pendingDeploy }; },
        async readResource() { resourceReads++; throw new Error('Approved intent must not be reopened'); },
        async readReceipts() { return { ok: true, items: [], nextCursor: null }; },
        async resume() { return settled; },
    } satisfies Parameters<typeof waitForPendingDeploymentForHost>[1] & { readResource(): Promise<never> };
    const result = waitForPendingDeploymentForHost({ input, context: {}, result: { ok: true, kind: 'pending',
        environmentId: detail.environment.id, revision: detail.environment.revision, actionOperationId: intent.actionOperationId } }, host);
    if (replaced) await expect(result).rejects.toMatchObject({ code: 'cancelled' });
    else expect(await result).toEqual(settled);
    expect(resourceReads).toBe(0);
});

describe('waitForPlatformDeploymentReceiptForHost unattended observation', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it.each(['succeeded', 'running_unverified'] as const)('settles a pending Machine platform receipt recorded as %s without any trigger or invalidation event', async recorded => {
        const events = createStablePluginEventsBroker();
        const controller = new AbortController();
        const header = createDeploymentReceiptHeaderV1({ state: 'running', revision: 1, settledAtMs: undefined });
        const serverId = 'home';
        const accepted: unknown[] = [];
        let current = header;
        let observeCalls = 0;

        const waitPromise = waitForPlatformDeploymentReceiptForHost({
            serverId,
            events,
            statusIntervalMs: 1000,
            context: {
                signal: controller.signal,
                operationAcceptance: { operationId: header.actionOperationId, accept: value => accepted.push(value) },
            },
            initial: {
                ok: true,
                environmentId: header.environmentId,
                deploymentId: header.id,
                revision: 1,
                deploymentRevision: 1,
                state: 'running',
            },
        }, {
            readReceipt: async () => current,
            readEnvironmentRevision: async () => 4,
            observeReceipt: async () => {
                observeCalls += 1;
                if (observeCalls === 1) {
                    current = createDeploymentReceiptHeaderV1({ ...header, state: 'running', revision: 2, settledAtMs: undefined });
                    return {
                        ok: true,
                        result: {
                            ok: true,
                            environmentId: header.environmentId,
                            revision: 1,
                            deploymentId: header.id,
                            deploymentRevision: 2,
                            state: 'running',
                        },
                    };
                }
                current = createDeploymentReceiptHeaderV1({ ...header, state: recorded, revision: 3, settledAtMs: 2500 });
                return {
                    ok: true,
                    result: {
                        ok: true,
                        environmentId: header.environmentId,
                        revision: 1,
                        deploymentId: header.id,
                        deploymentRevision: 3,
                        state: recorded,
                    },
                };
            },
        });
        try {
            expect(accepted).toEqual([{
                ok: true,
                kind: 'pending',
                environmentId: header.environmentId,
                revision: 1,
                actionOperationId: header.actionOperationId,
            }]);

            await vi.advanceTimersByTimeAsync(999);
            expect(observeCalls).toBe(0);

            await vi.advanceTimersByTimeAsync(1);
            expect(observeCalls).toBe(1);

            await vi.advanceTimersByTimeAsync(1000);
            expect(observeCalls).toBe(2);
            await expect(waitPromise).resolves.toMatchObject({
                ok: true,
                environmentId: header.environmentId,
                deploymentId: header.id,
                deploymentRevision: 3,
                revision: 4,
                state: 'succeeded',
            });
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            controller.abort();
            await waitPromise.catch(() => undefined);
        }
    });

    it('settles a pending Machine platform receipt to failed without any trigger or invalidation event', async () => {
        const events = createStablePluginEventsBroker();
        const controller = new AbortController();
        const header = createDeploymentReceiptHeaderV1({ state: 'running', revision: 1, settledAtMs: undefined });
        const serverId = 'home';
        const accepted: unknown[] = [];
        let current = header;
        let observeCalls = 0;

        const waitPromise = waitForPlatformDeploymentReceiptForHost({
            serverId,
            events,
            statusIntervalMs: 1000,
            context: {
                signal: controller.signal,
                operationAcceptance: { operationId: header.actionOperationId, accept: value => accepted.push(value) },
            },
            initial: {
                ok: true,
                environmentId: header.environmentId,
                deploymentId: header.id,
                revision: 1,
                deploymentRevision: 1,
                state: 'running',
            },
        }, {
            readReceipt: async () => current,
            readEnvironmentRevision: async () => 5,
            observeReceipt: async () => {
                observeCalls += 1;
                current = createDeploymentReceiptHeaderV1({ ...header, state: 'failed', revision: 2, settledAtMs: 1200 });
                return {
                    ok: true,
                    result: {
                        ok: true,
                        environmentId: header.environmentId,
                        revision: 1,
                        deploymentId: header.id,
                        deploymentRevision: 2,
                        state: 'failed',
                    },
                };
            },
        });

        try {
            expect(accepted).toHaveLength(1);
            await vi.advanceTimersByTimeAsync(1000);
            expect(observeCalls).toBe(1);
            await expect(waitPromise).resolves.toMatchObject({
                ok: true,
                environmentId: header.environmentId,
                deploymentId: header.id,
                deploymentRevision: 2,
                revision: 5,
                state: 'failed',
            });
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            controller.abort();
            await waitPromise.catch(() => undefined);
        }
    });

    it('retries transient observation failures respecting retryAtMs and then settles', async () => {
        const events = createStablePluginEventsBroker();
        const controller = new AbortController();
        const header = createDeploymentReceiptHeaderV1({ state: 'running', revision: 1, settledAtMs: undefined });
        const serverId = 'home';
        let current = header;
        let observeCalls = 0;
        vi.setSystemTime(10_000);

        const waitPromise = waitForPlatformDeploymentReceiptForHost({
            serverId,
            events,
            statusIntervalMs: 1000,
            context: {
                signal: controller.signal,
                operationAcceptance: { operationId: header.actionOperationId, accept() {} },
            },
            initial: {
                ok: true,
                environmentId: header.environmentId,
                deploymentId: header.id,
                revision: 1,
                deploymentRevision: 1,
                state: 'running',
            },
        }, {
            readReceipt: async () => current,
            readEnvironmentRevision: async () => 6,
            observeReceipt: async () => {
                observeCalls += 1;
                if (observeCalls === 1) {
                    return {
                        ok: false,
                        errorCode: 'provider_request_failed',
                        error: 'rate_limited',
                        failureCause: { phase: 'dispatch', errorClass: 'HttpStatusError', errorCode: 'provider_request_failed', httpStatus: 429 },
                        details: { resetAtMs: Date.now() + 3500 },
                    };
                }
                current = createDeploymentReceiptHeaderV1({ ...header, state: 'succeeded', revision: 2, settledAtMs: Date.now() });
                return {
                    ok: true,
                    result: {
                        ok: true,
                        environmentId: header.environmentId,
                        revision: 1,
                        deploymentId: header.id,
                        deploymentRevision: 2,
                        state: 'succeeded',
                    },
                };
            },
        });

        try {
            await vi.advanceTimersByTimeAsync(1000);
            expect(observeCalls).toBe(1);

            // Must honor retryAtMs (3500ms) rather than retrying at statusIntervalMs (1000ms).
            await vi.advanceTimersByTimeAsync(3499);
            expect(observeCalls).toBe(1);

            await vi.advanceTimersByTimeAsync(1);
            expect(observeCalls).toBe(2);
            await expect(waitPromise).resolves.toMatchObject({
                ok: true,
                environmentId: header.environmentId,
                deploymentId: header.id,
                deploymentRevision: 2,
                revision: 6,
                state: 'succeeded',
            });
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            controller.abort();
            await waitPromise.catch(() => undefined);
        }
    });

    it('does not redundantly call observeReceipt when an enrolled trigger advances the receipt via receipt-invalidated', async () => {
        const events = createStablePluginEventsBroker();
        const controller = new AbortController();
        const header = createDeploymentReceiptHeaderV1({ state: 'running', revision: 1, settledAtMs: undefined });
        const serverId = 'home';
        let current = header;
        let observeCalls = 0;

        const waitPromise = waitForPlatformDeploymentReceiptForHost({
            serverId,
            events,
            statusIntervalMs: 1000,
            context: {
                signal: controller.signal,
                operationAcceptance: { operationId: header.actionOperationId, accept() {} },
            },
            initial: {
                ok: true,
                environmentId: header.environmentId,
                deploymentId: header.id,
                revision: 1,
                deploymentRevision: 1,
                state: 'running',
            },
        }, {
            readReceipt: async () => current,
            readEnvironmentRevision: async () => 7,
            observeReceipt: async () => {
                observeCalls += 1;
                return {
                    ok: true,
                    result: {
                        ok: true,
                        environmentId: header.environmentId,
                        revision: 1,
                        deploymentId: header.id,
                        deploymentRevision: current.revision,
                        state: current.state,
                    },
                };
            },
        });

        // Enrolled trigger advances non-terminal revision at t=500ms, resetting the idle timer.
        await vi.advanceTimersByTimeAsync(500);
        current = createDeploymentReceiptHeaderV1({ ...header, state: 'running', revision: 2, settledAtMs: undefined });
        const progressChange = buildDeploymentAccountChangeV1({
            environmentId: header.environmentId,
            deploymentId: header.id,
            revision: 2,
        });
        for (const event of await projectDeploymentReceiptInvalidationsForHost(
            { t: 'account-change', entityIds: [progressChange.entityId] },
            async () => serverId,
        )) {
            events.publishHostEventEnvelope(event);
        }

        // Advance past the original 1000ms mark (t=1100ms): still within 1000ms of the trigger's update.
        await vi.advanceTimersByTimeAsync(600);
        expect(observeCalls).toBe(0);

        // Enrolled trigger settles the receipt at t=1300ms.
        await vi.advanceTimersByTimeAsync(200);
        const settledChange = buildDeploymentAccountChangeV1({
            environmentId: header.environmentId,
            deploymentId: header.id,
            revision: 3,
        });
        const completion = buildDeploymentReceiptCompletionWakeV1(header.environmentId, header.id, {
            state: 'succeeded',
            revision: 3,
            occurredAt: 1300,
        });
        for (const event of await projectDeploymentReceiptInvalidationsForHost(
            { t: 'account-change', entityIds: [settledChange.entityId, completion] },
            async () => serverId,
        )) {
            events.publishHostEventEnvelope(event);
        }

        await expect(waitPromise).resolves.toMatchObject({
            ok: true,
            environmentId: header.environmentId,
            deploymentId: header.id,
            deploymentRevision: 3,
            revision: 7,
            state: 'succeeded',
        });
        expect(observeCalls).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('stops observation cleanly on abort with no lingering timer', async () => {
        const events = createStablePluginEventsBroker();
        const controller = new AbortController();
        const header = createDeploymentReceiptHeaderV1({ state: 'running', revision: 1, settledAtMs: undefined });
        const serverId = 'home';
        let observeCalls = 0;

        const waitPromise = waitForPlatformDeploymentReceiptForHost({
            serverId,
            events,
            statusIntervalMs: 1000,
            context: {
                signal: controller.signal,
                operationAcceptance: { operationId: header.actionOperationId, accept() {} },
            },
            initial: {
                ok: true,
                environmentId: header.environmentId,
                deploymentId: header.id,
                revision: 1,
                deploymentRevision: 1,
                state: 'running',
            },
        }, {
            readReceipt: async () => header,
            readEnvironmentRevision: async () => 8,
            observeReceipt: async () => {
                observeCalls += 1;
                return {
                    ok: true,
                    result: {
                        ok: true,
                        environmentId: header.environmentId,
                        revision: 1,
                        deploymentId: header.id,
                        deploymentRevision: 1,
                        state: 'running',
                    },
                };
            },
        });
        const settledRejection = waitPromise.catch(error => error);
        try {
            await vi.advanceTimersByTimeAsync(100);
            expect(vi.getTimerCount()).toBe(1);

            const abortReason = new Error('operation_cancelled');
            controller.abort(abortReason);
            expect(await settledRejection).toMatchObject({ name: 'AbortError' });
            expect(vi.getTimerCount()).toBe(0);

            await vi.advanceTimersByTimeAsync(5000);
            expect(observeCalls).toBe(0);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            controller.abort();
            await settledRejection;
        }
    });

    it('never calls observeReceipt across quiet running ticks when failureObserver is enrolled and settles on terminal invalidation', async () => {
        const events = createStablePluginEventsBroker();
        const controller = new AbortController();
        const header = createDeploymentReceiptHeaderV1({ state: 'running', revision: 1, settledAtMs: undefined });
        const serverId = 'home';
        let observeCalls = 0;

        const waitPromise = waitForPlatformDeploymentReceiptForHost({
            serverId,
            events,
            statusIntervalMs: 1000,
            failureObserver: { status: 'enrolled' },
            context: {
                signal: controller.signal,
                operationAcceptance: { operationId: header.actionOperationId, accept() {} },
            },
            initial: {
                ok: true,
                environmentId: header.environmentId,
                deploymentId: header.id,
                revision: 1,
                deploymentRevision: 1,
                state: 'running',
            },
        }, {
            readReceipt: async () => header,
            readEnvironmentRevision: async () => 9,
            observeReceipt: async () => {
                observeCalls += 1;
                return {
                    ok: true,
                    result: {
                        ok: true,
                        environmentId: header.environmentId,
                        revision: 1,
                        deploymentId: header.id,
                        deploymentRevision: 1,
                        state: 'running',
                    },
                };
            },
        });
        try {
            // Long quiet running deploy across 5 statusIntervalMs ticks with no receipt-invalidated events.
            await vi.advanceTimersByTimeAsync(5000);
            expect(observeCalls).toBe(0);
            expect(vi.getTimerCount()).toBe(0);

            const settledChange = buildDeploymentAccountChangeV1({
                environmentId: header.environmentId,
                deploymentId: header.id,
                revision: 2,
            });
            const completion = buildDeploymentReceiptCompletionWakeV1(header.environmentId, header.id, {
                state: 'succeeded',
                revision: 2,
                occurredAt: 5100,
            });
            for (const event of await projectDeploymentReceiptInvalidationsForHost(
                { t: 'account-change', entityIds: [settledChange.entityId, completion] },
                async () => serverId,
            )) {
                events.publishHostEventEnvelope(event);
            }

            await expect(waitPromise).resolves.toMatchObject({
                ok: true,
                environmentId: header.environmentId,
                deploymentId: header.id,
                deploymentRevision: 2,
                revision: 9,
                state: 'succeeded',
            });
            expect(observeCalls).toBe(0);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            controller.abort();
            await waitPromise.catch(() => undefined);
        }
    });

    it('arms autonomous observation and settles cleanly when failureObserver is unavailable', async () => {
        const events = createStablePluginEventsBroker();
        const controller = new AbortController();
        const header = createDeploymentReceiptHeaderV1({ state: 'running', revision: 1, settledAtMs: undefined });
        const serverId = 'home';
        let current = header;
        let observeCalls = 0;

        const waitPromise = waitForPlatformDeploymentReceiptForHost({
            serverId,
            events,
            statusIntervalMs: 1000,
            failureObserver: { status: 'unavailable' },
            context: {
                signal: controller.signal,
                operationAcceptance: { operationId: header.actionOperationId, accept() {} },
            },
            initial: {
                ok: true,
                environmentId: header.environmentId,
                deploymentId: header.id,
                revision: 1,
                deploymentRevision: 1,
                state: 'running',
            },
        }, {
            readReceipt: async () => current,
            readEnvironmentRevision: async () => 10,
            observeReceipt: async () => {
                observeCalls += 1;
                current = createDeploymentReceiptHeaderV1({ ...header, state: 'succeeded', revision: 2, settledAtMs: 1100 });
                return {
                    ok: true,
                    result: {
                        ok: true,
                        environmentId: header.environmentId,
                        revision: 1,
                        deploymentId: header.id,
                        deploymentRevision: 2,
                        state: 'succeeded',
                    },
                };
            },
        });
        try {
            await vi.advanceTimersByTimeAsync(1000);
            expect(observeCalls).toBe(1);
            await expect(waitPromise).resolves.toMatchObject({
                ok: true,
                environmentId: header.environmentId,
                deploymentId: header.id,
                deploymentRevision: 2,
                revision: 10,
                state: 'succeeded',
            });
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            controller.abort();
            await waitPromise.catch(() => undefined);
        }
    });

    it.each(['running', 'outcome_unknown'] as const)('settles the original %s deploy after a follower reads running and leaves', async state => {
        const events = createStablePluginEventsBroker();
        const controller = new AbortController();
        const header = createDeploymentReceiptHeaderV1({ state: 'running', revision: 1, settledAtMs: undefined });
        let receipt = header;
        let providerState: 'running' | 'succeeded' = 'running';
        const observeReceipt = vi.fn(async () => {
            if (providerState === 'succeeded') {
                receipt = createDeploymentReceiptHeaderV1({ ...receipt, state: 'succeeded', revision: receipt.revision + 1,
                    settledAtMs: Date.now() });
            }
            return { ok: true as const, result: { ok: true, environmentId: header.environmentId, revision: 11,
                deploymentId: header.id, deploymentRevision: receipt.revision, state: receipt.state },
                ...(receipt.state === 'outcome_unknown' ? { providerStillRunning: true as const } : {}) };
        });
        const waitPromise = waitForPlatformDeploymentReceiptForHost({
            serverId: 'home', events, statusIntervalMs: 1000,
            context: { signal: controller.signal, operationAcceptance: { operationId: header.actionOperationId, accept() {} } },
            initial: { ok: true, environmentId: header.environmentId, deploymentId: header.id,
                revision: 1, deploymentRevision: 1, state: 'running' },
        }, {
            readReceipt: async () => receipt,
            readEnvironmentRevision: async () => 11,
            observeReceipt,
        });
        const completed = vi.fn();
        void waitPromise.then(completed, () => undefined);
        try {
            await vi.advanceTimersByTimeAsync(200);
            await expect(observeReceipt()).resolves.toMatchObject({ result: { state: 'running' } });

            if (state === 'outcome_unknown') {
                const occurredAt = Date.now();
                receipt = createDeploymentReceiptHeaderV1({ ...header, state, revision: 2, settledAtMs: occurredAt });
                const change = buildDeploymentAccountChangeV1({
                    environmentId: header.environmentId, deploymentId: header.id, revision: 2,
                });
                const completion = buildDeploymentReceiptCompletionWakeV1(header.environmentId, header.id, {
                    state, revision: 2, occurredAt,
                });
                for (const event of await projectDeploymentReceiptInvalidationsForHost(
                    { t: 'account-change', entityIds: [change.entityId, completion] }, async () => 'home',
                )) events.publishHostEventEnvelope(event);
                await vi.advanceTimersByTimeAsync(1000);
                expect(completed).not.toHaveBeenCalled();
                expect(observeReceipt).toHaveBeenCalledTimes(2);
            }

            providerState = 'succeeded';
            await vi.advanceTimersByTimeAsync(1000);
            expect(completed).toHaveBeenCalledWith({
                ok: true, environmentId: header.environmentId, deploymentId: header.id,
                deploymentRevision: receipt.revision, revision: 11, state: 'succeeded',
            });
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            controller.abort();
            await waitPromise.catch(() => undefined);
        }
    });
});
