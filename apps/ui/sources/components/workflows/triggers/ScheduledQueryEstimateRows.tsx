import * as React from 'react';
import { AnalyticsViewSourceEstimateV1Schema, DatabaseStatementReadSavedQueryInputV1Schema } from '@happier-dev/database-protocol/v1';
import { DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { isRecord } from '@happier-dev/protocol/common/records';
import type { WorkflowActionFieldBindingV1 } from '@happier-dev/protocol/workflows/workflowActionFieldBindingV1';
import { deriveMetricSeriesRange } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { listWorkflowMetricSeriesSeasonalities, readWorkflowPaidWorkAction } from '@happier-dev/protocol/workflows/workflowPaidWorkActionV1';
import { walkWorkflowBlocks, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { formatUsageCost } from '@/utils/format/usageNumbers';
import { t } from '@/text';

import type { WorkflowEditorReadable } from '../editor/workflowEditorDraftStore';
import { resolveWorkflowProblemPresentation } from '../presentation/workflowProblemPresentation';

type KnownInput = Readonly<Record<string, unknown>>;
/** What the source answers: a View reports its own estimate, a saved question answers as a run that did not run. */
function parseEstimateResult(value: unknown) {
    const view = AnalyticsViewSourceEstimateV1Schema.safeParse(value);
    if (view.success) return { ok: true as const, cost: view.data.cost };
    const result = DatabaseOperationResultV1Schema.parse(value);
    if (!result.ok) return { ok: false as const, reason: 'reason' in result && result.reason ? result.reason : result.code };
    return result.operation === 'statement.run' ? { ok: true as const, cost: result.cost } : { ok: false as const, reason: null };
}
const subscribeToNoDefinition = () => () => {};

/** The value a step already has before it runs; undefined when only the run can tell. */
function readKnownValue(binding: WorkflowActionFieldBindingV1, seasonalities: () => ReturnType<typeof listWorkflowMetricSeriesSeasonalities>): unknown {
    if (binding.kind === 'literal') return binding.value;
    if (binding.kind === 'metric_series_range') return deriveMetricSeriesRange(Date.now(), binding.granularity, binding.seasonality, ...seasonalities());
    return undefined;
}

export function ScheduledQueryEstimateRows(props: Readonly<{
    testIDPrefix: string;
    definition?: Pick<WorkflowDefinitionV1, 'blocks'>;
    definitionSource?: WorkflowEditorReadable<Pick<WorkflowDefinitionV1, 'blocks'> | undefined>;
    machineId: string | null;
    accountLifetime?: ServerAccountScopeLifetime | null;
}>) {
    const readDefinition = () => props.definitionSource?.get() ?? props.definition;
    const definition = React.useSyncExternalStore(
        props.definitionSource?.subscribe ?? subscribeToNoDefinition, readDefinition, readDefinition);
    const activeLifetime = useActiveServerAccountScopeLifetime(props.accountLifetime === undefined);
    const accountLifetime = props.accountLifetime === undefined ? activeLifetime : props.accountLifetime;
    const queries = React.useMemo(() => (definition ? walkWorkflowBlocks(definition.blocks) : []).flatMap(block => {
        if (block.kind !== 'action') return [];
        const fields = Object.entries(block.input).map(([field, binding]) => [field, readKnownValue(binding, () =>
            listWorkflowMetricSeriesSeasonalities(definition!.blocks, block.id))] as const);
        const paid = readWorkflowPaidWorkAction(block.actionId, Object.fromEntries(fields));
        // A Board digest reads several sources; only its own Machine can add them up, when it runs.
        if (!paid || paid.kind === 'unresolved' || paid.kind === 'board' || !isRecord(paid.input)) return [];
        if (paid.kind === 'statement' && !('savedQuery' in paid.input)) return [];
        const known = fields.every(([, value]) => value !== undefined) && (paid.kind !== 'statement'
            || !paid.input.subscriptionId && DatabaseStatementReadSavedQueryInputV1Schema.safeParse(paid.input).success);
        return [{ id: block.id, authored: block.input, name: block.name, action: parseQualifiedPluginActionId(paid.targetId), input: known ? paid.input : null }];
    }), [definition]);
    if (queries.length === 0) return null;
    return (
        <ItemGroup header="none" surface="none">
            {queries.map(query => (
                <ScheduledQueryEstimateRow key={JSON.stringify([query.id, props.machineId, query.authored])}
                    testID={`${props.testIDPrefix}-trigger-query-estimate${queries.length === 1 ? '' : ':' + query.id}`}
                    action={query.action} input={query.input} machineId={props.machineId} name={query.name}
                    accountLifetime={accountLifetime} />
            ))}
        </ItemGroup>
    );
}

function ScheduledQueryEstimateRow(props: Readonly<{
    testID: string;
    action: ReturnType<typeof parseQualifiedPluginActionId>;
    input: KnownInput | null;
    machineId: string | null;
    name?: string;
    accountLifetime: ServerAccountScopeLifetime | null;
}>) {
    const { accountLifetime, action, input, machineId } = props;
    const request = React.useRef<AbortController | null>(null);
    const [status, setStatus] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime;
        value: 'loading' | string;
    }> | null>(null);
    React.useEffect(() => () => request.current?.abort(), [accountLifetime]);

    const canEstimate = Boolean(accountLifetime && machineId && input && action);
    const currentValue = status?.lifetime === accountLifetime ? status?.value : undefined;
    const estimate = async () => {
        if (!accountLifetime?.isCurrent() || !input || !action || !machineId || request.current) return;
        const controller = new AbortController();
        request.current = controller;
        const retirement = accountLifetime.onRetire(() => controller.abort());
        setStatus({ lifetime: accountLifetime, value: 'loading' });
        try {
            const result = await callWorkflowAction({
                actionId: ACTION_INVOKE_ACTION_ID_V1,
                input: { action, input: { ...input, pricing: { kind: 'estimate' } } },
                parseResult: parseEstimateResult,
                context: { surface: 'ui', authority: 'present_user', externalActionTarget: { kind: 'machine', machineId } },
                accountLifetime,
                signal: controller.signal,
            });
            if (controller.signal.aborted) return;
            let value = t('workflows.triggers.editor.queryEstimateUnavailable');
            if (result.ok) {
                if (result.cost === undefined) value = t('workflows.triggers.editor.queryEstimateFree');
                else if (result.cost.estimatedUsd !== undefined) {
                    const amount = formatUsageCost(result.cost.estimatedUsd, 'USD');
                    value = t(result.cost.estimatedBytesAccuracy === 'upper_bound'
                        ? 'workflows.triggers.editor.queryEstimateUpperBound' : 'workflows.triggers.editor.queryEstimateAmount', { amount });
                }
            } else if (typeof result.reason === 'string') value = result.reason;
            setStatus({ lifetime: accountLifetime, value });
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
            disabled={!canEstimate} loading={currentValue === 'loading'} onPress={() => { void estimate(); }} />
    );
}
