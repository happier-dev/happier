import * as React from 'react';
import { AnalyticsViewSourceEstimateV1Schema, DatabaseStatementReadSavedQueryInputV1Schema } from '@happier-dev/database-protocol/v1';
import { DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import {
    REPORTS_BOARD_DIGEST_ACTION_ID_V1,
    ReportsBoardDigestEstimateResultV1Schema,
    ReportsBoardDigestInputV1Schema,
    type ReportsBoardDigestEstimateResultV1,
    type ReportsBoardDigestInputV1,
} from '@happier-dev/protocol/reports/reportDigestActionV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import { deriveLatestCompleteMetricPeriod, deriveMetricSeriesRange, metricPeriodAlignment } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { listWorkflowMetricSeriesSeasonalities, readWorkflowPaidWorkAction } from '@happier-dev/protocol/workflows/workflowPaidWorkActionV1';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import type { WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { formatUsageCost } from '@/utils/format/usageNumbers';
import { t } from '@/text';

import type { WorkflowEditorReadable } from '../editor/workflowEditorDraftStore';
import { useWorkflowFlowChildren } from '../flow/useWorkflowFlowChildren';
import { resolveWorkflowProblemPresentation } from '../presentation/workflowProblemPresentation';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';

type ScheduledEstimate = ReportsBoardDigestEstimateResultV1['estimate'] | Readonly<{ kind: 'refused'; reason: string }>;
type EstimateRequest = (lifetime: ServerAccountScopeLifetime, signal: AbortSignal) => Promise<ScheduledEstimate>;

function readCostEstimate(cost: Readonly<{ estimatedUsd?: number; estimatedBytesAccuracy?: string }> | undefined): ScheduledEstimate {
    if (cost === undefined) return { kind: 'free' };
    if (cost.estimatedUsd === undefined) return { kind: 'unavailable' };
    return { kind: cost.estimatedBytesAccuracy === 'upper_bound' ? 'upper_bound' : 'amount', amountUsd: cost.estimatedUsd };
}

/** A View returns its estimate directly. A saved query returns the cost of a read that did not run. */
function parseEstimateResult(value: unknown): ScheduledEstimate {
    const view = AnalyticsViewSourceEstimateV1Schema.safeParse(value);
    if (view.success) return readCostEstimate(view.data.cost);
    const result = DatabaseOperationResultV1Schema.parse(value);
    if (!result.ok) return { kind: 'refused', reason: 'reason' in result && typeof result.reason === 'string' && result.reason ? result.reason : result.code };
    return result.operation === 'statement.run' ? readCostEstimate(result.cost) : { kind: 'unavailable' };
}

/** Both Board and Workflow scheduling use the Board digest Action's source-only quote. */
export async function estimateScheduledBoardDigest(
    selection: Pick<ReportsBoardDigestInputV1, 'boardId' | 'widgets'>,
    machineId: string,
    accountLifetime: ServerAccountScopeLifetime,
    signal: AbortSignal,
): Promise<ReportsBoardDigestEstimateResultV1['estimate']> {
    const result = await callWorkflowAction({
        actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1,
        input: { ...selection, machineId, pricing: { kind: 'estimate' } },
        parseResult: value => ReportsBoardDigestEstimateResultV1Schema.parse(value),
        context: { surface: 'ui', authority: 'present_user', externalActionTarget: { kind: 'machine', machineId } },
        accountLifetime,
        signal,
    });
    return result.estimate;
}

function formatEstimate(estimate: ScheduledEstimate): string {
    switch (estimate.kind) {
        case 'free': return t('workflows.triggers.editor.queryEstimateFree');
        case 'unavailable': return t('workflows.triggers.editor.queryEstimateUnavailable');
        case 'refused': return estimate.reason;
        case 'upper_bound':
        case 'amount': return t(estimate.kind === 'upper_bound'
            ? 'workflows.triggers.editor.queryEstimateUpperBound' : 'workflows.triggers.editor.queryEstimateAmount',
        { amount: formatUsageCost(estimate.amountUsd, 'USD') });
    }
}
const subscribeToNoDefinition = () => () => {};

type EstimateDefinition = Parameters<typeof workflowDefinitionInvocationBlocksV1>[0];

function readScheduledQueryEstimates(definition: EstimateDefinition, sourceKey: string | null, machineId: string | null) {
    const blocks = workflowDefinitionInvocationBlocksV1(definition);
    return walkWorkflowBlocks(blocks).flatMap(block => {
        if (block.kind !== 'action') return [];
        const metricSeriesLookbackMs: number[] = [];
        const fields = Object.entries(block.input).map(([field, binding]) => {
            if (binding.kind !== 'metric_series_range') return [field, binding.kind === 'literal' ? binding.value : undefined] as const;
            const now = Date.now();
            const range = binding.seasonality === undefined
                ? deriveLatestCompleteMetricPeriod(now, binding.granularity)
                : deriveMetricSeriesRange(now, binding.granularity, binding.seasonality,
                    ...listWorkflowMetricSeriesSeasonalities(blocks, block.id));
            const { floor } = metricPeriodAlignment(binding.granularity);
            metricSeriesLookbackMs.push(floor(range.to) - range.from);
            return [field, range] as const;
        });
        const paid = readWorkflowPaidWorkAction(block.actionId, Object.fromEntries(fields));
        if (!paid || paid.kind === 'unresolved') return [];
        const row = { id: sourceKey === null ? block.id : JSON.stringify([sourceKey, block.id]),
            authored: block.input, actionId: block.actionId, name: block.name, metricSeriesLookbackMs };
        if (!isRecord(paid.input)) return [{ ...row, estimate: undefined }];
        if (paid.kind === 'board') {
            const { boardId, widgets } = paid.input;
            const source = ReportsBoardDigestInputV1Schema.safeParse({ boardId, widgets });
            // An unbound selection means all widgets. A runtime-bound selection is still unknown.
            const knownWidgets = widgets !== undefined || !('widgets' in block.input);
            const estimate: EstimateRequest | undefined = machineId && source.success && knownWidgets
                ? (lifetime, signal) => estimateScheduledBoardDigest(source.data, machineId, lifetime, signal) : undefined;
            return [{ ...row, estimate }];
        }
        if (paid.kind === 'statement' && !('savedQuery' in paid.input)) return [];
        const input = paid.input;
        const known = fields.every(([, value]) => value !== undefined) && (paid.kind !== 'statement'
            || !paid.input.subscriptionId && DatabaseStatementReadSavedQueryInputV1Schema.safeParse(paid.input).success);
        const action = parseQualifiedPluginActionId(paid.targetId);
        const estimate: EstimateRequest | undefined = machineId && known && action
            ? (accountLifetime, signal) => callWorkflowAction({
                actionId: ACTION_INVOKE_ACTION_ID_V1,
                input: { action, input: { ...input, pricing: { kind: 'estimate' } } },
                parseResult: parseEstimateResult,
                context: { surface: 'ui', authority: 'present_user', externalActionTarget: { kind: 'machine', machineId } },
                accountLifetime,
                signal,
            }) : undefined;
        return [{ ...row, estimate }];
    });
}

export function ScheduledQueryEstimateRows(props: Readonly<{
    testIDPrefix: string;
    definition?: EstimateDefinition;
    definitionSource?: WorkflowEditorReadable<EstimateDefinition | undefined>;
    machineId: string | null;
    accountLifetime?: ServerAccountScopeLifetime | null;
    /** The checkout of a repository file. */
    repositoryProject?: WorkflowAuthoringTarget | null;
    /** The surface already says, above these rows, which called file can't start. */
    childProblemSaid?: boolean;
}>) {
    const readDefinition = () => props.definitionSource?.get() ?? props.definition;
    const definition = React.useSyncExternalStore(
        props.definitionSource?.subscribe ?? subscribeToNoDefinition, readDefinition, readDefinition);
    const boundLifetime = useWorkflowAccountLifetime(props.accountLifetime);
    const activeLifetime = useActiveServerAccountScopeLifetime(boundLifetime === undefined);
    const accountLifetime = boundLifetime === undefined ? activeLifetime : boundLifetime;
    const { children, problem, retry } = useWorkflowFlowChildren(definition ?? null, definition !== undefined, accountLifetime, props.repositoryProject);
    const childReadFailed = problem !== null;
    const rows = React.useMemo(() => definition ? [
        ...readScheduledQueryEstimates(definition, null, props.machineId),
        ...(childReadFailed ? [] : Object.entries(children).flatMap(([sourceKey, child]) => readScheduledQueryEstimates(child, sourceKey, props.machineId))),
    ] : [], [childReadFailed, children, definition, props.machineId]);
    const saidProblem = props.childProblemSaid ? null : problem;
    if (rows.length === 0 && saidProblem === null) return null;
    return (
        <ItemGroup header="none" surface="none">
            {rows.map(row => <ScheduledQueryEstimateRow key={JSON.stringify([row.id, row.actionId, props.machineId, row.authored, row.metricSeriesLookbackMs])}
                testID={`${props.testIDPrefix}-trigger-query-estimate${rows.length === 1 ? '' : ':' + row.id}`}
                name={row.name} accountLifetime={accountLifetime} estimate={row.estimate} />)}
            {saidProblem === null ? null : <Item
                testID={`${props.testIDPrefix}-trigger-query-estimate-child-error`} mode="info"
                title={saidProblem.message} titleLines={0} accessibilityRole="alert" webRole="alert"
                rightElement={<RoundButton size="small" onPress={retry} title={t('common.retry')}
                    testID={`${props.testIDPrefix}-trigger-query-estimate-child-retry`} />} />}
        </ItemGroup>
    );
}

export function ScheduledQueryEstimateRow(props: Readonly<{
    testID: string;
    name?: string;
    accountLifetime: ServerAccountScopeLifetime | null;
    estimate?: EstimateRequest;
}>) {
    const { accountLifetime, estimate } = props;
    const request = React.useRef<AbortController | null>(null);
    const [status, setStatus] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime;
        value: 'loading' | string;
    }> | null>(null);
    React.useEffect(() => () => request.current?.abort(), [accountLifetime]);

    const canEstimate = Boolean(accountLifetime && estimate);
    const currentValue = status?.lifetime === accountLifetime ? status?.value : undefined;
    const requestEstimate = async () => {
        if (!accountLifetime?.isCurrent() || !estimate || request.current) return;
        const controller = new AbortController();
        request.current = controller;
        const retirement = accountLifetime.onRetire(() => controller.abort());
        setStatus({ lifetime: accountLifetime, value: 'loading' });
        try {
            const result = await estimate(accountLifetime, controller.signal);
            if (controller.signal.aborted) return;
            setStatus({ lifetime: accountLifetime, value: formatEstimate(result) });
        } catch (error) {
            if (!controller.signal.aborted) {
                setStatus({ lifetime: accountLifetime, value: resolveWorkflowProblemPresentation(error).message });
            }
        } finally {
            retirement.dispose();
            if (request.current === controller) request.current = null;
        }
    };
    return (
        <Item testID={props.testID} title={props.name
            ? t('workflows.triggers.editor.queryEstimateNamed', { name: props.name })
            : t('workflows.triggers.editor.queryEstimate')}
            subtitle={!canEstimate ? t('workflows.triggers.editor.queryEstimateUnavailable')
                : currentValue === 'loading' ? undefined : currentValue}
            disabled={!canEstimate} loading={currentValue === 'loading'} onPress={() => { void requestEstimate(); }} />
    );
}
