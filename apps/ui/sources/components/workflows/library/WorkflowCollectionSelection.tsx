import { SELECTION_BAR_LIST_TYPES } from '@/components/ui/selection/selectionBarListTypes';
import * as React from 'react';
import { useListMultiSelectionStoreSnapshot, type ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import { useListSelectionBarPresence } from '@happier-dev/plugin-ui/advanced';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { isActionExecuteFailure, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { CurrentUiContextMountedEnrichment } from '@/components/appShell/currentUiContext/currentUiContextModel';
import { usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { openCatalogAction } from '@/components/sessions/actions/openCatalogAction';
import { SelectionActionBar } from '@/components/ui/selection/SelectionActionBar';
import { deleteWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowRunRow } from '@/sync/store/domains/workflowRuns';
import { executeOccurrenceRunAction } from '../run/occurrenceRunActions';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useIsFocused } from '@/components/appShell/workspace/destinationRoute';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { WorkflowLibraryDefinition } from './workflowLibraryReads';
import { formatWorkflowDefinitionLibraryTitle } from '../presentation/workflowProblemPresentation';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '../presentation/workflowRunDisplayName';

type Props = Readonly<{
    store: ListMultiSelectionStore;
    lifetime: ServerAccountScopeLifetime | null;
    spaceId: string | null;
}> & (Readonly<{ kind: 'workflowDefinition'; rows: readonly WorkflowLibraryDefinition[] }>
    | Readonly<{ kind: 'workflowRun'; rows: readonly WorkflowRunRow[]; commands?: CurrentUiContextMountedEnrichment['commands'] }>);

export function workflowSelectionScopeKey(kind: Props['kind'], lifetime: ServerAccountScopeLifetime | null, spaceId: string | null) {
    return JSON.stringify([kind, lifetime?.scope.serverId, lifetime?.scope.accountId, spaceId]);
}

/** Domain operands stay at their existing owners; the catalog owns fan-out and partial-result presentation. */
export function WorkflowCollectionSelection(props: Props) {
    const focused = useIsFocused();
    const presented = useLayoutPresentationActive();
    const selection = useListMultiSelectionStoreSnapshot(props.store);
    // This bar is the Collection's way out of the selection, so the Collection draws none of its own.
    useListSelectionBarPresence(props.store);
    const scope = props.lifetime?.scope;
    const scopeKey = workflowSelectionScopeKey(props.kind, props.lifetime, props.spaceId);
    React.useEffect(() => {
        const current = props.store.getSnapshot();
        props.store.updateScope({ scopeKey, visibleOrderedKeys: current.visibleOrderedKeys, eligibleKeys: current.eligibleKeys });
    }, [props.store, scopeKey]);
    const [running, setRunning] = React.useState(false);
    const targets = React.useMemo(() => props.kind === 'workflowDefinition'
        ? props.rows.filter(row => selection.selectedKeys.has(row.definitionId)).map(row => ({
            id: row.definitionId, label: formatWorkflowDefinitionLibraryTitle(row), input: { definitionId: row.definitionId }, available: true,
            execute: async () => { await deleteWorkflowDefinition({ definitionId: row.definitionId,
                title: row.metadata?.title, accountLifetime: props.lifetime }); return true; },
        }))
        : props.rows.filter(row => selection.selectedKeys.has(row.id)).map(row => ({
            id: row.id, label: formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(row.metadata), row.summary?.state), input: { runId: row.id, expectedRevision: row.revision }, available: row.summary?.availability.cancel === true,
            execute: () => executeOccurrenceRunAction('workflow.run.cancel', { runId: row.id, expectedRevision: row.revision }, props.lifetime),
        })), [props.kind, props.rows, props.lifetime, selection.selectedKeys]);
    const commands = props.kind === 'workflowRun' ? props.commands : undefined;
    const enrichment = React.useMemo(() => focused && presented && scope && selection.scopeKey === scopeKey ? {
        selectedActionTargets: targets.map(target => ({ kind: props.kind, id: target.id, label: target.label, serverId: scope.serverId })),
        ...(commands?.length ? { recordScope: scope, commands } : {}),
    } : null, [focused, presented, scope, scopeKey, selection.scopeKey, props.kind, targets, commands]);
    usePublishCurrentUiContext(enrichment);
    const run = async () => {
        const available = targets.filter(target => target.available);
        if (running || available.length === 0) return;
        setRunning(true);
        const execute = async (target: typeof targets[number]): Promise<ActionExecuteResult | null> => {
            try {
                if (!await target.execute()) return null; // Approval pending: preserve the pick.
                if (props.store.getSnapshot().scopeKey === selection.scopeKey) {
                    props.store.setSelectedKeys([...props.store.getSnapshot().selectedKeys].filter(key => key !== target.id));
                }
                return { ok: true, result: {} };
            } catch (error) {
                if (isActionExecuteFailure(error)) return error;
                if (!(error instanceof WorkflowActionError)) throw error;
                return { ok: false, error: error.message, errorCode: error.rawCode ?? 'action_failed',
                    details: error.rawDetails, requestId: error.requestId };
            }
        };
        try {
            await openCatalogAction({ spec: getActionSpec(props.kind === 'workflowDefinition' ? 'workflow.definition.delete' : 'workflow.run.cancel'),
                context: {}, initialInput: available[0]!.input, execute: () => execute(available[0]!),
                targets: available.map(target => ({ context: {}, label: target.label, execute: () => execute(target) })) });
        } finally { setRunning(false); }
    };
    const prefix = props.kind === 'workflowDefinition' ? 'workflows-home:selection' : 'workflow-runs:selection';
    return <SelectionActionBar listType={SELECTION_BAR_LIST_TYPES.workflows} testID={prefix} visible={selection.count > 0}
        label={t('sessionsList.selectionSelectedCount', { count: selection.count })} count={selection.count}
        actions={[{ id: props.kind === 'workflowDefinition' ? 'delete' : 'cancel',
            label: props.kind === 'workflowDefinition' ? t('common.delete') : t('automations.detail.cancelRunConfirmButton'),
            testID: `${prefix}:${props.kind === 'workflowDefinition' ? 'delete' : 'cancel'}`, emphasis: 'destructive',
            renderIcon: (color: string, size: number) => <Icon name={props.kind === 'workflowDefinition' ? 'trash' : 'stop'} size={size} color={color} />,
            disabled: running || !targets.some(target => target.available), busy: running,
            onPress: () => fireAndForget(run(), { tag: 'WorkflowCollectionSelection' }) }]}
        dismiss={{ label: t('common.cancel'), disabled: running, onPress: () => props.store.exit() }} />;
}
