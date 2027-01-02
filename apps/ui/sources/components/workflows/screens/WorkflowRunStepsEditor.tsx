import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { WorkflowRunEditorV1, WorkflowRunGetResultV1, WorkflowRunUpdateRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { classifyWorkflowHoldV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { isWorkflowActionApprovalInvocationV1, isWorkflowAdmissionReviewInvocationV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { findWorkflowBlock, findWorkflowBlockListRef, getWorkflowBlockList, moveWorkflowBlock, removeWorkflowBlock, updateWorkflowBlock, walkWorkflowBlocks, workflowListOwnerId, type WorkflowBlockListRef } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { workflowDefinitionInvocationBlocksV1, type WorkflowBlock, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { useDestinationParams, useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useNavigation } from '@/components/appShell/workspace/destinationRoute';
import { dropHeldRunSteps, dropSettledRunSteps, holdRunSteps, readHeldRunSteps } from '@/components/experiments/experimentHeldChanges';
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
import { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition, resolveWorkflowIssueBlockId } from '@/sync/domains/workflows/workflowAuthoring';
import { workflowProducerReferenceLabel } from '@/sync/domains/workflows/workflowBlockLabel';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import type { WorkflowActionExecute } from '@/sync/domains/workflows/callWorkflowAction';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { createWorkflowRunRoute, readWorkflowRunId } from '@/sync/domains/workflows/workflowRunRoute';
import { subscribeVisibleWorkflowRunListInvalidation } from '@/sync/domains/workflows/workflowRunListInvalidation';
import { canLeaveOutWorkflowRunStep, isSameWorkflowRunStepChange, projectWorkflowRunStepEdits, putWorkflowRunStepChangeOn, readWorkflowRunHeldLaunch, readWorkflowRunListsTakingSteps, readWorkflowRunMissedResults, readWorkflowRunMovedSteps, readWorkflowRunMovesTaken, readWorkflowRunStepsBase, type WorkflowRunStepChange, type WorkflowRunStepsBase, withoutWorkflowRunSteps } from '@/sync/domains/workflows/workflowRunStepEdits';
import { publishOpenedWorkflowRunDetail } from '@/sync/engine/workflows/refreshWorkflowRun';
import { useServerScopedMachine } from '@/sync/store/hooks';
import { t } from '@/text';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';

import type { WorkflowStructuralEdit } from '../accessibility/workflowAnnouncementSelection';
import type { WorkflowBlockAction } from '../editor/WorkflowBlockActionsMenu';
import type { WorkflowDocumentPresentation, WorkflowDocumentStepSlots } from '../editor/workflowDocumentPresentation';
import { formatWorkflowIssueText } from '../editor/workflowIssueText';
import { createWorkflowEditorReadable } from '../editor/workflowEditorDraftStore';
import { useWorkflowEditorHistory } from '../editor/useWorkflowEditorHistory';
import type { WorkflowSaveConflict, WorkflowSaveStatusState } from '../editor/WorkflowSaveStatus';
import { describeWorkflowRunState } from '../presentation/workflowLifecyclePresentation';
import { formatWorkflowProblemMessage } from '../presentation/workflowProblemPresentation';
import { describeWorkflowStepsNotTaken } from '../presentation/workflowReviewUpdateRefusal';
import { presentWorkflowRunTitle, resolveWorkflowRunDisplayName } from '../presentation/workflowRunDisplayName';
import { readWorkflowStepEdits, useWorkflowStepEditLabels } from '../run/workflowStepEdits';
import { WorkflowAccountLifetimeProvider } from '../workflowAccountScope';
import { useWorkflowAuthoringHost } from './useWorkflowAuthoringHost';
import { hasMissingRecoveredActionInputs } from './useWorkflowDeviceDraft';
import { WorkflowEditorBody, type WorkflowEditorView } from './WorkflowEditorBody';

type AvailableEditor = Extract<WorkflowRunEditorV1, { kind: 'available' }>;
type OpenedRun = Readonly<{ detail: WorkflowRunGetResultV1; editor: AvailableEditor }>;
type ReadState = Readonly<{ kind: 'loading' }> | Readonly<{ kind: 'failed'; message: string }>
    | Readonly<{ kind: 'unavailable'; reason: Extract<WorkflowRunEditorV1, { kind: 'unavailable' }>['reason']; run: WorkflowRunGetResultV1['run'] }>
    | Readonly<{ kind: 'open'; opened: OpenedRun }>;

const selectMachineName = (machine: Machine | null): string | null => machine ? getMachineDisplayName(machine) : null;
const NO_FIELDS: NonNullable<WorkflowDocumentStepSlots['openFields']> = new Set();
const NO_STEPS: readonly string[] = [];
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
                    dropSettledRunSteps(detail, lifetime.scope);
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

type StepsProblem = Readonly<{ kind: 'needsNewStart'; blockIds: readonly string[]; begunBlockId?: string }> | Readonly<{ kind: 'failed'; reason: string;
    missedResults?: ReturnType<typeof readWorkflowRunMissedResults>;
    /** What is wrong with a step, in the words its own editor has for it. */
    stepIssues?: ReadonlyMap<string, string> }>
    /** The Run waits for an answer, and this change goes in with it. */
    | Readonly<{ kind: 'kept' }>;
/** What this person wrote, and the steps they take out of the Run with the next save. Those stay in the draft, in their place. */
type StepsDraft = Readonly<{ draft: WorkflowEditorDraft; leftOut: readonly string[] }>;

/** What a second person's new Agent step opens with until they change it. */
const HELD_STEP_FIELDS: NonNullable<WorkflowDocumentStepSlots['openFields']> = new Set(['instructions', 'engine', 'timeLimit', 'retryLimit']);

const stepIdsOf = (definition: WorkflowDefinitionV1) => walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition)).map(({ id }) => id);

const readEditorBase = ({ detail, editor }: OpenedRun): WorkflowRunStepsBase => readWorkflowRunStepsBase(detail, editor);

/** Whether a step of the Run asks somebody something. Its answer takes changed steps along; a date, an Action to allow or a pull request to let in doesn't. */
async function asksForAnswer(actions: Pick<ReturnType<typeof createWorkflowRunDetailActions>, 'listInvocations'>, runId: string): Promise<boolean> {
    const { invocationDetails = [] } = await actions.listInvocations({ runId, lifecycles: ['waiting_for_review'], includeContent: true });
    return invocationDetails.some(({ index, progress }) => progress?.blockKind === 'wait' && index.waitDateOnly !== true
        && !isWorkflowActionApprovalInvocationV1(index) && !isWorkflowAdmissionReviewInvocationV1(index)
        && classifyWorkflowHoldV1({ lifecycle: index.lifecycle, isCurrent: true, progress }) === 'awaiting_person');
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
    const [base, setBase] = React.useState(() => readEditorBase(opened));
    const baseRef = React.useRef(base);
    /** What this person changed before while the Run asked, where the Run doesn't have it yet. */
    const [before] = React.useState(() => {
        const held = readHeldRunSteps(runId, lifetime.scope);
        const put = held && putWorkflowRunStepChangeOn(held.change, base);
        return put ? { ...put, recovered: held.recovered, missing: held.omittedPrivateValues === true,
            kept: held.question === undefined && held.omittedPrivateValues !== true && detail.run.state === 'waiting_for_review' } : null;
    });
    const [draftStore] = React.useState(() => createWorkflowEditorReadable(draftOf(before?.shown ?? base.displayDefinition)));
    const [leftOut, setLeftOut] = React.useState(before?.leftOut ?? NO_STEPS);
    const leftOutRef = React.useRef(leftOut);
    const moveLeftOut = (next: readonly string[]) => { leftOutRef.current = next; setLeftOut(next); };
    const [changed, setChanged] = React.useState<readonly string[]>(before?.blockIds ?? NO_STEPS);
    /** This person's own new steps, until the Run has them. */
    const [added, setAdded] = React.useState(before?.added ?? NO_STEPS);
    /** The steps this person put in another place, until the Run has them there, and the ones they gave other settings. */
    const [moved, setMoved] = React.useState(before?.moved ?? NO_STEPS);
    const [settings, setSettings] = React.useState(before?.settings ?? NO_STEPS);
    /** The steps they took hold of, the last one at the end: of two that changed places, it is the one they moved. */
    const heldSteps = React.useRef<readonly string[]>(before?.moved ?? NO_STEPS);
    const follow = (edited: Readonly<Record<'blockIds' | 'added' | 'moved' | 'settings', readonly string[]>>) => {
        for (const [set, next] of [[setChanged, edited.blockIds], [setAdded, edited.added], [setMoved, edited.moved], [setSettings, edited.settings]] as const) {
            set(current => current.join('|') === next.join('|') ? current : next);
        }
    };
    const [saving, setSaving] = React.useState(false);
    const [savedAtMs, setSavedAtMs] = React.useState<number | null>(null);
    const [problem, setProblem] = React.useState<StepsProblem | null>(before?.kept ? { kind: 'kept' }
        : before?.missing ? { kind: 'failed', reason: t('workflows.save.deviceDraftPrivateValues') } : null);
    const [newer, setNewer] = React.useState<OpenedRun | null>(null);
    const request = React.useRef<Readonly<{ content: string; requestId: string }> | null>(null);

    const movedSince = (from: WorkflowDefinitionV1, to: WorkflowDefinitionV1) =>
        readWorkflowRunMovedSteps(from, to, new Set([...baseRef.current.leftOut, ...leftOutRef.current]), heldSteps.current);
    const written = (): WorkflowRunStepChange => {
        const seen = baseRef.current.displayDefinition;
        const edited = buildWorkflowDefinitionCandidate(draftStore.get());
        return { seen, edited, leftOut: leftOutRef.current, moved: movedSince(seen, edited) };
    };
    const edits = () => {
        const { seen, edited, leftOut: out, moved: placed } = written();
        return { ...projectWorkflowRunStepEdits(seen, edited, baseRef.current.definition, new Set(out), placed), moved: placed };
    };
    const moveBase = (next: WorkflowRunStepsBase) => { baseRef.current = next; setBase(next); };
    const restore = useEventCallback((next: StepsDraft) => {
        draftStore.set(next.draft);
        if (next.leftOut !== leftOutRef.current) moveLeftOut(next.leftOut);
        const edited = edits();
        follow(edited);
        // Everything taken back: nothing waits for an answer any more.
        if (edited.blockIds.length === 0) dropHeldRunSteps(runId, lifetime.scope);
        setProblem(null);
        setSavedAtMs(null);
    });
    const history = useWorkflowEditorHistory<StepsDraft>(runId, restore);
    const resetHistory = history.reset;
    const change = (next: StepsDraft, label: string, committed?: boolean) => {
        if (props.unavailable === null && history.record({ draft: draftStore.get(), leftOut: leftOutRef.current }, next, label, committed)) restore(next);
    };
    // Only the Run's own Account brings its Agents and models; anybody else uses what the Run already holds.
    const bringsOwnChoices = detail.run.ownerAccountId === lifetime.scope.accountId;
    const heldLaunch = React.useMemo(() => bringsOwnChoices ? null : readWorkflowRunHeldLaunch(base.definition), [base.definition, bringsOwnChoices]);
    /** A step that just came in starts from what the Run can give it. */
    const readyForRun = (draft: WorkflowEditorDraft): WorkflowEditorDraft => {
        const before = draftStore.get();
        const out = new Set([...baseRef.current.leftOut, ...leftOutRef.current]);
        return walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(draft)).reduce((next, block) =>
            block.kind !== 'step' || findWorkflowBlock(before, block.id) !== null ? next : updateWorkflowBlock(next, block.id, () => ({ ...block,
                // The step before it may be one this Run does without, which then returns nothing.
                input: block.input.filter(value => value.kind !== 'result' || !out.has(value.producer.blockId)),
                ...(heldLaunch?.execution === undefined ? {} : { execution: heldLaunch.execution }),
            })), draft);
    };
    const onChange = useEventCallback((draft: WorkflowEditorDraft, label: string = t('workflows.editor.history.edited'), committed?: boolean, edit?: WorkflowStructuralEdit) => {
        if (edit?.kind === 'reordered') heldSteps.current = [...heldSteps.current.filter(id => id !== edit.blockId), edit.blockId];
        change({ draft: readyForRun(draft), leftOut: leftOutRef.current }, label, committed);
    });
    const removeAdded = useEventCallback((blockId: string) => {
        const draft = draftStore.get();
        change({ draft: removeWorkflowBlock(draft, blockId).draft, leftOut: leftOutRef.current },
            t('workflows.editor.removedBlock', { block: workflowProducerReferenceLabel(draft, blockId) ?? blockId }), true);
    });
    const leaveOut = useEventCallback((blockId: string) => {
        const draft = draftStore.get();
        change({ draft, leftOut: [...leftOutRef.current, blockId] },
            t('workflows.editor.removedBlock', { block: workflowProducerReferenceLabel(draft, blockId) ?? blockId }), true);
    });
    const putBack = useEventCallback((blockId: string) => change({ draft: draftStore.get(),
        leftOut: leftOutRef.current.filter(id => id !== blockId) }, t('workflows.run.stepsEdit.putBack'), true));
    const dirty = changed.length > 0;
    // Nothing of their own yet, or the Run has all of it by now: the page follows the newest revision.
    React.useEffect(() => {
        if (saving || editor.revision <= baseRef.current.revision) return;
        const current = readEditorBase(opened);
        if (dirty) {
            if (putWorkflowRunStepChangeOn(written(), current) !== null) return;
            dropHeldRunSteps(runId, lifetime.scope);
            moveLeftOut(NO_STEPS);
            follow({ blockIds: NO_STEPS, added: NO_STEPS, moved: NO_STEPS, settings: NO_STEPS });
            setProblem(null);
            setSavedAtMs(Date.now());
        }
        moveBase(current);
        setNewer(null);
        draftStore.set(draftOf(current.displayDefinition));
        resetHistory();
    }, [dirty, opened, editor, resetHistory, saving]);
    const kept = problem?.kind === 'kept' && props.unavailable === null;
    // Somebody else may answer first. Then the change is this person's to save, like any other.
    React.useEffect(() => {
        if (!kept) return;
        let current = true;
        void asksForAnswer(actions, runId).then(asks => {
            if (current && !asks) setProblem(shown => shown?.kind === 'kept' ? null : shown);
        }, () => { /* What can't be read now is asked again with the Run's next change. */ });
        return () => { current = false; };
    }, [actions, kept, opened, runId]);

    const save = useEventCallback(async () => {
        if (saving || !dirty) return;
        if (before?.recovered && hasMissingRecoveredActionInputs(draftStore.get(), before.recovered)) {
            setProblem({ kind: 'failed', reason: t('workflows.save.deviceDraftPrivateValues') });
            return;
        }
        history.commit();
        const sent = written();
        const { definition, blockIds, added: adding } = edits();
        const taken = leftOutRef.current;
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
                    const displayDefinition = projectWorkflowRunStepEdits(sent.seen, sent.edited, sent.seen, undefined, sent.moved).definition;
                    const now = buildWorkflowDefinitionCandidate(draftStore.get());
                    const movedOn = movedSince(sent.edited, now);
                    const shown = projectWorkflowRunStepEdits(sent.edited, now, displayDefinition, undefined, movedOn);
                    moveBase({ revision: result.revision, definition, displayDefinition, leftOut: new Set([...baseRef.current.leftOut, ...taken]) });
                    const stillLeavingOut = leftOutRef.current.filter(blockId => !taken.includes(blockId));
                    moveLeftOut(stillLeavingOut);
                    // A Run never takes a step back in, nor one it got away again, so Undo ends where its steps changed.
                    if (taken.length > 0 || adding.length > 0) resetHistory();
                    const shownDraft = draftOf(shown.definition);
                    if (JSON.stringify(buildWorkflowDefinitionCandidate(shownDraft)) !== JSON.stringify(buildWorkflowDefinitionCandidate(draftStore.get()))) draftStore.set(shownDraft);
                    follow({ ...shown, blockIds: [...shown.blockIds, ...stillLeavingOut], moved: movedOn });
                    setSavedAtMs(Date.now());
                    dropHeldRunSteps(runId, lifetime.scope);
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
                        : adding.includes(result.blockId) ? { kind: 'needsNewStart', blockIds: [result.blockId] }
                        : { kind: 'needsNewStart', blockIds: [result.blockId], begunBlockId: result.blockId });
                    break;
                case 'unsupported_change': setProblem({ kind: 'needsNewStart', blockIds }); break;
                case 'coordinator_unavailable': {
                    const state = (await props.read())?.detail.run.state;
                    const asks = state === 'waiting_for_review' && await asksForAnswer(actions, runId);
                    if (!lifetime.isCurrent()) return;
                    if (asks) holdRunSteps(runId, lifetime.scope, sent);
                    // What was written meanwhile still has to be saved.
                    if (!asks) setProblem({ kind: 'failed', reason: describeWorkflowStepsNotTaken(state) });
                    else if (JSON.stringify(written()) === JSON.stringify(sent)) setProblem({ kind: 'kept' });
                    break;
                }
                case 'run_access_denied': setProblem({ kind: 'failed', reason: t('workflows.run.stepsEdit.notAllowed') }); break;
                case 'invalid_input': {
                    const sent = draftOf(definition);
                    setProblem({ kind: 'failed', reason: t('workflows.run.stepsEdit.notAccepted'),
                        missedResults: readWorkflowRunMissedResults(definition, result.issues ?? []),
                        stepIssues: new Map((result.issues ?? []).flatMap(issue => {
                            const blockId = resolveWorkflowIssueBlockId(sent, issue);
                            return blockId === null ? [] : [[blockId, formatWorkflowIssueText(issue, sent)] as const];
                        })) });
                    break;
                }
                default: result satisfies never;
            }
        } catch (error) {
            if (lifetime.isCurrent()) setProblem({ kind: 'failed', reason: formatWorkflowProblemMessage(error) });
        } finally {
            setSaving(false);
        }
    });
    const newerBase = React.useMemo(() => newer === null ? null : readEditorBase(newer), [newer]);
    const keepMine = useEventCallback(() => {
        if (newerBase === null) return;
        const mine = written();
        const rebased = projectWorkflowRunStepEdits(mine.seen, mine.edited, newerBase.displayDefinition, undefined, mine.moved).definition;
        moveBase(newerBase);
        setNewer(null);
        restore({ draft: draftOf(rebased), leftOut: leftOutRef.current.filter(blockId => !newerBase.leftOut.has(blockId)) });
        resetHistory();
    });
    const lastChange = newer?.detail.definitionRevisionHistory?.at(-1)?.attribution;
    const conflict = React.useMemo((): WorkflowSaveConflict | null => newerBase === null || !dirty ? null : {
        // A step somebody else took out meanwhile is missing there; one that was out before stands in both.
        currentDraft: draftOf(withoutWorkflowRunSteps(newerBase.displayDefinition,
            new Set([...newerBase.leftOut].filter(blockId => !baseRef.current.leftOut.has(blockId))))), currentRevision: null, onKeepMine: keepMine,
        ...(lastChange === undefined ? {} : { savedBy: { kind: 'person', accountId: lastChange.editorAccountId }, savedAt: lastChange.editedAtMs }),
    }, [dirty, keepMine, lastChange, newerBase]);

    const navigation = useNavigation();
    const guard = useUnsavedDraftNavigationGuard({ navigation, isDirty: dirty && !kept, onLeave: props.onBackToRun,
        // A change that was kept and that no answer took is discarded with the page's own.
        onDiscard: () => {
            const held = readHeldRunSteps(runId, lifetime.scope);
            if (held && isSameWorkflowRunStepChange(held.change, written(), baseRef.current)) dropHeldRunSteps(runId, lifetime.scope);
        }, tag: 'WorkflowRunStepsEditor.beforeRemove' });

    const stepEdits = React.useMemo(() => readWorkflowStepEdits(detail.definitionRevisionHistory, detail.authoredDefinition),
        [detail.authoredDefinition, detail.definitionRevisionHistory]);
    const editLabels = useWorkflowStepEditLabels(stepEdits, lifetime);
    const needsNewStart = problem?.kind === 'needsNewStart' && problem.blockIds.length === 1 ? problem.blockIds[0] : null;
    const begunBlockId = problem?.kind === 'needsNewStart' ? problem.begunBlockId : undefined;
    const missedResults = problem?.kind === 'failed' ? problem.missedResults : undefined;
    const stepIssues = problem?.kind === 'failed' ? problem.stepIssues : undefined;
    /** Whether some piece of the work still comes by this place of a draft. */
    const reached = React.useMemo(() => {
        const remaining = new Map(editor.steps.map(step => [step.blockId, step.remainingPieces]));
        // Every piece of the work has passed it, so nothing would come by a step put before it any more.
        const passed = (block: WorkflowBlock) => {
            const counts = walkWorkflowBlocks([block]).flatMap(({ id }) => remaining.get(id) ?? []);
            return counts.length > 0 && counts.every(count => count === 0);
        };
        return function stillReached(draft: WorkflowEditorDraft, list: WorkflowBlockListRef, index: number): boolean {
            if (getWorkflowBlockList(draft, list)?.slice(index).some(passed) === true) return false;
            const ownerId = workflowListOwnerId(list);
            const around = ownerId === undefined ? null : findWorkflowBlockListRef(draft, ownerId);
            return around === null || stillReached(draft, around, (getWorkflowBlockList(draft, around)?.findIndex(({ id }) => id === ownerId) ?? -1) + 1);
        };
    }, [editor.steps]);
    const addNew = React.useMemo((): WorkflowDocumentPresentation['add'] => {
        const listTakesSteps = readWorkflowRunListsTakingSteps(base.definition, detail.authoredDefinition);
        const lists = [{ kind: 'root' as const }, ...stepIdsOf(base.definition).flatMap(blockId => findWorkflowBlockListRef(base.definition, blockId) ?? [])];
        if (props.unavailable !== null || !lists.some(listTakesSteps)) return undefined;
        const needsNewStart = t('workflows.run.stepsEdit.needsNewStart');
        // An Agent's Run takes no further work of its own, and a second person may only use what the Run holds.
        const startsWork = detail.run.startedBy === 'agent' ? needsNewStart : null;
        const ownWork = startsWork ?? (bringsOwnChoices ? null : needsNewStart);
        return {
            offers: { step: startsWork ?? (bringsOwnChoices || heldLaunch !== null ? null : needsNewStart), action: ownWork, code: ownWork, wait: null },
            takes: (list, index) => listTakesSteps(list) && reached(draftStore.get(), list, index),
        };
    }, [base.definition, bringsOwnChoices, detail.authoredDefinition, detail.run.startedBy, draftStore, heldLaunch, props.unavailable, reached]);
    const moveSteps = React.useMemo((): WorkflowDocumentPresentation['move'] => {
        if (props.unavailable !== null) return undefined;
        const known = new Set(stepIdsOf(base.displayDefinition));
        const out = new Set([...base.leftOut, ...leftOut]);
        const runTakes = readWorkflowRunMovesTaken(detail.authoredDefinition);
        const sentOf = (draft: WorkflowEditorDraft) => withoutWorkflowRunSteps(buildWorkflowDefinitionCandidate(draft), out);
        const takes = (after: WorkflowEditorDraft, blockId: string): boolean => {
            const now = draftStore.get();
            const from = findWorkflowBlockListRef(now, blockId);
            const to = findWorkflowBlockListRef(after, blockId);
            if (from === null || to === null || out.has(blockId)) return false;
            const placeIn = (draft: WorkflowEditorDraft, list: WorkflowBlockListRef) => getWorkflowBlockList(draft, list)?.findIndex(({ id }) => id === blockId) ?? -1;
            const index = placeIn(after, to);
            if (placeIn(now, from) === index && workflowListOwnerId(from) === workflowListOwnerId(to) && from.kind === to.kind) return false;
            // Their own new step isn't the Run's yet: it goes wherever a new one may come in.
            if (!known.has(blockId)) return addNew?.takes(to, index) === true && reached(after, to, index);
            return reached(now, from, placeIn(now, from)) && reached(after, to, index) && runTakes(() => sentOf(now), () => sentOf(after), [from, to]);
        };
        return { dragScope: lifetime.scope, takes, offers: blockId => {
            const now = draftStore.get();
            return (['up', 'down'] as const).some(direction => {
                const after = moveWorkflowBlock(now, blockId, direction);
                return after !== now && takes(after, blockId);
            });
        } };
    }, [addNew, base, detail.authoredDefinition, draftStore, leftOut, lifetime.scope, props.unavailable, reached]);
    const documentPresentation = React.useMemo((): WorkflowDocumentPresentation => {
        const steps = new Map(editor.steps.map(step => [step.blockId, step]));
        const omitted = new Map(editor.omittedSteps?.map(step => [step.blockId, step.remainingPieces]));
        const { displayDefinition } = base;
        const out = new Set([...base.leftOut, ...leftOut]);
        // Everything inside a step goes with it.
        const staying = new Set(stepIdsOf(withoutWorkflowRunSteps(displayDefinition, out)));
        const gone = new Set(stepIdsOf(displayDefinition).filter(blockId => !staying.has(blockId)));
        const slots = new Map<string, WorkflowDocumentStepSlots>();
        const isNew = new Set(added);
        const isMoved = new Set(moved);
        const isSet = new Set(settings);
        // For how many pieces a new step still comes: as many as the step behind it. A list that isn't repeated runs once.
        const newStepCount = (blockId: string): number | null => {
            const draft = draftStore.get();
            const list = findWorkflowBlockListRef(draft, blockId);
            if (list === null) return null;
            if (list.kind === 'root') return 1;
            const siblings = getWorkflowBlockList(draft, list) ?? [];
            const next = siblings.slice(siblings.findIndex(({ id }) => id === blockId) + 1).find(({ id }) => !isNew.has(id) && !gone.has(id));
            return next === undefined ? null : steps.get(next.id)?.remainingPieces ?? null;
        };
        const ownStep = (blockId: string): WorkflowDocumentStepSlots => {
            const count = newStepCount(blockId);
            const refused = needsNewStart === blockId;
            const state = <Text testID={`${TEST_ID}-${blockId}-reach`} style={refused ? styles.warning : styles.fact}>{refused
                ? t('workflows.run.stepsEdit.needsNewStart')
                : count === null ? t('workflows.run.stepsEdit.newInRun') : t('workflows.run.stepsEdit.newInRunFor', { count })}</Text>;
            const problemText = refused ? t('workflows.run.stepsEdit.newStepRefused') : stepIssues?.get(blockId);
            const footer = problemText === undefined ? undefined : <Text testID={`${TEST_ID}-${blockId}-refused`} style={styles.warning}>{problemText}</Text>;
            const held = !bringsOwnChoices && findWorkflowBlock(draftStore.get(), blockId)?.kind === 'step';
            return {
                ownNew: held ? 'openFields' : 'whole',
                ...(held ? { openFields: HELD_STEP_FIELDS, openEngines: heldLaunch?.engines ?? [] } : {}),
                actions: props.unavailable !== null ? [] : [{ id: 'remove', label: t('common.remove'), destructive: true, onSelect: () => removeAdded(blockId) }],
                state, footer, cardFoot: <>{state}{footer}</>,
            };
        };
        return {
            editable: false,
            ...(addNew === undefined ? {} : { add: addNew }),
            ...(moveSteps === undefined ? {} : { move: moveSteps }),
            note: <Text style={styles.note}>{props.unavailable ?? t(addNew === undefined ? 'workflows.run.stepsEdit.note' : 'workflows.run.stepsEdit.noteAdd')}</Text>,
            outputNote: t('workflows.run.stepsEdit.outputOnRunPage'),
            step: blockId => {
                const known = slots.get(blockId);
                if (known !== undefined) return known;
                if (isNew.has(blockId)) {
                    const own = ownStep(blockId);
                    slots.set(blockId, own);
                    return own;
                }
                const step = steps.get(blockId);
                const isOut = gone.has(blockId);
                const begun = !base.leftOut.has(blockId) && (step?.remainingPieces === 0 || begunBlockId === blockId);
                const engines = step?.heldEngines ?? (bringsOwnChoices ? undefined : []);
                const open = props.unavailable === null && step !== undefined && !begun && !isOut
                    ? step.fields.filter(field => field !== 'literalInputs' && (field !== 'engine' || engines?.length !== 0)) : [];
                const count = (omitted.has(blockId) ? omitted.get(blockId) : step?.remainingPieces) ?? null;
                const reaches = count === null || count === 0 ? null : t('workflows.run.stepsEdit.reaches', { count });
                const removable = props.unavailable === null && step !== undefined && !begun && !isOut && canLeaveOutWorkflowRunStep(displayDefinition, blockId, out);
                const edited = editLabels.get(blockId);
                const words = begun ? t('workflows.run.stepsEdit.tooLate')
                    : needsNewStart === blockId ? t('workflows.run.stepsEdit.needsNewStart')
                    // Who took it out stands below as soon as the Run did.
                    : isOut && !leftOut.includes(blockId) ? edited === undefined ? t('workflows.run.stepsEdit.leftOut') : null
                    : isOut ?
                        count === null ? t('workflows.run.stepsEdit.leftOut') : t('workflows.run.stepsEdit.leftOutFor', { count })
                    // A step the Run only just took is read again in a moment.
                    : props.unavailable !== null || step === undefined && editor.revision < base.revision ? null
                    : isMoved.has(blockId) ? count === null
                        ? t(isSet.has(blockId) ? 'workflows.run.stepsEdit.movedChangedInRun' : 'workflows.run.stepsEdit.movedInRun')
                        : t(isSet.has(blockId) ? 'workflows.run.stepsEdit.movedChangedFor' : 'workflows.run.stepsEdit.movedFor', { count })
                    : open.length === 0 && !removable && moveSteps?.offers(blockId) !== true ? t('workflows.run.stepsEdit.fixed')
                    : reaches;
                const missed = missedResults?.get(blockId);
                const actions: readonly WorkflowBlockAction[] = props.unavailable === null && leftOut.includes(blockId)
                    ? [{ id: 'putBack', label: t('workflows.run.stepsEdit.putBack'), onSelect: () => putBack(blockId) }]
                    : !removable ? [] : [{ id: 'remove', label: t('workflows.run.stepsEdit.leaveOut'), destructive: true, onSelect: () => leaveOut(blockId) }];
                const state = words === null ? undefined : <Text testID={`${TEST_ID}-${blockId}-reach`}
                    style={needsNewStart === blockId ? styles.warning : styles.fact}>{words}</Text>;
                const footer = missed !== undefined
                    ? <Text testID={`${TEST_ID}-${blockId}-still-uses`} style={styles.warning}>{t(missed.later ? 'workflows.run.stepsEdit.usesLater' : 'workflows.run.stepsEdit.stillUses', {
                        step: workflowProducerReferenceLabel(draftStore.get(), missed.blockId) ?? missed.blockId })}</Text>
                    : begunBlockId === blockId && isMoved.has(blockId) ? <Text testID={`${TEST_ID}-${blockId}-refused`} style={styles.warning}>{t('workflows.run.stepsEdit.needsNewStartBody')}</Text>
                    : stepIssues?.has(blockId) ? <Text testID={`${TEST_ID}-${blockId}-refused`} style={styles.warning}>{stepIssues.get(blockId)}</Text>
                    : edited === undefined ? undefined : <Text testID={`${TEST_ID}-${blockId}-edited`} style={styles.fact}>{edited}</Text>;
                const next: WorkflowDocumentStepSlots = {
                    openFields: open.length === 0 ? NO_FIELDS : new Set(open),
                    ...(open.includes('engine') && engines !== undefined ? { openEngines: engines } : {}),
                    actions, leftOut: isOut, ...(isMoved.has(blockId) ? { moved: true } : {}), state, footer, cardFoot: state || footer ? <>{state}{footer}</> : undefined,
                };
                slots.set(blockId, next);
                return next;
            },
        };
    }, [addNew, added, base, begunBlockId, bringsOwnChoices, draftStore, editLabels, editor, heldLaunch, leaveOut, leftOut, missedResults, moved, moveSteps, needsNewStart, props.unavailable, putBack, removeAdded, settings, stepIssues]);

    const target = React.useMemo(() => {
        const project = detail.acceptedContext.workspaceTarget?.project;
        return project === undefined ? null : projectAcceptedWorkflowRunTarget(project);
    }, [detail.acceptedContext]);
    // A Run always has its Machine; one this person can't see is somebody else's, never "not chosen yet".
    const machineName = useServerScopedMachine(lifetime.scope.serverId, target?.machineId ?? null, selectMachineName)
        ?? (target === null ? null : t('workflows.editor.targetOtherMachine'));
    const host = useWorkflowAuthoringHost({ projectTarget: target, serverId: lifetime.scope.serverId });
    const authoringFacts = React.useMemo(() => bringsOwnChoices ? host.authoringFacts : { ...host.authoringFacts, othersWork: true as const },
        [bringsOwnChoices, host.authoringFacts]);
    const [selectedBlockId, setSelectedBlockId] = React.useState<string | null>(null);
    const [view, setView] = React.useState<WorkflowEditorView>('steps');
    const headerMeta = React.useMemo(() => [{ key: 'run', text: t('workflows.run.stepsEdit.action') }], []);
    const saveStatus: WorkflowSaveStatusState = saving ? { kind: 'saving' }
        : problem?.kind === 'failed' ? { kind: 'failed', reason: problem.reason }
        : kept ? { kind: 'saved', savedAtMs: null, reason: t('workflows.run.stepsEdit.keptForAnswer') }
        : dirty ? { kind: 'unsaved' } : { kind: 'saved', savedAtMs };
    return <WorkflowEditorBody
        accountLifetime={lifetime} draftStore={draftStore} onChange={onChange} history={history.controls} onCommitChange={history.commit}
        documentPresentation={documentPresentation} machineName={machineName} projectTarget={target}
        selectedBlockId={selectedBlockId} onSelectBlock={setSelectedBlockId} onCustomizeBlock={setSelectedBlockId}
        view={view} onChangeView={setView} headerMeta={headerMeta} onBack={guard.requestBack} onBackToRun={guard.requestBack}
        authoringFacts={authoringFacts} composerScope={host.composerScope}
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
