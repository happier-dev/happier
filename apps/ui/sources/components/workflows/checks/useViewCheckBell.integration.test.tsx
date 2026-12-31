import { WORKFLOW_TRIGGER_LIST_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_WIDGET_ID } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import type { WidgetInstanceV1 } from '@happier-dev/protocol/widgets/widgetInstanceV1';
import { WorkflowRunReadingsRequestV1Schema, WorkflowRunReadingsResultV1Schema } from '@happier-dev/protocol/workflows/workflowRunReadingsV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { afterEach, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createWorkflowAutomationDetailFixture, createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';

const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const account = createProviderSettingsAccountHarness();
afterEach(async () => {
    router.spies.push.mockClear();
    await account.reset();
});

it.each(['listed review', 'retained reading'] as const)('opens the exact Home check from its saved View using the %s', async proof => {
    const artifactId = 'daily-signups-view';
    const automationId = 'signups-check';
    const viewRef = { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } };
    const triggerId = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
    const { buildHomeCheckWrite, defaultCheckSchedule, AT_ONCE } = await import('./viewCheck');
    const write = buildHomeCheckWrite({ side: 'below', limit: 50, care: AT_ONCE, when: defaultCheckSchedule('day') }, viewRef);
    if (!write.ready) throw new Error('Expected a valid Home check');
    const permission = { permissionId: '6aa2404e-74d6-423b-a1ec-c6418a4f391d', permissionDigest: 'A'.repeat(43) };
    const stored = createWorkflowAutomationDetailFixture({ id: automationId, revision: 1, triggerId });
    const { executionRecipe: _recipe, ...definition } = stored;
    const home = createWorkflowAutomationHttpBoundary();
    home.rows.set(automationId, AutomationDefinitionDetailSchema.parse({ ...definition, assignments: [], hostedDataViewArtifactId: artifactId,
        observationOnly: {
            kind: 'observationOnly', templateVersion: 1,
            brokerDelivery: { brokerId: 'broker', permission, input: { sealedOperand: { keyId: 'key', ciphertext: 'sealed' } } },
            ...(proof === 'listed review' ? { brokerDeliveryReview: JSON.stringify({ t: 'plain', signature: 'signature', v: {
                automationId, triggerId, artifactId, target: { dataViewId: 'remote-view', revision: 1 },
                permission, receiptPublicKey: 'receipt', withdrawalSeed: 'seed', delivery: write.delivery,
            } }) } : {}),
        },
    }));
    const features = createRootLayoutFeaturesResponse();
    tryWriteServerEnabledBitInPlace(features, 'workflows', true);
    tryWriteServerEnabledBitInPlace(features, 'automations', true);
    await account.restore({
        accountId: 'owner-account', currentAccount: true, serverIdentityId: `srv_${'f'.repeat(32)}`,
        features, waivedActions: [WORKFLOW_TRIGGER_LIST_ACTION_ID],
        httpAnswers: {
            'POST /v3/automations/query': { select: async (_body, request) => {
                const response = await home.handle(new URL(request.url), request.init);
                if (!response) throw new Error('Expected the Home Automation census');
                return { status: response.status, body: await response.json() };
            } },
            ...(proof === 'retained reading' ? { [`POST ${WORKFLOW_RUN_STORAGE_HTTP_PATH}`]: { select: raw => {
                const request = WorkflowRunReadingsRequestV1Schema.parse(raw);
                return { body: WorkflowRunReadingsResultV1Schema.parse({ readingsByTriggerId: request.triggerIds.some(id => id === triggerId) ? {
                    [triggerId]: [{ runId: 'first-signups-look', reading: { at: 15, outcome: 'crossed', value: 40, limits: [50] } }],
                } : {} }) };
            } } } : {}),
        },
    });
    const instance = { v: 1, id: 'signups-widget', definition: { kind: 'installed', surface: {
        pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_WIDGET_ID,
    } }, bindings: { artifactId: { kind: 'value', value: artifactId } } } satisfies WidgetInstanceV1;
    const { useViewCheckBell } = await import('./useViewCheckBell');
    const bell = await renderHook(() => useViewCheckBell(instance, 'Signups', true));
    try {
        await vi.waitFor(() => expect(bell.getCurrent()?.active).toBe(true));
        bell.getCurrent()?.onPress();
        await vi.waitFor(() => expect(router.spies.push).toHaveBeenCalledWith(`/monitoring/check?automation=${automationId}&trigger=${triggerId}`));
    } finally { await bell.unmount(); }
});
