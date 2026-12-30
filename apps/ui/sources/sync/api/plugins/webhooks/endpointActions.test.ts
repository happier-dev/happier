import { describe, expect, it, vi } from 'vitest';
import { createDeferred } from '@/dev/testkit';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';

import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createHomeDomainActionExecutorForScope } from '@/sync/api/home/homeDomainActions';
import { createFrontDoorUiActionExecutor } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import {
    createPluginWebhookAdministrationHttpClient,
    createPluginWebhookEndpointHttpActionExecutor,
} from './endpointActions';

describe('plugin webhook endpoint HTTP Action executor', () => {
    it('uses the canonical present-user path and validates the strict response', async () => {
        const request = vi.fn(async () => new Response(JSON.stringify({
            webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
            revision: 1,
            contribution: { pluginId: 'acme.github', localId: 'issues' },
            targetMaterialization: {
                machineId: 'machine-1',
                materializationId: 'materialization-1',
                pluginId: 'acme.github',
            },
            sourceInstanceId: 'source-1',
            routing: 'accountEndpoint',
            readiness: 'ready',
            publicUrl: 'https://server.example/v1/plugins/webhooks/opaque',
            createdAt: 1,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        const execute = createPluginWebhookEndpointHttpActionExecutor({ request: request as never });

        const result = await execute('plugin.webhook.endpoint.read', {
            webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        });

        expect(result).toMatchObject({ revision: 1, readiness: 'ready' });
        expect(request).toHaveBeenCalledWith(
            '/v1/plugins/webhooks/endpoints/read',
            expect.objectContaining({ method: 'POST' }),
            { includeAuth: true },
        );
    });

    it('rejects malformed success payloads instead of presenting partial endpoint state', async () => {
        const request = vi.fn(async () => new Response(JSON.stringify({ revision: 1 }), { status: 200 }));
        const execute = createPluginWebhookEndpointHttpActionExecutor({ request: request as never });

        await expect(execute('plugin.webhook.endpoint.read', {
            webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        })).rejects.toThrow();
    });
});

describe('plugin webhook Account administration HTTP client', () => {
    const deliveryOperations = [
        { method: 'replayDelivery', actionId: 'plugin.webhook.delivery.replay', path: '/v1/plugins/webhooks/deliveries/replay', kind: 'requeued' },
        { method: 'discardDelivery', actionId: 'plugin.webhook.delivery.discard', path: '/v1/plugins/webhooks/deliveries/discard', kind: 'discarded' },
    ] as const;

    function replayApprovalOverrides(operation: typeof deliveryOperations[number]): Partial<ActionExecutorDeps> {
        if (operation.method !== 'replayDelivery') return {};
        const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
            [operation.actionId]: { approvalRequiredSurfaces: ['ui'] },
        } });
        return { readActionsSettings: () => settings };
    }

    function deliveryFixture(overrides: Partial<ActionExecutorDeps> = {}) {
        const storedApprovals = new Map<string, ApprovalRequest>();
        const request = vi.fn(async (path: string) => Response.json({
            kind: path.endsWith('/replay') ? 'requeued' : 'discarded', revision: 4,
        }));
        // Only authenticated HTTP and Artifact persistence are substituted; the
        // Action registry, input/output admission, policy and replay stay real.
        const transport = createPluginWebhookEndpointHttpActionExecutor({ request: request as never });
        const settings = ActionsSettingsV1Schema.parse({ v: 1 });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            pluginWebhookAction: ({ actionId, input }) => transport(actionId as Parameters<typeof transport>[0], input),
            homeDomainAction: createHomeDomainActionExecutorForScope({
                serverId: 'webhook-home', accountId: 'webhook-account',
            }, undefined, undefined, { request, assertCurrent: () => {} }),
            readActionsSettings: () => settings,
            isApprovalExecutionOriginCurrent: async () => true,
            approvalsCreate: async ({ request: approval }) => {
                storedApprovals.set('delivery-approval', approval);
                return { artifactId: 'delivery-approval' };
            },
            approvalsGet: async ({ artifactId }) => storedApprovals.get(artifactId) ?? null,
            approvalsUpdate: async ({ artifactId, request: approval }) => {
                storedApprovals.set(artifactId, approval);
                return { ok: true };
            },
            ...overrides,
        }));
        const hostExecutor = {
            // The production host supplies the invocation identity; the pure
            // Protocol executor deliberately cannot mint caller provenance.
            execute: ((actionId, input, context) => executor.execute(actionId, input, {
                ...context, actionRequestId: 'delivery-request', authority: 'present_user', actionCaller: { kind: 'host' },
            })) satisfies typeof executor.execute,
        };
        const executeAction = createFrontDoorUiActionExecutor(hostExecutor, { serverId: 'webhook-home' });
        return {
            request, executor, storedApprovals,
            client: createPluginWebhookAdministrationHttpClient({ executeAction }),
        };
    }

    it('refuses webhook status at the shared policy boundary before making a Home request', async () => {
        const { client, request } = deliveryFixture({ isActionEnabled: () => false });
        await expect(client.readStatus({ pageSize: 50, deadLetterPageSize: 50 })).rejects.toThrow('action_disabled');
        expect(request).not.toHaveBeenCalled();
    });

    it('preserves a Home revision refusal through the Action executor', async () => {
        const { client, request } = deliveryFixture({ presentUserActionConfirmation: async () => true });
        request.mockResolvedValueOnce(Response.json({ error: 'idempotency_conflict' }, { status: 409 }));
        await expect(client.executeAction('plugin.webhook.endpoint.revoke', {
            webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
            expectedRevision: 3,
            idempotencyKey: 'fixture-key-0001',
        })).rejects.toMatchObject({ code: 'idempotency_conflict', failureCause: { errorCode: 'idempotency_conflict' } });
        expect(request).toHaveBeenCalledTimes(1);
    });

    it.each(deliveryOperations)('confirms $method in place before recording the accepted receipt once', async operation => {
        const entered = createDeferred<void>();
        const decision = createDeferred<boolean>();
        const { client, request, storedApprovals } = deliveryFixture({
            ...replayApprovalOverrides(operation),
            presentUserActionConfirmation: async () => {
                entered.resolve();
                return decision.promise;
            },
        });
        const pending = client[operation.method]({ deliveryId: 'delivery-1', expectedRevision: 3 });
        await expect(Promise.race([entered.promise.then(() => 'confirming'), pending])).resolves.toBe('confirming');
        expect(request).not.toHaveBeenCalled();
        expect(storedApprovals.size).toBe(0);
        decision.resolve(true);
        await expect(pending).resolves.toEqual({ kind: operation.kind, revision: 4 });
        expect(request).toHaveBeenCalledWith(operation.path, expect.objectContaining({
            method: 'POST', body: JSON.stringify({ deliveryId: 'delivery-1', expectedRevision: 3 }),
        }), { includeAuth: true });
        expect(request).toHaveBeenCalledTimes(1);
        expect(storedApprovals.size).toBe(0);
    });

    it.each(deliveryOperations)('refuses $method at the shared policy boundary without a transport effect', async operation => {
        const { client, request } = deliveryFixture({ isActionEnabled: () => false });
        await expect(client[operation.method]({ deliveryId: 'delivery-1', expectedRevision: 3 }))
            .rejects.toThrow('action_disabled');
        expect(request).not.toHaveBeenCalled();
    });

    it.each(deliveryOperations)('keeps $method unexecuted when the present user cancels confirmation', async operation => {
        const { client, request, storedApprovals } = deliveryFixture({
            ...replayApprovalOverrides(operation),
            presentUserActionConfirmation: async () => false,
        });
        await expect(client[operation.method]({ deliveryId: 'delivery-1', expectedRevision: 3 }))
            .rejects.toMatchObject({ code: 'approval_canceled' });
        expect(storedApprovals.size).toBe(0);
        expect(request).not.toHaveBeenCalled();
    });

    it.each(deliveryOperations)('returns the exact $method receipt when the user waives approval', async operation => {
        const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
            [operation.actionId]: ['ui'],
        } });
        const { client, request } = deliveryFixture({ readActionsSettings: () => settings });
        await expect(client[operation.method]({ deliveryId: 'delivery-1', expectedRevision: 3 }))
            .resolves.toEqual({ kind: operation.kind, revision: 4 });
        expect(request).toHaveBeenCalledTimes(1);
    });

    it.each(deliveryOperations)('does not retry $method when the delivery effect loses its response', async operation => {
        const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
            [operation.actionId]: ['ui'],
        } });
        const { client, request } = deliveryFixture({ readActionsSettings: () => settings });
        let deliveryChanged = false;
        request.mockImplementationOnce(async () => {
            deliveryChanged = true;
            throw new Error('response_lost');
        });
        await expect(client[operation.method]({ deliveryId: 'delivery-1', expectedRevision: 3 })).rejects.toThrow();
        expect(deliveryChanged).toBe(true);
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('reads the strict bounded status projection through the Home Action', async () => {
        const { client, request } = deliveryFixture();
        request.mockResolvedValueOnce(Response.json({
            endpoints: [{
                webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
                revision: 1,
                contribution: { pluginId: 'acme.github', localId: 'issues' },
                targetMaterialization: {
                    machineId: 'machine-1',
                    materializationId: 'materialization-1',
                    pluginId: 'acme.github',
                },
                sourceInstanceId: 'source-1',
                routing: 'accountEndpoint',
                readiness: 'ready',
                targetStatus: 'current',
                createdAt: 1,
                queue: { queued: 1, retrying: 0, claimed: 0, deadLetter: 0, oldestPendingAtMs: 1 },
            }],
            nextEndpointCursor: null,
            deadLetters: [],
        }));

        await expect(client.readStatus({ pageSize: 50, deadLetterPageSize: 50 }))
            .resolves.toMatchObject({ endpoints: [{ readiness: 'ready' }] });
        expect(request).toHaveBeenCalledWith(
            '/v1/plugins/webhooks/status',
            expect.objectContaining({ method: 'POST' }),
            expect.objectContaining({ recoveryRead: 'unbounded' }),
        );
    });

    it('rejects status responses that leak a raw delivery payload', async () => {
        const { client, request } = deliveryFixture();
        request.mockResolvedValueOnce(Response.json({
            endpoints: [],
            nextEndpointCursor: null,
            deadLetters: [],
            rawBody: '{}',
        }));

        await expect(client.readStatus({ pageSize: 50, deadLetterPageSize: 50 })).rejects.toThrow();
    });
});
