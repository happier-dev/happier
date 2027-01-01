import { describe, expect, it } from 'vitest';
import { executeWorkflowAnomalyBacktestV1 } from '@happier-dev/protocol/workflows/workflowAnomalyBacktestV1';
import { DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { type ActionsService } from '@happier-dev/plugin-sdk/actions';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';

import { bindProductAnalyticsReadingV1 } from '@happier-dev/database-protocol/v1';
import { plugin } from './manifest.js';

describe('the selected Analytics series in a check preview', () => {
    it('re-reads the selected deployment, event and measure for the requested period without saving a Data View', async () => {
        const day = 86_400_000;
        const previewTo = Math.floor(Date.now() / day) * day;
        const binding = bindProductAnalyticsReadingV1({
            source: { kind: 'product-analytics', query: { operation: 'trend', input: {
                serverId: 'home', environmentId: 'checkout-production', since: previewTo - 2 * day,
                until: previewTo - day, bucketMs: day, event: 'checkout_started',
            } } },
            presentation: { kind: 'chart', measure: 'uniqueActors' },
        });
        expect(binding).not.toBeNull();
        if (!binding) throw new Error('Expected the selected Analytics chart to offer a reading');
        const unused = (): never => { throw new Error('Unexercised Actions service boundary'); };
        const execute = async (action: string, input: unknown): Promise<unknown> => {
            expect(action).toBe(DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1);
            expect(input).toMatchObject({ operation: 'trend', input: {
                environmentId: 'checkout-production', serverId: 'home', event: 'checkout_started',
                until: previewTo, bucketMs: day,
            } });
            return { ok: true, result: { totalEvents: 90, uniqueActors: 12, buckets: [
                { at: previewTo - 2 * day, events: 37, uniqueActors: 2 },
                { at: previewTo - day, events: 53, uniqueActors: 10 },
            ] } };
        };
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
        try {
            const result = await executeWorkflowAnomalyBacktestV1({
                source: binding, previewTo,
                kind: 'threshold', direction: 'above', threshold: 5, consecutiveReadings: 1, seasonality: 'none',
            }, async ({ action, input }) => {
                if (input === undefined) throw new Error('Expected the Analytics reading invocation to bind its input');
                return { ok: true, result: await kit.invokeAction(action.localId, input, {
                    requesterAccount: { accountId: 'checkout-operator' },
                    services: { actions: {
                        execute: execute as ActionsService['execute'],
                        observe: unused, executeAdmittedTargetedOperation: unused, observeAdmittedTargetedOperation: unused,
                        executeWithExecutionOrigin: unused, executeAdmittedTargetedOperationWithExecutionOrigin: unused,
                    } },
                }) };
            });
            expect(result).toMatchObject({ ok: true, result: {
                kind: 'available', reading: { measure: 'uniqueActors', unit: 'count', subject: 'checkout-production' },
                source: { periods: [
                    { period: { from: previewTo - 2 * day, to: previewTo - day }, value: 2 },
                    { period: { from: previewTo - day, to: previewTo }, value: 10 },
                ] },
                points: [
                    { period: { from: previewTo - 2 * day, to: previewTo - day }, evaluation: { kind: 'normal' } },
                    { period: { from: previewTo - day, to: previewTo }, evaluation: { kind: 'anomaly' }, notice: 'breach' },
                ],
            } });
        } finally {
            await kit.dispose();
        }
    });
});
