import { expect, it, vi } from 'vitest';
import { createWorkflowTriggerActions } from '@happier-dev/protocol/actions/executor/workflowTriggerActions';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';

import { createWorkflowAutomationDetailFixture } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';

import { projectMonitoringMetricChecks } from './monitoringMetricChecks';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

it('lists a persisted numeric View alert alongside source-only Views without treating them as checks', async () => {
    const triggerId = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
    const viewId = 'sales-view';
    function savedView(id: string, alert: boolean, enabled = true) {
        const { executionRecipe: _recipe, ...stored } = createWorkflowAutomationDetailFixture({
            id, revision: 1, triggerId,
        });
        return AutomationDefinitionDetailSchema.parse({
            ...stored, enabled, name: alert ? 'Sales floor' : 'Read the View', assignments: [],
            hostedDataViewArtifactId: viewId, observationOnly: {
                kind: 'observationOnly', templateVersion: 1,
                ...(alert ? { hostedDataViewAlert: {
                    condition: { kind: 'threshold', threshold: 25, direction: 'below', seasonality: 'none', cooldownMs: 900_000,
                        series: { kind: 'result', producer: { blockId: 'data-view', scope: { kind: 'current' } }, path: [] } },
                    destination: { connectionId: '38ab58f5-3db7-4e56-8e55-741a57e2cc16',
                        endpoint: { kind: 'direct', audience: 'direct', id: '12345' } },
                } } : {}),
            },
        });
    }
    const rows = new Map([
        ['sales-alert', savedView('sales-alert', true)],
        ['sales-read', savedView('sales-read', false)],
        ['stopped-alert', savedView('stopped-alert', true, false)],
    ]);
    const unexpected = () => { throw new Error('Unexpected boundary call'); };
    const actions = createWorkflowTriggerActions({
        automations: {
            list: unexpected, listDetails: async () => ({ automations: [...rows.values()], nextCursor: null }),
            get: async id => rows.get(id) ?? null,
            create: unexpected, reconcile: unexpected, delete: unexpected,
        },
        openContext: unexpected, sealContext: unexpected, newId: unexpected, resolveWorkflow: unexpected,
    });
    const { sets } = await actions.list({ scope: 'account_all' });
    const projected = projectMonitoringMetricChecks(sets);

    expect(projected).toMatchObject([{
        automationId: 'sales-alert', triggerId, name: 'Sales floor', projectId: null,
        sourceKind: 'data_view', destination: { kind: 'data_view', artifactId: viewId },
        lastValue: { kind: 'unavailable' }, unit: { kind: 'unavailable' },
        limits: { kind: 'available', value: [{ value: 25, direction: 'below' }] },
        lastReadingAt: null, state: { kind: 'unavailable' }, canChange: true, setUpBy: null,
        trigger: { kind: 'schedule' },
    }, {
        automationId: 'stopped-alert', triggerId, state: { kind: 'stopped' },
    }]);
});
