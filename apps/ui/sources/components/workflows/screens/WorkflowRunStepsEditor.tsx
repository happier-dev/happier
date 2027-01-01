import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { WorkflowRunEditorV1, WorkflowRunGetResultV1, WorkflowRunUpdateRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { projectWorkflowRunDefinitionRevisionV1 } from '@happier-dev/protocol/workflows/workflowRunRevisionV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { useDestinationParams, useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useNavigation } from '@/components/appShell/workspace/destinationRoute';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { projectAcceptedWorkflowRunTarget } from '@/sync/domains/workflows/projectAcceptedWorkflowRunTarget';
import { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import type { WorkflowActionExecute } from '@/sync/domains/workflows/callWorkflowAction';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { createWorkflowRunRoute, readWorkflowRunId } from '@/sync/domains/workflows/workflowRunRoute';
import { subscribeVisibleWorkflowRunListInvalidation } from '@/sync/domains/workflows/workflowRunListInvalidation';
import { projectWorkflowRunStepEdits } from '@/sync/domains/workflows/workflowRunStepEdits';
import { publishOpenedWorkflowRunDetail } from '@/sync/engine/workflows/refreshWorkflowRun';
import { useServerScopedMachine } from '@/sync/store/hooks';
import { t } from '@/text';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';

import type { WorkflowDocumentPresentation, WorkflowDocumentStepSlots } from '../editor/workflowDocumentPresentation';
import { createWorkflowEditorReadable } from '../editor/workflowEditorDraftStore';
import { useWorkflowEditorHistory } from '../editor/useWorkflowEditorHistory';
import type { WorkflowSaveConflict, WorkflowSaveStatusState } from '../editor/WorkflowSaveStatus';
import { describeWorkflowRunState } from '../presentation/workflowLifecyclePresentation';
import { formatWorkflowProblemMessage } from '../presentation/workflowProblemPresentation';
import { presentWorkflowRunTitle, resolveWorkflowRunDisplayName } from '../presentation/workflowRunDisplayName';
import { readWorkflowStepEdits, useWorkflowStepEditLabels } from '../run/workflowStepEdits';
import { WorkflowAccountLifetimeProvider } from '../workflowAccountScope';
import { useWorkflowAuthoringHost } from './useWorkflowAuthoringHost';
import { WorkflowEditorBody, type WorkflowEditorView } from './WorkflowEditorBody';

type AvailableEditor = Extract<WorkflowRunEditorV1, { kind: 'available' }>;
type OpenedRun = Readonly<{ detail: WorkflowRunGetResultV1; editor: AvailableEditor }>;
type ReadState = Readonly<{ kind: 'loading' }> | Readonly<{ kind: 'failed'; message: string }>
    | Readonly<{ kind: 'unavailable'; reason: Extract<WorkflowRunEditorV1, { kind: 'unavailable' }>['reason']; run: WorkflowRunGetResultV1['run'] }>
    | Readonly<{ kind: 'open'; opened: OpenedRun }>;

const selectMachineName = (machine: Machine | null): string | null => machine ? getMachineDisplayName(machine) : null;
const NO_FIELDS: NonNullable<WorkflowDocumentStepSlots['openFields']> = new Set();
const TEST_ID = 'workflow-run-steps-editor';

/** `/workflows/runs/<runId>?changeSteps=1`: the Workflow editor on a Run that is going on. */
export function WorkflowRunStepsEditorRoute(): React.ReactElement {
    const params = useDestinationParams<{ runId?: string | string[]; serverId?: string | string[] }>();
    const router = useDestinationRouter();
    const first = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value;
    const runId = readWorkflowRunId(first(params.runId));
    const serverId = first(params.serverId);
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const { binding } = useServerCredentialAccountScopeBinding(serverId ?? null);
    const lifetime = serverId ? binding : activeLifetime;
    if (runId === null || lifetime === null) return <EditorState kind="loading" title={t('common.loading')} />;
    return <WorkflowRunStepsEditor key={`${lifetime.scope.serverId}/${lifetime.scope.accountId}/${runId}`} runId={runId} lifetime={lifetime}
        onBackToRun={() => safeRouterBack({ router, fallbackHref: createWorkflowRunRoute(runId, lifetime.scope.serverId) })} />;
}

/** Reads what may change from the Run's owner and follows the Run, so a step that begins is no longer offered. */
export function WorkflowRunStepsEditor(props: Readonly<{
    runId: string;
    lifetime: ServerAccountScopeLifetime;
    onBackToRun: () => void;
    /** The Run detail client's own injected executor, for a specimen. */
    execute?: WorkflowActionExecute;
}>): React.ReactElement {
    const { runId, lifetime, execute } = props;
    const actions = React.useMemo(() => createWorkflowRunDetailActions({ accountLifetime: lifetime,
        ...(execute === undefined ? {} : { execute }) }), [execute, lifetime]);
    const [state, setState] = React.useState<ReadState>({ kind: 'loading' });
    const reading = React.useRef<{ again: boolean; done: Promise<OpenedRun | null> } | null>(null);
    // A Run that ends while somebody writes keeps their words on the page.
    const lastOpened = React.useRef<OpenedRun | null>(null);
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const read = useEventCallback((): Promise<OpenedRun | null> => {
        if (reading.current !== null) {
            reading.current.again = true;
            return reading.current.done;
        }
        const current = { again: false, done: Promise.resolve<OpenedRun | null>(null) };
        reading.current = current;
        current.done = (async () => {
            let opened: OpenedRun | null = null;
            try {
                do {
                    current.again = false;
                    const detail = await actions.getRun(runId, undefined, { includeEditableSteps: true }, { workflowRunUsageMode: 'summary_only' });
                    if (!mounted.current || !lifetime.isCurrent()) return null;
                    // The Run page shows the same Run, so it says who changed a step as soon as somebody goes back to it.
                    if (execute === undefined) publishOpenedWorkflowRunDetail(detail, lifetime.scope);
                    // The Run opened, but what may change in it could not be read.
                    if (detail.editor === undefined) throw new WorkflowActionError({ message: 'content_unavailable', rawCode: 'content_unavailable' });
                    opened = detail.editor.kind === 'available' ? { detail, editor: detail.editor } : null;
                    setState(detail.editor.kind === 'available' ? { kind: 'open', opened: { detail, editor: detail.editor } }
                        : { kind: 'unavailable', reason: detail.editor.reason, run: detail.run });
                } while (current.again);
            } catch (error) {
                opened = null;
                if (mounted.current && lifetime.isCurrent()) {
                    // An editor that opened keeps what it shows, also of a Run that ended; its next read or save says what is wrong.
                    setState(shown => lastOpened.current !== null ? shown : { kind: 'failed', message: formatWorkflowProblemMessage(error) });
                }
            } finally {
                reading.current = null;
            }
            return opened;
        })();
        return current.done;
    });
    React.useEffect(() => {
        void read();
        return subscribeVisibleWorkflowRunListInvalidation({
            lifetime, runId,
            isVisibleWindowLoaded: () => true,
            invalidate: () => { void read(); },
        });
    }, [lifetime, read, runId]);
    if (state.kind === 'open') lastOpened.current = state.opened;
    const backAction = { label: t('workflows.page.backToRun'), onPress: props.onBackToRun };
    if (state.kind === 'loading') return <EditorState kind="loading" title={t('common.loading')} />;
    if (state.kind === 'failed') return <EditorState kind="error" title={state.message} action={{ label: t('common.retry'), onPress: () => { void read(); } }} />;
    const unavailable = state.kind === 'unavailable'
        ? t(state.reason === 'run_access_denied' ? 'workflows.run.stepsEdit.notAllowed' : 'workflows.run.stepsEdit.ended') : null;
    if (lastOpened.current === null) {
        // Nothing is broken or unreachable here: somebody may only look, or the Run is over and shows how it ended.
        const mark = state.kind === 'unavailable' && state.reason !== 'run_access_denied' ? describeWorkflowRunState(state.run).marker : null;
        return <EditorState kind={mark === null ? 'denied' : 'empty'} {...(mark?.kind === 'icon' ? { iconName: mark.icon } : {})}
            title={unavailable ?? t('workflows.run.stepsEdit.ended')} action={backAction} />;
    }
    return <WorkflowAccountLifetimeProvider value={lifetime}>
        <OpenedStepsEditor {...props} opened={lastOpened.current} unavailable={unavailable} actions={actions} read={read} />
    </WorkflowAccountLifetimeProvider>;
}

function EditorState(props: Pick<React.ComponentProps<typeof SurfaceStateCard>, 'kind' | 'title' | 'action' | 'iconName'>): React.ReactElement {
    return <View style={styles.state}><SurfaceStateCard testID={`${TEST_ID}-state`} {...props} /></View>;
}

type StepsProblem = Readonly<{ kind: 'needsNewStart'; blockIds: readonly string[]; begunBlockId?: string }> | Readonly<{ kind: 'failed'; reason: string }>;

function readEditorBase(editor: AvailableEditor) {
    const settings = editor.steps.flatMap(({ blockId, loopLimits }) => loopLimits === undefined
        ? [] : [{ kind: 'loop' as const, blockId, ...loopLimits }]);
    // The draft shows what counts now. Save sends only the person's edits to the authored definition.
    return { revision: editor.revision, definition: editor.definition,
        displayDefinition: projectWorkflowRunDefinitionRevisionV1(editor.definition, settings) };
}

function OpenedStepsEditor(props: Readonly<{
    runId: string;
    lifetime: ServerAccountScopeLifetime;
    onBackToRun: () => void;
    opened: OpenedRun;
    /** Why nothing here can be changed any more; what was written stays readable. */
    unavailable: string | null;
    actions: ReturnType<typeof createWorkflowRunDetailActions>;
    read: () => Promise<OpenedRun | null>;
}>): React.ReactElement {
    const { runId, lifetime, opened, actions } = props;
    const { editor, detail } = opened;
    const { title: name } = presentWorkflowRunTitle(
        resolveWorkflowRunDisplayName(
            detail.displayMetadata === undefined ? undefined : { kind: 'available', value: detail.displayMetadata },
            detail.acceptedContext,
        ),
        { pending: false, state: detail.run.state },
    );
    const draftOf = (definition: WorkflowDefinitionV1) => buildWorkflowEditorDraftFromDefinition({ draftId: `run-steps:${runId}`, name, definition });
    /** The revision these edits stand on: the newest one, until there is something of the person's own to keep. */
    const [base, setBase] = React.useState(() => readEditorBase(editor));
    const baseRef = React.useRef(base);
    const [draftStore] = React.useState(() => createWorkflowEditorReadable(draftOf(base.displayDefinition)));
    const [changed, setChanged] = React.useState<readonly string[]>([]);
    const [saving, setSaving] = React.useState(false);
    const [savedAtMs, setSavedAtMs] = React.useState<number | null>(null);
    const [problem, setProblem] = React.useState<StepsProblem | null>(null);
    const [newer, setNewer] = React.useState<OpenedRun | null>(null);
    const request = React.useRef<Readonly<{ content: string; requestId: string }> | null>(null);

    const edits = () => projectWorkflowRunStepEdits(baseRef.current.displayDefinition,
        buildWorkflowDefinitionCandidate(draftStore.get()), baseRef.current.definition);
    const moveBase = (next: ReturnType<typeof readEditorBase>) => { baseRef.current = next; setBase(next); };
    const restore = useEventCallback((draft: WorkflowEditorDraft) => {
        draftStore.set(draft);
        const { blockIds } = edits();
        setChanged(current => current.join('|') === blockIds.join('|') ? current : blockIds);
        setProblem(null);
        setSavedAtMs(null);
    });
    const history = useWorkflowEditorHistory<WorkflowEditorDraft>(runId, restore);
    const resetHistory = history.reset;
    const onChange = useEventCallback((draft: WorkflowEditorDraft, label: string = t('workflows.editor.history.edited'), committed?: boolean) => {
        if (props.unavailable === null && history.record(draftStore.get(), draft, label, committed)) restore(draft);
    });
    const dirty = changed.length > 0;
    // Nothing of their own yet: the page follows the newest revision.
    React.useEffect(() => {
        if (dirty || saving || editor.revision <= baseRef.current.revision) return;
        const current = readEditorBase(editor);
        moveBase(current);
        setNewer(null);
        draftStore.set(draftOf(current.displayDefinition));
        resetHistory();
    }, [dirty, editor, resetHistory, saving]);

    const save = useEventCallback(async () => {
        if (saving || !dirty) return;
        history.commit();
        const written = buildWorkflowDefinitionCandidate(draftStore.get());
        const { definition, blockIds } = edits();
        const expectedRevision = baseRef.current.revision;
        // The same change asked again is the same request, so a lost answer never applies it twice.
        const content = JSON.stringify([expectedRevision, definition]);
        if (request.current?.content !== content) request.current = { content, requestId: randomUUID() };
        const update: WorkflowRunUpdateRequestV1 = { runId, requestId: request.current.requestId, expectedRevision, definition };
        setSaving(true);
        setProblem(null);
        try {
            const result = await actions.updateRunSteps(update);
            if (!lifetime.isCurrent()) return;
            switch (result.kind) {
                case 'accepted': {
                    // The page shows what went out, with whatever was written meanwhile on top.
                    const displayDefinition = projectWorkflowRunStepEdits(baseRef.current.displayDefinition, written).definition;
                    const shown = projectWorkflowRunStepEdits(written, buildWorkflowDefinitionCandidate(draftStore.get()), displayDefinition);
                    moveBase({ revision: result.revision, definition, displayDefinition });
                    const shownDraft = draftOf(shown.definition);
                    if (JSON.stringify(buildWorkflowDefinitionCandidate(shownDraft)) !== JSON.stringify(buildWorkflowDefinitionCandidate(draftStore.get()))) draftStore.set(shownDraft);
                    setChanged(shown.blockIds);
                    setSavedAtMs(Date.now());
                    void props.read();
                    break;
                }
                case 'stale_revision': {
                    const latest = await props.read();
                    if (!lifetime.isCurrent()) return;
                    if (latest !== null && latest.editor.revision > expectedRevision) setNewer(latest);
                    else setProblem({ kind: 'failed', reason: t('workflows.save.conflictTitle') });
                    break;
                }
                case 'needs_new_start':
                    setProblem(result.blockId === undefined ? { kind: 'needsNewStart', blockIds }
                        : { kind: 'needsNewStart', blockIds: [result.blockId], begunBlockId: result.blockId });
                    break;
                case 'unsupported_change': setProblem({ kind: 'needsNewStart', blockIds }); break;
                case 'coordinator_unavailable': setProblem({ kind: 'failed', reason: t('workflows.run.stepsEdit.computerAway') }); break;
                case 'run_access_denied': setProblem({ kind: 'failed', reason: t('workflows.run.stepsEdit.notAllowed') }); break;
                case 'invalid_input': setProblem({ kind: 'failed', reason: t('workflows.run.stepsEdit.notAccepted') }); break;
                default: result satisfies never;
            }
        } catch (error) {
            if (lifetime.isCurrent()) setProblem({ kind: 'failed', reason: formatWorkflowProblemMessage(error) });
        } finally {
            setSaving(false);
        }
    });
    const newerBase = React.useMemo(() => newer === null ? null : readEditorBase(newer.editor), [newer]);
    const keepMine = useEventCallback(() => {
        if (newerBase === null) return;
        const mine = buildWorkflowDefinitionCandidate(draftStore.get());
        const rebased = projectWorkflowRunStepEdits(baseRef.current.displayDefinition, mine, newerBase.displayDefinition).definition;
        moveBase(newerBase);
        setNewer(null);
        restore(draftOf(rebased));
        resetHistory();
    });
    const lastChange = newer?.detail.definitionRevisionHistory?.at(-1)?.attribution;
    const conflict = React.useMemo((): WorkflowSaveConflict | null => newerBase === null || !dirty ? null : {
        currentDraft: draftOf(newerBase.displayDefinition), currentRevision: null, onKeepMine: keepMine,
        ...(lastChange === undefined ? {} : { savedBy: { kind: 'person', accountId: lastChange.editorAccountId }, savedAt: lastChange.editedAtMs }),
    }, [dirty, keepMine, lastChange, newerBase]);

    const navigation = useNavigation();
    const guard = useUnsavedDraftNavigationGuard({ navigation, isDirty: dirty, onLeave: props.onBackToRun, tag: 'WorkflowRunStepsEditor.beforeRemove' });

    const stepEdits = React.useMemo(() => readWorkflowStepEdits(detail.definitionRevisionHistory), [detail.definitionRevisionHistory]);
    const editLabels = useWorkflowStepEditLabels(stepEdits, lifetime);
    const needsNewStart = problem?.kind === 'needsNewStart' && problem.blockIds.length === 1 ? problem.blockIds[0] : null;
    const begunBlockId = problem?.kind === 'needsNewStart' ? problem.begunBlockId : undefined;
    const documentPresentation = React.useMemo((): WorkflowDocumentPresentation => {
        const steps = new Map(editor.steps.map(step => [step.blockId, step]));
        const slots = new Map<string, WorkflowDocumentStepSlots>();
        return {
            editable: false,
            note: <Text style={styles.note}>{props.unavailable ?? t('workflows.run.stepsEdit.note')}</Text>,
            outputNote: t('workflows.run.stepsEdit.outputOnRunPage'),
            step: blockId => {
                const known = slots.get(blockId);
                if (known !== undefined) return known;
                const step = steps.get(blockId);
                const begun = step?.remainingPieces === 0 || begunBlockId === blockId;
                // Only the Run's own Account brings its Agents and models; anybody else picks from the list the Run gives.
                const engines = step?.heldEngines ?? (detail.run.ownerAccountId === lifetime.scope.accountId ? undefined : []);
                const open = props.unavailable === null && step !== undefined && !begun
                    ? step.fields.filter(field => field !== 'literalInputs' && (field !== 'engine' || engines?.length !== 0)) : [];
                const count = step?.remainingPieces ?? null;
                const words = begun ? t('workflows.run.stepsEdit.tooLate')
                    : needsNewStart === blockId ? t('workflows.run.stepsEdit.needsNewStart')
                    : props.unavailable !== null ? null
                    : open.length === 0 ? t('workflows.run.stepsEdit.fixed')
                    : count === null ? null : t('workflows.run.stepsEdit.reaches', { count });
                const edited = editLabels.get(blockId);
                const state = words === null ? undefined : <Text testID={`${TEST_ID}-${blockId}-reach`}
                    style={needsNewStart === blockId ? styles.warning : styles.fact}>{words}</Text>;
                const footer = edited === undefined ? undefined : <Text testID={`${TEST_ID}-${blockId}-edited`} style={styles.fact}>{edited}</Text>;
                const next: WorkflowDocumentStepSlots = {
                    openFields: open.length === 0 ? NO_FIELDS : new Set(open),
                    ...(open.includes('engine') && engines !== undefined ? { openEngines: engines } : {}),
                    state, footer, cardFoot: state || footer ? <>{state}{footer}</> : undefined,
                };
                slots.set(blockId, next);
                return next;
            },
        };
    }, [begunBlockId, detail.run.ownerAccountId, editLabels, editor, lifetime, needsNewStart, props.unavailable]);

    const target = React.useMemo(() => {
        const project = detail.acceptedContext.workspaceTarget?.project;
        return project === undefined ? null : projectAcceptedWorkflowRunTarget(project);
    }, [detail.acceptedContext]);
    // A Run always has its Machine; one this person can't see is somebody else's, never "not chosen yet".
    const machineName = useServerScopedMachine(lifetime.scope.serverId, target?.machineId ?? null, selectMachineName)
        ?? (target === null ? null : t('workflows.editor.targetOtherMachine'));
    const host = useWorkflowAuthoringHost({ projectTarget: target, serverId: lifetime.scope.serverId });
    const [selectedBlockId, setSelectedBlockId] = React.useState<string | null>(null);
    const [view, setView] = React.useState<WorkflowEditorView>('steps');
    const headerMeta = React.useMemo(() => [{ key: 'run', text: t('workflows.run.stepsEdit.action') }], []);
    const saveStatus: WorkflowSaveStatusState = saving ? { kind: 'saving' }
        : problem?.kind === 'failed' ? { kind: 'failed', reason: problem.reason }
        : dirty ? { kind: 'unsaved' } : { kind: 'saved', savedAtMs };
    return <WorkflowEditorBody
        accountLifetime={lifetime} draftStore={draftStore} onChange={onChange} history={history.controls} onCommitChange={history.commit}
        documentPresentation={documentPresentation} machineName={machineName} projectTarget={target}
        selectedBlockId={selectedBlockId} onSelectBlock={setSelectedBlockId} onCustomizeBlock={setSelectedBlockId}
        view={view} onChangeView={setView} headerMeta={headerMeta} onBack={guard.requestBack} onBackToRun={guard.requestBack}
        authoringFacts={host.authoringFacts} composerScope={host.composerScope}
        existingSessions={host.existingSessions} sessionOptionsStatus={host.sessionOptionsStatus}
        onSave={props.unavailable === null ? () => { void save(); } : undefined} savePending={saving}
        saveStatus={saveStatus} saveConflict={conflict}
        reviewNotice={problem?.kind === 'needsNewStart' ? <SurfaceStateCard size="line" lineLayout="notice" kind="warning"
            testID={`${TEST_ID}-needs-new-start`} title={t(begunBlockId === undefined ? 'workflows.run.stepsEdit.needsNewStart' : 'workflows.run.stepsEdit.tooLate')}
            {...(begunBlockId === undefined ? { reason: t('workflows.run.stepsEdit.needsNewStartBody') } : {})} />
            : savedAtMs !== null && !dirty ? <SurfaceStateCard size="line" lineLayout="notice" kind="success"
                testID={`${TEST_ID}-accepted`} title={t('workflows.run.stepsEdit.accepted')} /> : undefined}
        testIDPrefix={TEST_ID}
    />;
}

const styles = StyleSheet.create(theme => ({
    state: { flex: 1, justifyContent: 'center', padding: theme.space.s16 },
    note: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    fact: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    warning: { ...Typography.variant('meta', 'semiBold'), color: theme.colors.state.warning.foreground },
}));
