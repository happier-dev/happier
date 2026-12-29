import * as React from 'react';

import type { ActionInputHints } from '@happier-dev/plugin-sdk/actions';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import {
    Action,
    Button,
    Card,
    defineUiSurface,
    EmptyState,
    ErrorState,
    Form,
    List,
    LoadingState,
    Screen,
    Stack,
    Status,
    Text,
} from '@happier-dev/plugin-ui';
import {
    type PluginUiAccountCollectionForDefinition,
    type PluginUiCollectionQuerySnapshot,
    usePluginAccountKv,
    usePluginCollectionQuery,
    usePluginUiDataClient,
} from '@happier-dev/plugin-ui/data';

import { Tasks } from '../src/collections.js';

const PROJECT_SELECTOR_HINTS: ActionInputHints = {
    title: 'Choose a project',
    description: 'Enter the ID of an existing Project to review its open Tasks.',
    submitLabel: 'Show open tasks',
    fields: [{
        path: 'projectId',
        title: 'Project ID',
        description: 'This is an existing Account Collection row ID.',
        widget: 'text',
        required: true,
        placeholder: 'projectId',
    }],
};

function readText(value: unknown, fallback: string): string {
    return typeof value === 'string' && value.trim().length > 0 ? value : fallback;
}

const EMPTY_TASK_ROWS: PluginUiCollectionQuerySnapshot['rows'] = Object.freeze([]);
type CompletionNotice = Readonly<{ tone: 'success' | 'warning' | 'danger'; label: string }>;

function completionFailureNotice(error: unknown): CompletionNotice {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (code === 'plugin_collection_outcome_unknown') {
        return {
            tone: 'warning',
            label: 'Task completion could not be confirmed. Refresh tasks to check its status.',
        };
    }
    if (code === 'plugin_collection_conflict') {
        return {
            tone: 'danger',
            label: 'Task changed before it could be completed. Refresh tasks and try again.',
        };
    }
    return { tone: 'danger', label: 'Task could not be updated' };
}

type ProjectTasksHeaderProps = Readonly<{
    projectDraft: Record<string, unknown>;
    projectIssue?: string;
    onProjectDraftChange: (value: Record<string, unknown>) => void;
    onProjectSubmit: (value: Record<string, unknown>) => void;
}>;

function ProjectTasksHeader({
    projectDraft,
    projectIssue,
    onProjectDraftChange,
    onProjectSubmit,
}: ProjectTasksHeaderProps) {
    return (
        <>
            <Card padding="large">
                <Stack gap="small">
                    <Status tone="neutral" label="Account Collection workspace" />
                    <Text value="Projects and Tasks" variant="title" />
                    <Text
                        value="Review a Project’s direct Account Collection tasks and complete one with its current revision."
                        tone="secondary"
                    />
                </Stack>
            </Card>
            <Form
                hints={PROJECT_SELECTOR_HINTS}
                value={projectDraft}
                issues={{ projectId: projectIssue }}
                onChange={onProjectDraftChange}
                onSubmit={onProjectSubmit}
            />
        </>
    );
}

type OpenProjectTasksListProps = Readonly<{
    signal: AbortSignal;
    projectId: string;
    tasks: PluginUiAccountCollectionForDefinition<typeof Tasks>;
    header: React.ReactNode;
    completionNotice?: CompletionNotice;
    onCompletionNoticeChange: (notice: CompletionNotice | undefined) => void;
}>;

function OpenTaskItem({
    row,
    tasks,
    signal,
    busyTaskId,
    onComplete,
}: Readonly<{
    row: PluginUiCollectionQuerySnapshot['rows'][number];
    tasks: OpenProjectTasksListProps['tasks'];
    signal: AbortSignal;
    busyTaskId: string | null;
    onComplete: (rowId: string) => Promise<void>;
}>) {
    const { rowId, revision } = row.context;
    const [openedTitle, setOpenedTitle] = React.useState<string>();
    React.useEffect(() => {
        let mounted = true;
        void tasks.get(rowId, { signal }).then((opened) => {
            if (mounted && !signal.aborted) setOpenedTitle(readText(opened?.value.title, rowId));
        }).catch(() => {
            // The existing query metadata remains useful if opening a row fails.
        });
        return () => { mounted = false; };
    }, [rowId, revision, signal, tasks]);

    const title = openedTitle ?? rowId;
    const dueDate = readText(row.fields.dueAt, 'date unavailable');
    return (
        <List.Item
            title={title}
            subtitle="Tap to mark complete"
            detail={`Due ${dueDate}`}
            accessibilityLabel={`Mark ${title} complete`}
            busy={busyTaskId === rowId}
            disabled={busyTaskId !== null && busyTaskId !== rowId}
            onPress={() => onComplete(rowId)}
        />
    );
}

function OpenProjectTasksList({
    signal,
    projectId,
    tasks,
    header,
    completionNotice,
    onCompletionNoticeChange,
}: OpenProjectTasksListProps) {
    const [busyTaskId, setBusyTaskId] = React.useState<string | null>(null);
    const mounted = React.useRef(true);
    // The descriptor requires a Project ID. Mounting this subtree is the
    // author-owned admission point; the Data owner still owns its pager,
    // cursor/currentness, AccountChange wakeups, and cancellation thereafter.
    const query = usePluginCollectionQuery('tasks', 'openByProject', { projectId });

    React.useEffect(() => () => {
        mounted.current = false;
    }, []);

    const completeTask = React.useCallback(async (rowId: string) => {
        if (signal.aborted) return;
        setBusyTaskId(rowId);
        onCompletionNoticeChange(undefined);
        try {
            // UI-query rows deliberately contain only declared projections. A
            // direct reread gives Data the complete current row and exact CAS
            // revision before this author-owned user intent is persisted.
            const current = await tasks.get(rowId, { signal });
            if (signal.aborted) return;
            if (!current) {
                onCompletionNoticeChange({ tone: 'danger', label: 'Task is no longer available' });
                return;
            }
            await tasks.put({
                ...current.value,
                status: 'done',
            }, {
                expectedRevision: current.revision,
                signal,
            });
            if (!signal.aborted && mounted.current) {
                onCompletionNoticeChange({ tone: 'success', label: 'Task marked complete' });
            }
        } catch (error) {
            if (!signal.aborted && mounted.current) {
                onCompletionNoticeChange(completionFailureNotice(error));
            }
        } finally {
            if (!signal.aborted && mounted.current) {
                setBusyTaskId(null);
            }
        }
    }, [onCompletionNoticeChange, signal, tasks]);

    const refreshAction = <Action.Refresh title="Refresh tasks" onRefresh={query.refresh} />;

    const queryFeedback = query.status === 'error' && query.rows.length > 0
        ? (
            <ErrorState
                title="Open tasks could not be refreshed"
                description="Showing the last available Account Collection result. Refresh to try again."
                action={refreshAction}
            />
        )
        : undefined;

    let taskEmptyContent: React.ReactNode | undefined;
    if (query.rows.length === 0) {
        if (query.status === 'loading' || query.status === 'idle') {
            taskEmptyContent = <LoadingState title="Loading open tasks" description="Reading the current Account Collection." />;
        } else if (query.status === 'unavailable') {
            taskEmptyContent = (
                <ErrorState
                    title="Open tasks are unavailable"
                    description="The current Account Collection query is not available for this surface."
                    action={refreshAction}
                />
            );
        } else if (query.status === 'error') {
            taskEmptyContent = (
                <ErrorState
                    title="Open tasks could not be loaded"
                    description="Refresh to ask the Account Data owner for a current result."
                    action={refreshAction}
                />
            );
        } else if (query.status === 'ready') {
            taskEmptyContent = (
                <EmptyState
                    title="No open tasks"
                    description="This Project has no open Tasks in the current Account Collection."
                    action={refreshAction}
                />
            );
        }
    }

    return (
        <List
            accessibilityLabel="Projects and Tasks"
            style={{ flex: 1 }}
            items={query.rows}
            keyForItem={(row) => row.context.rowId}
            header={(
                <Stack gap="large">
                    {header}
                    {completionNotice ? <Status {...completionNotice} /> : null}
                    {query.rows.length > 0 ? (
                        <Stack gap="small">
                            <Status
                                tone={query.status === 'error' ? 'danger' : 'success'}
                                label={
                                    query.status === 'loading'
                                        ? 'Refreshing open tasks'
                                        : query.status === 'error'
                                            ? 'Last available open tasks'
                                            : 'Current open tasks'
                                }
                            />
                            <Text value="Open tasks" variant="title" />
                        </Stack>
                    ) : null}
                    {queryFeedback}
                </Stack>
            )}
            empty={taskEmptyContent}
            footer={query.rows.length > 0 && query.status !== 'error' ? (
                <Stack gap="medium">
                    {query.hasMore ? (
                        <Button title="Next page of tasks" variant="secondary" onPress={query.loadMore} />
                    ) : null}
                    {refreshAction}
                </Stack>
            ) : undefined}
            renderItem={(row) => (
                <OpenTaskItem
                    key={row.context.rowId}
                    row={row}
                    tasks={tasks}
                    signal={signal}
                    busyTaskId={busyTaskId}
                    onComplete={completeTask}
                />
            )}
        />
    );
}

/**
 * The last project the person opened is small, non-declarative plugin state
 * that should follow them between devices, so it belongs in Account KV rather
 * than in a Collection row or in local component state.
 */
const LAST_PROJECT_KEY = 'ui/lastProjectId';

function ProjectsTasksPanel({ signal }: Readonly<{ signal: AbortSignal }>) {
    const dataClient = usePluginUiDataClient();
    const accountKv = usePluginAccountKv();
    const tasks = React.useMemo(() => dataClient.collection(Tasks), [dataClient]);
    const projectEdited = React.useRef(false);
    const [projectDraft, setProjectDraft] = React.useState<Record<string, unknown>>({ projectId: '' });
    const [selectedProjectId, setSelectedProjectId] = React.useState('');
    const [projectIssue, setProjectIssue] = React.useState<string | undefined>();
    const [completionNotice, setCompletionNotice] = React.useState<CompletionNotice | undefined>();

    React.useEffect(() => {
        let current = true;
        void (async () => {
            try {
                const entry = await accountKv.get(LAST_PROJECT_KEY, { signal });
                if (!current || projectEdited.current || !entry || 'deleted' in entry) return;
                if (typeof entry.value !== 'string' || entry.value.length === 0) return;
                setProjectDraft({ projectId: entry.value });
                setSelectedProjectId(entry.value);
            } catch {
                // A remembered selection is a convenience: an unavailable
                // Account simply starts the surface on the project chooser.
            }
        })();
        return () => { current = false; };
    }, [accountKv, signal]);

    const rememberProject = React.useCallback(async (projectId: string) => {
        // One bounded retry: another device may have advanced this key between
        // the read and the conditional write.
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const entry = await accountKv.get(LAST_PROJECT_KEY, { signal });
            if (entry && !('deleted' in entry) && entry.value === projectId) return;
            try {
                await accountKv.set(LAST_PROJECT_KEY, projectId, {
                    expectedVersion: entry ? entry.version : 'absent',
                    signal,
                });
                return;
            } catch (error) {
                const conflict = typeof error === 'object'
                    && error !== null
                    && 'code' in error
                    && error.code === 'plugin_account_kv_conflict';
                if (!conflict) throw error;
            }
        }
    }, [accountKv, signal]);

    const changeProjectDraft = React.useCallback((value: Record<string, unknown>) => {
        projectEdited.current = true;
        setProjectDraft(value);
    }, []);
    const chooseProject = React.useCallback((value: Record<string, unknown>) => {
        projectEdited.current = true;
        const projectId = typeof value.projectId === 'string' ? value.projectId.trim() : '';
        if (projectId.length === 0) {
            setProjectIssue('Enter an existing Project ID.');
            return;
        }
        setProjectIssue(undefined);
        setCompletionNotice(undefined);
        setSelectedProjectId(projectId);
        void rememberProject(projectId).catch(() => {
            // Remembering is best effort; the chosen project is already open.
        });
    }, [rememberProject]);
    const header = (
        <ProjectTasksHeader
            projectDraft={projectDraft}
            projectIssue={projectIssue}
            onProjectDraftChange={changeProjectDraft}
            onProjectSubmit={chooseProject}
        />
    );

    return (
        <Screen safeArea>
            {selectedProjectId.length > 0 ? (
                <OpenProjectTasksList
                    key={selectedProjectId}
                    signal={signal}
                    projectId={selectedProjectId}
                    tasks={tasks}
                    header={header}
                    completionNotice={completionNotice}
                    onCompletionNoticeChange={setCompletionNotice}
                />
            ) : (
                <List
                    accessibilityLabel="Projects and Tasks"
                    style={{ flex: 1 }}
                    items={EMPTY_TASK_ROWS}
                    keyForItem={(row) => row.context.rowId}
                    header={<Stack gap="large">{header}</Stack>}
                    empty={(
                        <EmptyState
                            title="Choose a project"
                            description="Open tasks appear here after you enter an existing Project ID."
                        />
                    )}
                    renderItem={() => null}
                />
            )}
        </Screen>
    );
}

function ProjectsTasksSurface(context: RenderContext) {
    return <ProjectsTasksPanel signal={context.signal} />;
}

export const renderSurface: ReturnType<typeof defineUiSurface> = defineUiSurface(ProjectsTasksSurface);
