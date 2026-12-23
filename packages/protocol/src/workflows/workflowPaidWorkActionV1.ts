import { ACTION_INVOKE_ACTION_ID_V1, REPORTS_BOARD_DIGEST_ACTION_ID_V1, WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '../actions/actionIds.js';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '../actions/actionIdsDatabaseV1.js';
import { ActionInvokeInputSchema } from '../actions/actionInvokeInput.js';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEWS_PLUGIN_ID } from '../artifacts/artifactActionIdsV1.js';
import type { JsonValue } from '../json/strictJsonValue.js';
import { formatQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import type { MetricAnomalyPolicy } from './workflowMetricAnomalyV1.js';
import { isWorkflowSeriesCondition } from './workflowReferenceV1.js';
import { walkWorkflowBlocks, type WorkflowBlock } from './workflowV1.js';

const viewReadActionId = formatQualifiedPluginActionId({ pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.read });
const viewSeriesActionId = formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1);

/** A qualified leaf and action.invoke retain the same contributed effect. */
export function readWorkflowActionInvocationEffect(execution: Readonly<{ kind: string; actionId?: string; input?: unknown }> | undefined):
  Readonly<{ actionId: string; input: unknown }> | null {
  if (execution?.kind !== 'action' || !execution.actionId) return null;
  if (execution.actionId !== ACTION_INVOKE_ACTION_ID_V1) return { actionId: execution.actionId, input: execution.input };
  const contributed = ActionInvokeInputSchema.safeParse(execution.input);
  return contributed.success ? { actionId: formatQualifiedPluginActionId(contributed.data.action), input: contributed.data.input } : null;
}

/** Which Actions can cost money at a data source: the same answer before a Workflow is switched on and when it runs. */
export function readWorkflowPaidWorkAction(actionId: string | undefined, input: unknown) {
  const effect = readWorkflowActionInvocationEffect({ kind: 'action', actionId, input });
  if (!effect) return actionId === ACTION_INVOKE_ACTION_ID_V1 ? { kind: 'unresolved' } as const : undefined;
  const { actionId: targetId, input: sourceInput } = effect;
  const wrapper = actionId === ACTION_INVOKE_ACTION_ID_V1 && input !== null && typeof input === 'object' && !Array.isArray(input)
    ? input as Readonly<Record<string, JsonValue>> : undefined;
  const kind = targetId === DATABASE_STATEMENT_RUN_ACTION_ID_V1 ? 'statement' as const
    : targetId === viewReadActionId ? 'view' as const
      : targetId === viewSeriesActionId ? 'view_series' as const
        : targetId === REPORTS_BOARD_DIGEST_ACTION_ID_V1 ? 'board' as const : undefined;
  return kind && { kind, targetId, input: sourceInput, wrapper };
}

/** The seasonality of every alert condition that reads this step's numbers; the longest one decides how far back they reach. */
export function listWorkflowMetricSeriesSeasonalities(blocks: readonly WorkflowBlock[], blockId: string): readonly MetricAnomalyPolicy['seasonality'][] {
  return walkWorkflowBlocks(blocks).flatMap(block => 'onlyWhen' in block && isWorkflowSeriesCondition(block.onlyWhen)
    && block.onlyWhen.series.producer.blockId === blockId ? [block.onlyWhen.seasonality] : []);
}
