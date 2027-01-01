import { expect, it, vi } from 'vitest';
import { createWorkflowTriggerActions } from '@happier-dev/protocol/actions/executor/workflowTriggerActions';
import { AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';

import { createWorkflowAutomationDetailFixture } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';

import { findMonitoringMetricCheck, projectMonitoringMetricChecks } from './monitoringMetricChecks';
import { AT_ONCE, buildCheckMessage, buildHomeCheckWrite, buildViewCheckWrite, defaultCheckSchedule } from './viewCheck';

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

it('keeps the Computer and the private Home check for the same View as distinct rows', async () => {
    const artifactId = 'signups-view';
    const viewRef = { artifactId, revision: { headerVersion: 1, bodyVersion: 2 } };
    const when = defaultCheckSchedule('day');
    const rule = { side: 'below', limit: 50, care: AT_ONCE, when } as const;
    const machine = buildViewCheckWrite(
        { viewRef, granularity: 'day' },
        { ...rule, title: 'Orders per day', message: buildCheckMessage(value => value, 'Orders'), sendTo: [] }, 'machine-1',
    );
    const home = buildHomeCheckWrite(rule, viewRef);
    if (!machine.ready || !home.ready) throw new Error('Expected two valid checks');
    const triggerId = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
    const permission = { permissionId: '6aa2404e-74d6-423b-a1ec-c6418a4f391d', permissionDigest: 'A'.repeat(43) };
    const stored = createWorkflowAutomationDetailFixture({ id: 'signups', revision: 1, triggerId });
    const { executionRecipe: _recipe, ...definition } = stored;
    const privateCheck = AutomationDefinitionDetailSchema.parse({
        ...definition, name: 'Signups per day', assignments: [], hostedDataViewArtifactId: artifactId,
        triggers: stored.triggers?.map(trigger => ({ ...trigger, nextRunAt: 86_400_000 })),
        observationOnly: {
            kind: 'observationOnly', templateVersion: 1,
            brokerDelivery: { brokerId: 'broker', permission, input: { sealedOperand: { keyId: 'key', ciphertext: 'sealed' } } },
            brokerDeliveryReview: JSON.stringify({ t: 'plain', signature: 'signature', v: {
                automationId: 'signups', triggerId, artifactId, target: { dataViewId: 'view', revision: 1 },
                permission, receiptPublicKey: 'receipt', withdrawalSeed: 'seed', delivery: home.delivery,
            } }),
        },
    });
    const unexpected = () => { throw new Error('Unexpected boundary call'); };
    const actions = createWorkflowTriggerActions({
        automations: {
            list: unexpected, listDetails: async () => ({ automations: [privateCheck], nextCursor: null }),
            get: async () => privateCheck, create: unexpected, reconcile: unexpected, delete: unexpected,
        },
        openContext: unexpected, sealContext: unexpected, newId: unexpected, resolveWorkflow: unexpected,
    });
    const { sets: [set] } = await actions.list({ scope: 'account_all' });
    if (!set) throw new Error('Expected the Home trigger set');
    const rows = projectMonitoringMetricChecks([{
        automationId: 'orders', name: 'Orders per day', revision: 1, enabled: true, health: 'available', scopeSessionId: null,
        target: machine.write.target,
        triggers: set.triggers.map(trigger => ({ ...trigger, id: AutomationTriggerIdSchema.parse('357f3dfe-be93-439e-ac7f-823c52410253') })),
    }, set]);
    expect(rows).toMatchObject([
        { automationId: 'orders', name: 'Orders per day', limits: { kind: 'available', value: [{ value: 50 }] } },
        { automationId: 'signups', triggerId, name: 'Signups per day', looker: 'home', canChange: true, nextLookAt: 86_400_000,
            destination: { kind: 'data_view', artifactId }, limits: { kind: 'available', value: [{ value: 50, direction: 'below' }] } },
    ]);
    expect(new Set(rows.map(row => row.key)).size).toBe(2);
    // An encrypted Account's Home check is stored without a name: the stand-in words are not one.
    expect(projectMonitoringMetricChecks([{ ...set, name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1 }])).toMatchObject([{ name: null }]);
    expect(findMonitoringMetricCheck(rows, { automationId: 'signups', triggerId })).toBe(rows[1]);
    expect(findMonitoringMetricCheck(rows, { automationId: 'orders', triggerId })).toBeUndefined();

    if (!set.observationOnly) throw new Error('Expected the private observation');
    const sealed = { ...set, observationOnly: { ...set.observationOnly, brokerDeliveryReview: '{"t":"encrypted","c":"sealed"}' } };
    expect(projectMonitoringMetricChecks([sealed])).toEqual([]);
    expect(projectMonitoringMetricChecks([sealed], new Map([['signups', null]]))).toMatchObject([
        { automationId: 'signups', looker: 'home', limits: { kind: 'unavailable' }, lastValue: { kind: 'unavailable' } },
    ]);
    const pausedUntil = Date.now() + 60 * 60 * 1000;
    expect(projectMonitoringMetricChecks([{ ...set, triggers: set.triggers.map(trigger => ({ ...trigger, pausedUntil })) }]))
        .toMatchObject([{ state: { kind: 'paused', until: pausedUntil } }]);
    expect(projectMonitoringMetricChecks([{ ...set, triggers: set.triggers.map(trigger => ({ ...trigger, enabled: false })) }]))
        .toMatchObject([{ state: { kind: 'stopped' }, nextLookAt: null }]);
});
