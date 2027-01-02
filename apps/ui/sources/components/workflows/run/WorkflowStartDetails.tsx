import * as React from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { ScrollView, View, useWindowDimensions } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { BUILTIN_WORKFLOW_CATALOG_V1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows';
import type { DetailsSurfaceRendererV1, DetailsSurfaceRenderInputV1 } from '@/components/appShell/panes/details/surfaces';
import { DetailsSurfaceFallback } from '@/components/appShell/panes/details/surfaces/DetailsSurfaceFallback';
import { COMPOSER_CONTENT_HORIZONTAL_INSET } from '@/components/sessions/agentInput/composerContentInset';
import { resolveAgentInputColumn } from '@/components/sessions/agentInput/layout/agentInputColumn';
import { WorkflowRunPeekDetailsView } from '@/components/sessions/work/WorkflowRunPeekDetailsView';
import { isWorkflowRunPeekDetailsResource } from '@/components/sessions/work/createWorkflowRunPeekDetailsTab';
import { getWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { getRepositoryWorkflow } from '@/sync/domains/workflows/workflowRepositoryActions';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { usePreferredLanguage } from '@/text';
import { affectsSelectedWorkflowDefinition, useWorkflowPluginSource } from '../library/workflowLibraryReads';
import { repositoryWorkflowTitle } from '../presentation/repositoryWorkflowPresentation';
import { resolveWorkflowProblemPresentation, type WorkflowProblemPresentation } from '../presentation/workflowProblemPresentation';
import { WorkflowAccountLifetimeProvider } from '../workflowAccountScope';
import { WorkflowRunComposer } from './WorkflowRunComposer';
import { useWorkflowComposerStart } from './useWorkflowComposerStart';
import { readBuiltinWorkflowCatalogEntry } from './useWorkflowCatalogStart';
import type { WorkflowStartSelection } from './WorkflowStartPicker';
import { isWorkflowStartResource, type WorkflowStartSource } from './workflowStartDetailsModel';

export { createWorkflowStartDetailsTab, isWorkflowStartResource,
    type WorkflowStartSource, type WorkflowStartResource } from './workflowStartDetailsModel';

type StartParams = Parameters<typeof useWorkflowComposerStart>[0];

/** Only the selected definition is demanded; list headers and admission retain their existing owners. */
function useSelectedDefinition(source: WorkflowStartSource, accountLifetime: StartParams['accountLifetime'], project: WorkflowProjectTargetV1 | undefined) {
    const plugin = useWorkflowPluginSource(source.kind === 'catalog' && !source.workflow.startsWith('builtin:') ? source.workflow : null,
        true, accountLifetime);
    const builtin = source.kind === 'catalog' ? BUILTIN_WORKFLOW_CATALOG_V1.find(entry => entry.id === source.workflow) : undefined;
    const language = usePreferredLanguage(builtin !== undefined);
    const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
    const requestKey = JSON.stringify([source, attempt, source.kind === 'repo' ? project : null]);
    const [read, setRead] = React.useState<Readonly<{ key: string; selection: WorkflowStartSelection | null; problem?: WorkflowProblemPresentation }> | null>(null);
    const readNotCurrent = React.useRef(true);
    readNotCurrent.current = read?.key !== requestKey || read.problem !== undefined;
    React.useEffect(() => {
        if (source.kind !== 'saved' || !accountLifetime?.isCurrent()) return;
        return subscribeHomeAccountChange(event => {
            if (affectsSelectedWorkflowDefinition(event, accountLifetime, source.definitionId)) retry();
        }, { reconnect: { readNotCurrent: () => readNotCurrent.current } });
    }, [accountLifetime, source]);
    React.useEffect(() => {
        if (source.kind === 'catalog' || !accountLifetime?.isCurrent() || (source.kind === 'repo' && !project)) return;
        const controller = new AbortController();
        const retirement = accountLifetime.onRetire(() => controller.abort());
        const request = { signal: controller.signal, accountLifetime };
        const loaded = source.kind === 'saved' ? getWorkflowDefinition({ ...request, definitionId: source.definitionId }).then((result): WorkflowStartSelection => ({
            id: result.definitionId, name: result.metadata.title, description: result.metadata.description ?? '', definition: result.definition,
            source: { ...source, revision: result.revision },
        })) : getRepositoryWorkflow({ ...request, project: project!, workflow: source.workflow }).then((result): WorkflowStartSelection => ({
            id: result.workflow, name: result.document.title ?? repositoryWorkflowTitle(result.path), description: result.document.description ?? '', definition: result.document.definition, source, repositoryBranch: result.branch,
        }));
        void loaded.then(selection => {
            if (controller.signal.aborted) return;
            setRead(current => ({ key: requestKey,
                selection: sameStrictJsonValue(current?.selection, selection, { omitUndefinedObjectMembers: true }) ? current!.selection : selection }));
        }).catch(error => {
            if (!controller.signal.aborted) setRead({ key: requestKey, selection: null,
                problem: resolveWorkflowProblemPresentation(error, 'definition') });
        });
        return () => { controller.abort(); retirement.dispose(); };
    }, [accountLifetime, project, requestKey, source]);
    const selection = React.useMemo<WorkflowStartSelection | null>(() => {
        if (builtin) {
            const entry = readBuiltinWorkflowCatalogEntry(builtin, language);
            return { id: entry.workflow, name: entry.title, description: entry.description, definition: entry.definition, source };
        }
        if (source.kind === 'catalog' && plugin.source) return { id: plugin.source.workflow, name: plugin.source.title,
            description: plugin.source.description ?? '', definition: plugin.source.definition,
            source: { kind: 'catalog', workflow: plugin.source.workflow, pluginVersion: plugin.source.version } };
        return read?.key === requestKey ? read.selection : null;
    }, [builtin, language, plugin.source, read, requestKey, source]);
    const problem = source.kind === 'catalog'
        ? (!builtin && plugin.status === 'failed' ? resolveWorkflowProblemPresentation(plugin.failure) : undefined)
        : read?.key === requestKey ? read.problem : undefined;
    return { selection, problem, missing: problem?.missingDefinition === true
        || (source.kind === 'catalog' && !builtin && plugin.status === 'missing'),
    retry: source.kind !== 'catalog' ? retry : plugin.retry };
}

/** The mounted Start acquires its review from the Account-scoped admission owner and current origin adapter. */
export function WorkflowStartDetailsBody(props: StartParams & Readonly<{
    source: WorkflowStartSource;
    retainedDraft?: string;
    placementUnavailable?: string | null;
    /** The person's press opened this body: start at once when nothing is to be chosen. */
    startWhenNothingToChoose?: boolean;
    choosingTests?: boolean;
    children?: React.ReactNode;
}>) {
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const lifetime = props.accountLifetime === undefined ? activeLifetime : props.accountLifetime;
    const sessionOrigin = props.originSession ? { serverId: props.originSession.serverId ?? lifetime?.scope.serverId,
        sessionId: props.originSession.sessionId } : null;
    const intentKey = JSON.stringify(['workflowStart', props.source, props.intentKey ?? sessionOrigin ?? props.origin ?? null]);
    return <WorkflowStartDetailsBodyForAccount {...props} accountLifetime={lifetime} intentKey={intentKey}
        key={JSON.stringify([lifetime?.scope.serverId, lifetime?.scope.accountId, intentKey])} />;
}

function WorkflowStartDetailsBodyForAccount(props: StartParams & Readonly<{
    source: WorkflowStartSource;
    retainedDraft?: string;
    placementUnavailable?: string | null;
    startWhenNothingToChoose?: boolean;
    choosingTests?: boolean;
    children?: React.ReactNode;
}>) {
    const lifetime = props.accountLifetime ?? null;
    const read = useSelectedDefinition(props.source, lifetime,
        // A Workflow in a repository is read where its folder is: on a computer.
        props.source.kind === 'repo' && props.project?.machineId !== undefined ? props.project : undefined);
    const start = useWorkflowComposerStart(props);
    const startRef = React.useRef(start.start);
    startRef.current = start.start;
    const selected = React.useRef<WorkflowStartSelection | null>(null);
    React.useEffect(() => {
        if (!read.selection || props.project === null || selected.current === read.selection) return;
        if (startRef.current(read.selection, { retainedDraft: props.retainedDraft, reuseInputs: true })) selected.current = read.selection;
    }, [props.project, props.retainedDraft, read.selection, start.composerProps?.pending,
        start.composerProps?.reconciling, start.composerProps?.retainedRequest]);
    // The lead shares the composer's own column, so its title, the Where line and the card keep one edge.
    // The pane and the phone sheet hold it at the composer-area inset at every width (lab flWork `start`/`startP`).
    const column = resolveAgentInputColumn({ screenWidth: useWindowDimensions().width, contentPaddingHorizontal: COMPOSER_CONTENT_HORIZONTAL_INSET });
    const columnStyle = [styles.column, { paddingHorizontal: column.paddingHorizontal },
        column.maxWidth === undefined ? null : { maxWidth: column.maxWidth }];
    return <WorkflowAccountLifetimeProvider value={lifetime}>
        <View testID="workflow-start-details" style={styles.root}>
            {start.composerProps ? (
                // One scroll owner for the Start (pane and phone sheet alike): what runs, where, then its inputs and Start.
                <ScrollView style={styles.root} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
                    <WorkflowRunComposer {...start.composerProps} autoFocusComposer
                        startWhenNothingToChoose={props.startWhenNothingToChoose}
                        choosingTests={props.choosingTests}
                        leadContent={props.children}
                        contentPaddingHorizontal={COMPOSER_CONTENT_HORIZONTAL_INSET} />
                </ScrollView>
            ) : <>
                {/* A host that must be placed first (a Discussion's Where) keeps its control, on the Start's own edge, while nothing can start. */}
                {props.children ? <View style={[columnStyle, styles.fallbackPlacement]}>{props.children}</View> : null}
                <DetailsSurfaceFallback status={read.missing ? 'missing' : read.problem ? 'renderer-error'
                    : props.placementUnavailable || lifetime === null ? 'stale' : 'pending'}
                    explanation={read.problem?.message ?? props.placementUnavailable}
                    reason={read.problem?.code}
                    {...(read.problem?.repair === 'retry' || read.problem?.repair === 'refresh' ? { onRetry: read.retry } : {})} />
            </>}
        </View>
    </WorkflowAccountLifetimeProvider>;
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, minHeight: 0 },
    content: { flexGrow: 1, paddingTop: theme.space.s8, paddingBottom: theme.space.s16 },
    column: { width: '100%', alignSelf: 'center' },
    fallbackPlacement: { paddingTop: theme.space.s8 },
}));

/** Session and Discussion hosts consume the same reference Start and existing Run pane. */
export function createWorkflowDetailsSurfaceRenderers(options: Readonly<{
    owner: 'session' | 'workspace';
    renderStart: (input: DetailsSurfaceRenderInputV1) => React.ReactNode;
}>): readonly DetailsSurfaceRendererV1[] {
    return [{ id: `${options.owner}-workflow-start`, owner: options.owner, order: 72,
        canRender: input => isWorkflowStartResource(input.tab.resource), render: options.renderStart },
    { id: `${options.owner}-workflow-run`, owner: options.owner, order: 73,
        canRender: input => isWorkflowRunPeekDetailsResource(input.tab.resource),
        render: input => isWorkflowRunPeekDetailsResource(input.tab.resource) ? <WorkflowRunPeekDetailsView runId={input.tab.resource.runId}
            serverId={input.tab.resource.serverId} active={input.active} onClose={() => input.callbacks.closeTab?.(input.tab.key)} /> : null }];
}

