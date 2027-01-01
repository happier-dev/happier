import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/invocation';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentsListActionInputV1Schema } from '@happier-dev/protocol/plugins/availability';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { decideWorkflowMetricAlertObservation, evaluateWorkflowMetricSeries } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import type { WorkflowMetricSeriesV1 } from '@happier-dev/protocol/workflows/workflowMetricSeriesV1';
import type { WorkflowCondition } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { act } from '@/dev/testkit/hooks/renderHook';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { WorkflowAccountLifetimeProvider } = await import('../workflowAccountScope');
const { useCheckPreview } = await import('../checks/useCheckPreview');
const { WorkflowInspector } = await import('./WorkflowInspector');
const { WorkflowBacktestPreview } = await import('./WorkflowAnomalyBacktest');
const { t } = await import('@/text');

afterEach(async () => { standardCleanup(); await account.reset(); });

it('says it is checking while a check the person pressed runs', async () => {
    await account.restore({ accountId: 'check-requester', currentAccount: true, serverIdentityId: 'srv_check_now' });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const screen = await renderScreen(<WorkflowBacktestPreview testID="alert" conditionKind="threshold" accountLifetime={lifetime}
        resolveInput={() => new Promise(() => {})} />);
    await screen.pressByTestIdAsync('alert-check-now');
    expect(screen.getTextContent()).toContain(t('updates.row.checking'));
    expect(screen.getTextContent()).not.toContain(t('workflows.condition.anomalyBacktestLoading'));
});

it.each([
    { source: 'Analytics', policy: { kind: 'anomaly', robustScoreThreshold: 3, minAbsoluteChange: 5, minPercentChange: 10 } },
    { source: 'Analytics', policy: { kind: 'percent_change', direction: 'increase', percentThreshold: 45, minAbsoluteChange: 5, minPercentChange: 10 } },
    { source: 'Analytics', policy: { kind: 'threshold', direction: 'above', threshold: 50 } },
    { source: 'selected reader', policy: { kind: 'threshold', direction: 'above', threshold: 50 } },
] as const)('backtests $policy.kind from the Workflow editor using $source', async ({ policy, source: sourceKind }) => {
    const action = WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1;
    const machineId = 'editor-series-machine';
    const occurrenceId = 'editor-series-occurrence';
    const viewRef = { artifactId: 'view-1', revision: { headerVersion: 1, bodyVersion: 2 } };
    const day = 86_400_000;
    const today = Math.floor(Date.now() / day) * day;
    const periods = Array.from({ length: 36 }, (_, index) => ({
        period: { from: today - (36 - index) * day, to: today - (35 - index) * day },
        value: index === 35 ? 100 : 10,
    }));
    const series: WorkflowMetricSeriesV1 = { periods, missingPeriods: [], provenance: { queryRef: { rowId: 'query-1' }, completeness: { complete: true } } };
    const projectedAction = PluginProjectedActionV2Schema.parse({
        id: action.localId, pluginId: action.pluginId, occurrenceId, title: 'Read series',
        scopes: ['global'], surfaces: ['ui', 'plugin'], execution: { target: 'daemon' }, dangerLevel: 'safe', available: true,
    });
    const inputs = { depot: 'east' };
    const binding = { action, inputs, measure: 'orders', unit: 'count', subject: 'east', granularity: 'day', rangeInput: 'range' };
    const selected = sourceKind === 'selected reader';
    const executeSeries = vi.fn((request: unknown) => {
        if (!selected) return series;
        const input = ActionInvokeInputSchema.parse(request).input as { range: { from: number; to: number } };
        return { kind: 'series', measure: binding.measure, unit: binding.unit, subject: binding.subject, period: input.range, series };
    });
    rpc.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, () => ({
        protocolVersion: 1, projection: { v: 2, generation: 1, actionsById: {
            [buildQualifiedPluginContributionKey(action)]: projectedAction,
        } },
    }));
    const availability = PluginAvailabilityActionHttpPathsV1;
    await account.restore({ accountId: 'editor-requester', currentAccount: true, serverIdentityId: 'srv_editor_backtest', httpAnswers: {
        [`POST ${availability['account.plugins.availability.materializations.read']}`]: {
            body: { availabilityCursor: 1, snapshots: [], inventoryComplete: true, releases: [] },
        },
        [`POST ${availability['account.plugins.availability.intents.list']}`]: {
            select: body => {
                const { pluginIds, knownPluginIds } = PluginAvailabilityIntentsListActionInputV1Schema.parse(body);
                return { body: { availabilityCursor: 1, pluginIds: [], failedPluginIds: [],
                    intentReads: (pluginIds ?? knownPluginIds ?? []).map(pluginId => ({ pluginId, response: {
                        availabilityCursor: 1, hostingCapability: { enabled: false }, intent: null, release: null,
                        uiArtifacts: [], packageAssets: [],
                    } })),
                } };
            },
        },
    } });
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const boundary = await answerExternalActionAccountForHome(account.home, lifetime.scope.serverId, {
        actionId: 'action.invoke', machineId, tokenEpoch: 0, execute: executeSeries,
    });
    await account.publishMachines(lifetime.scope.serverId, [createMachineFixture({ id: machineId, activeAt: Date.now(),
        access: boundary.machine.access, installationId: boundary.machine.installationId,
        installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
    })]);

    const condition = {
        ...policy, series: { kind: 'result', producer: { blockId: 'series', scope: { kind: 'current' } }, path: selected ? ['source'] : [] },
        seasonality: 'none', cooldownMs: 0,
    } satisfies WorkflowCondition;
    const draft = buildWorkflowEditorDraftFromDefinition({
        draftId: 'backtest', name: 'Metric alert', definition: createWorkflowDefinitionFixture({ blocks: [{
            kind: 'action', id: 'series',
            ...(selected ? { actionId: WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, input: {
                source: { kind: 'literal', value: binding },
                previewTo: { kind: 'literal', value: today },
                seasonality: { kind: 'literal', value: 'none' },
                kind: { kind: 'literal', value: 'threshold' },
                direction: { kind: 'literal', value: 'above' },
                threshold: { kind: 'literal', value: 50 },
            } } : { actionId: formatQualifiedPluginActionId(action), input: {
                viewRef: { kind: 'literal', value: viewRef },
                range: { kind: 'metric_series_range', granularity: 'day', seasonality: 'none', previewDays: 30 },
            } }),
        }, { kind: 'action', id: 'notice', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID,
            input: { message: { kind: 'literal', value: 'Metric alert' } }, onlyWhen: condition }] }),
    });
    const screen = await renderScreen(<WorkflowAccountLifetimeProvider value={lifetime}>
        <WorkflowInspector subject={{ kind: 'block', blockId: 'notice' }} presentation="pane" draft={draft} onChange={() => {}}
            place={{ target: { machineId, directory: '/repo' }, machineName: 'Series' }} testIDPrefix="inspector" />
    </WorkflowAccountLifetimeProvider>);
    await screen.pressByTestIdAsync('inspector-only-when');
    expect(executeSeries).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('inspector-condition-preview-anomaly');
    await vi.waitFor(() => {
        const outcome = screen.root.findAll(node => typeof node.props.children === 'string'
            && /anomalies across|matching changes across|Backtest unavailable|Couldn’t run the backtest/.test(node.props.children)).map(node => node.props.children);
        expect(outcome).toContainEqual(expect.stringMatching(policy.kind === 'anomaly'
            ? /1 anomalies across \d+ evaluated periods/ : /1 matching changes across \d+ evaluated periods/));
    });
    expect(executeSeries).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action,
        input: { ...(selected ? inputs : { viewRef }), range: { from: expect.any(Number), to: expect.any(Number) } },
    }), expect.objectContaining({ target: { kind: 'machine', machineId } }));

    if (selected) {
        const source = { kind: 'qualified', binding: { ...binding, granularity: 'day' }, machineId } as const;
        const preview = await renderHook<ReturnType<typeof useCheckPreview>, ServerAccountScopeLifetime | null>(
            scope => useCheckPreview(source, scope),
            { initialProps: lifetime },
        );
        await vi.waitFor(() => expect(preview.getCurrent().read.kind).toBe('ready'));
        const cleared = { kind: 'loading', source: null, machineId: null };
        expect((await preview.rerender(null)).read).toMatchObject(cleared);
        await preview.rerender(lifetime);
        await vi.waitFor(() => expect(preview.getCurrent().read.kind).toBe('ready'));
        await act(async () => { retireActiveServerAccountScopeLifetime(); });
        expect(preview.getCurrent().read).toMatchObject(cleared);
        return;
    }

    const checkScreen = await renderScreen(<WorkflowBacktestPreview testID="hosted-alert" conditionKind={policy.kind} accountLifetime={lifetime}
        resolveInput={async () => {
            const target = { viewRef, machineId, granularity: 'day', seasonality: 'none' } as const;
            if (policy.kind === 'threshold') return { ...target, ...policy };
            return { ...target, minAbsoluteChange: 5, minPercentChange: 10, ...(policy.kind === 'percent_change'
                ? policy : { robustScoreThreshold: policy.robustScoreThreshold }) };
        }} />);
    const scenarios = [
        {
            source: { ...series, incompleteCurrentPeriod: { from: today, to: today + day } },
            delivery: 'deliver',
            message: 'workflows.bi.scheduledCheckMatch' as const,
        },
        {
            source: { ...series,
                periods: periods.map(({ period, value }) => ({ period: { from: period.from - day, to: period.to - day }, value })),
                missingPeriods: [{ from: today - day, to: today }],
            },
            delivery: 'skip',
            message: 'workflows.bi.hostedResultUnavailable' as const,
        },
    ];
    for (const { source, delivery, message } of scenarios) {
        expect(decideWorkflowMetricAlertObservation({
            ...evaluateWorkflowMetricSeries(source, condition), condition, prior: null, now: Date.now(),
        }).kind).toBe(delivery);

        executeSeries.mockReturnValue(source);
        await checkScreen.pressByTestIdAsync('hosted-alert-check-now');
        await vi.waitFor(() => expect(checkScreen.getTextContent()).toContain(t(message)));
    }
});
