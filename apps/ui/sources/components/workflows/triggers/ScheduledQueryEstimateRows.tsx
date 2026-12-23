import * as React from 'react';
import { DatabaseStatementReadSavedQueryInputV1Schema, type DatabaseStatementReadSavedQueryInputV1 } from '@happier-dev/database-protocol/v1';
import { DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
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

const queryAction = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!;
const subscribeToNoDefinition = () => () => {};

export function ScheduledQueryEstimateRows(props: Readonly<{
    testIDPrefix: string;
    definition?: Pick<WorkflowDefinitionV1, 'blocks'>;
    definitionSource?: WorkflowEditorReadable<Pick<WorkflowDefinitionV1, 'blocks'>>;
    machineId: string | null;
    accountLifetime?: ServerAccountScopeLifetime | null;
}>) {
    const readDefinition = () => props.definitionSource?.get() ?? props.definition;
    const definition = React.useSyncExternalStore(
        props.definitionSource?.subscribe ?? subscribeToNoDefinition, readDefinition, readDefinition);
    const activeLifetime = useActiveServerAccountScopeLifetime(props.accountLifetime === undefined);
    const accountLifetime = props.accountLifetime === undefined ? activeLifetime : props.accountLifetime;
    const queries = React.useMemo(() => (definition ? walkWorkflowBlocks(definition.blocks) : []).flatMap(block => {
        if (block.kind !== 'action' || block.actionId !== DATABASE_STATEMENT_RUN_ACTION_ID_V1 || !block.input.savedQuery) return [];
        const fields = Object.entries(block.input);
        const parsed = fields.every(([, binding]) => binding.kind === 'literal')
            ? DatabaseStatementReadSavedQueryInputV1Schema.safeParse(Object.fromEntries(
                fields.flatMap(([field, binding]) => binding.kind === 'literal' ? [[field, binding.value]] : [])))
            : undefined;
        return [{ id: block.id, name: block.name, input: parsed?.success && !parsed.data.subscriptionId ? parsed.data : null }];
    }), [definition]);
    if (queries.length === 0) return null;
    return (
        <ItemGroup header="none" surface="none">
            {queries.map(query => (
                <ScheduledQueryEstimateRow key={JSON.stringify([query.id, props.machineId, query.input])}
                    testID={`${props.testIDPrefix}-trigger-query-estimate${queries.length === 1 ? '' : ':' + query.id}`}
                    input={query.input} machineId={props.machineId} name={query.name}
                    accountLifetime={accountLifetime} />
            ))}
        </ItemGroup>
    );
}

function ScheduledQueryEstimateRow(props: Readonly<{
    testID: string;
    input: DatabaseStatementReadSavedQueryInputV1 | null;
    machineId: string | null;
    name?: string;
    accountLifetime: ServerAccountScopeLifetime | null;
}>) {
    const { accountLifetime, input, machineId } = props;
    const request = React.useRef<AbortController | null>(null);
    const [status, setStatus] = React.useState<Readonly<{
        lifetime: ServerAccountScopeLifetime;
        value: 'loading' | string;
    }> | null>(null);
    React.useEffect(() => () => request.current?.abort(), [accountLifetime]);

    const canEstimate = Boolean(accountLifetime && machineId && input);
    const currentValue = status?.lifetime === accountLifetime ? status?.value : undefined;
    const estimate = async () => {
        if (!accountLifetime?.isCurrent() || !input || !machineId || request.current) return;
        const controller = new AbortController();
        request.current = controller;
        const retirement = accountLifetime.onRetire(() => controller.abort());
        setStatus({ lifetime: accountLifetime, value: 'loading' });
        try {
            const result = await callWorkflowAction({
                actionId: ACTION_INVOKE_ACTION_ID_V1,
                input: { action: queryAction, input: { ...input, pricing: { kind: 'estimate' } } },
                parseResult: DatabaseOperationResultV1Schema.parse,
                context: { surface: 'ui', authority: 'present_user', externalActionTarget: { kind: 'machine', machineId } },
                accountLifetime,
                signal: controller.signal,
            });
            if (controller.signal.aborted) return;
            let value = t('workflows.triggers.editor.queryEstimateUnavailable');
            if (result.ok && result.operation === 'statement.run') {
                if (result.cost === undefined) value = t('workflows.triggers.editor.queryEstimateFree');
                else if (result.cost.estimatedUsd !== undefined) {
                    const amount = formatUsageCost(result.cost.estimatedUsd, 'USD');
                    value = t(result.cost.estimatedBytesAccuracy === 'upper_bound'
                        ? 'workflows.triggers.editor.queryEstimateUpperBound' : 'workflows.triggers.editor.queryEstimateAmount', { amount });
                }
            } else if (!result.ok) {
                value = 'reason' in result && result.reason ? result.reason : result.code;
            }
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
