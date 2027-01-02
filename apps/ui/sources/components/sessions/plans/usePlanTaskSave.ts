import * as React from 'react';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import {
    InternalTaskCreateOutputSchema,
    InternalTaskListOutputSchema,
    InternalTaskMutationOutputSchema,
    InternalTaskReadOutputSchema,
    type InternalTaskPlanChangedSchema,
    type InternalTaskPlanCreateAppliedSchema,
    type InternalTaskPlanCreateInputSchema,
} from '@happier-dev/protocol/actions/internalTaskActions';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/invokeActionIdV1';
import { ActionInputIssueSchema } from '@happier-dev/protocol/actions/executor/actionInputValidation';
import { readTodoClaimedSessionIdV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { TriageTaskCreationDestinationV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { INTERNAL_TASK_EDIT_ACTION_ID_V1, INTERNAL_TASK_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { buildTriageEntryPageV1, INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from '@happier-dev/triage-protocol/v1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { Modal } from '@/modal';
import { registerActivePluginAccountDataChangeWatch } from '@/sync/api/plugins/data/pluginCollectionChangeWatch';
import { areServerAccountScopesEqual, readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { selectSessionDisplayNameSource, storage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSharedSessionMachineId } from '@/sync/ops/sessionMachineTarget';
import { resolveSessionOwnedByViewer, useSessionOwnedByViewer } from '@/components/sessions/shell/sessionViewStableSession';
import { resolveServerIdForSessionIdFromLocalCache } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerIdForSessionIdFromLocalCache';
import { HappyError } from '@/utils/errors/errors';
import { readSessionOwnTitle } from '@/utils/sessions/sessionUtils';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { readSessionPresentationSnapshotsBySessionId, type SessionPresentationSnapshotResult } from '@/sync/ops/sessionPendingNavigationDetails';
import { t } from '@/text';
import { recordSessionWorkEvent } from '@/sync/ops/sessions/sessionWorkEvents';

import { canCopyPlanTasks, canSavePlanTasks, type PlanTaskSaveState, type PlanVersionChange, type PlanTaskChoice } from './planTaskSaveState';
import { isPlanStepSettled, readOtherPlanStepClaim, readPlanStartTasks, takePlanTasks, taskFailure, type PlanStartTask } from './planTaskTakes';
import { isPlanBotSession, startSavedPlanBotStep } from './startSavedPlanBotStep';
import { buildPlanChangeRoute, isPlanChangeSourceKind } from './planChangeRoute';
import { projectPlanVersionPicture } from './planVersionPicture';
import { usePlanInputDelivery } from './useNativePlanTaskLinks';
import { giveSavedPlanStep, type PlanStepAssignment, type PlanStepAssignmentResult, type PlanStepAssignments, type SavedPlanStepAssignment } from './planStepAssignments';
import { usePlanTrackerPress } from './usePlanTrackerPress';

type PlanInput = ReturnType<typeof InternalTaskPlanCreateInputSchema.parse>['plan'];
type ListedTasks = Extract<ReturnType<typeof InternalTaskListOutputSchema.parse>, { status: 'ok' }>;
type OfferedPlan = Readonly<Omit<PlanInput, 'compare' | 'copy' | 'joins' | 'revision' | 'tasks'> & {
    serverId?: string | null;
    tasks: Readonly<PlanInput['tasks']>;
    visible: boolean;
    trackerDestination?: TriageTaskCreationDestinationV1;
    /** The plan was answered. Another card or device may have saved its Tasks just before. */
    answered?: boolean;
    /** A started offer follows the Tasks it saved while the card is presented. */
    started?: boolean;
    changePlanId?: string;
    deliveryKey?: string;
    begunTaskIds?: ReadonlySet<string>;
    /** A Work save selects from its pressed offer using the current Task list. */
    selectTasksBeforeSave?: (list: ListedTasks) =>
        readonly PlanInput['tasks'][number][] | Promise<readonly PlanInput['tasks'][number][]>;
}>;
type SavedPlanTasks = Pick<ReturnType<typeof InternalTaskPlanCreateAppliedSchema.parse>, 'jobTaskId' | 'tasks' | 'alreadySaved'>;
type ActionReply = ReturnType<typeof InternalTaskCreateOutputSchema.parse> | ReturnType<typeof InternalTaskReadOutputSchema.parse>;
type JobList = Extract<ReturnType<typeof InternalTaskListOutputSchema.parse>, { status: 'ok' }>;
type Operation = 'lookup' | 'check' | 'save' | 'copy' | 'compare' | 'revise';
type Review = Readonly<{ review: string; change: PlanVersionChange; useTasks?: PlanInput['useTasks'] }>;
type PlanTaskChoices = Extract<ActionReply, { status: 'task_choices' }>;
type Choice = Readonly<{
    planTaskId: string;
    title?: string;
    choices: readonly PlanTaskChoice[];
}>;
type ChoiceRequest = Readonly<{
    operation: Exclude<Operation, 'lookup'>;
    plan: PlanInput;
    prior: Presentation;
    shownChange?: PlanVersionChange;
    destination?: TriageTaskCreationDestinationV1;
    deferTrackerCopy?: (send: () => void) => void;
    pressedAccount?: ServerAccountScopeLifetime;
}>;
type Presentation = Readonly<{
    stepAssignments?: ReadonlyMap<string, PlanStepAssignmentResult>;
    savedAssignments?: ReadonlyMap<string, SavedPlanStepAssignment>;
    hasWorkToStart?: boolean;
    state: PlanTaskSaveState; saved?: SavedPlanTasks; openTaskId?: string; review?: string; useTasks?: PlanInput['useTasks']; taskChoice?: Choice }>;

const UNSAVED: Presentation = { state: { kind: 'unsaved' } };
const UNSURE: Presentation = { state: { kind: 'unsure' } };

/** Before any answer nobody knows that a saved job changed, so nothing says so. */
const notCompared = (prior: Presentation): Presentation => prior.state.kind === 'unsaved' ? prior
    : { state: { kind: 'changed', look: 'failed' }, openTaskId: prior.openTaskId };

function presentReply(reply: ActionReply | null, operation: Operation, prior = UNSAVED, review?: Review): Presentation | null {
    if (reply?.status === 'plan_applied') {
        const { jobTaskId, tasks, alreadySaved } = reply;
        const openTaskId = jobTaskId ?? tasks[0]?.taskId;
        const savedAssignments = new Map<string, SavedPlanStepAssignment>(tasks.flatMap(({ planTaskId, botId }) =>
            botId === undefined ? [] : [[planTaskId, { kind: 'bot', sessionId: botId }]]));
        return { state: { kind: 'saved', count: tasks.length }, savedAssignments,
            saved: { jobTaskId, tasks, ...(operation !== 'check' && alreadySaved ? { alreadySaved } : {}) }, openTaskId };
    }
    if (reply?.status === 'refused') {
        if (reply.reason === 'task_plan_changed' && 'jobTaskId' in reply) {
            const openTaskId = reply.jobTaskId;
            if (review) {
                return { state: { kind: 'changed', change: review.change }, openTaskId, review: review.review, useTasks: review.useTasks };
            }
            if (operation === 'compare' || operation === 'revise') {
                return { state: { kind: 'changed', look: 'failed' }, openTaskId };
            }
            return { state: { kind: 'changed' }, openTaskId };
        }
        if (reply.reason === 'task_plan_deleted') return { state: { kind: 'deleted' } };
        if (operation === 'revise' && reply.reason === 'task_has_discussion' && 'taskId' in reply && prior.state.kind === 'changed') {
            const change = prior.state.change;
            const discussed = change?.gone.find(({ id }) => id === reply.taskId);
            if (change && discussed) {
                return { ...prior, state: { kind: 'changed', change: {
                    ...change, gone: change.gone.filter(task => task !== discussed), keeps: [...(change.keeps ?? []), discussed],
                } } };
            }
        }
        if (operation === 'revise' && prior.state.kind === 'changed' && prior.state.change) {
            return { ...prior, state: { kind: 'changed', change: { ...prior.state.change, refused: reply.reason } } };
        }
        if (operation === 'compare') return notCompared(prior);
        if (operation === 'lookup') return null;
        if (operation === 'check') return reply.reason === 'task_plan_not_saved' ? { state: { kind: 'absent' } } : UNSURE;
        return { state: { kind: 'refused', reason: reply.reason } };
    }
    if (operation === 'compare') return notCompared(prior);
    return operation === 'lookup' ? null : UNSURE;
}

function projectReview(
    plan: PlanInput,
    comparison: NonNullable<ReturnType<typeof InternalTaskPlanChangedSchema.parse>['comparison']>,
    list: JobList,
    job: Readonly<{ ownerAccountId: string; jobTaskId: string }>,
    jobTitle: string | undefined,
    before: PlanVersionChange | undefined,
): Review {
    const todos = new Map(list.todos.flatMap(todo =>
        (todo.ownerAccountId ?? list.scope.accountId) === job.ownerAccountId ? [[todo.id, todo]] : []));
    const milestones = plan.milestones ?? [];
    const phases = new Map(milestones.flatMap(({ id, title }) => id === undefined ? [] : [[id, title]]));
    const added = new Set(comparison.added);
    const named = (ids: readonly string[]) => ids.flatMap(id => {
        const title = todos.get(id)?.title;
        return title ? [{ id, title }] : [];
    });
    // Finished work isn't changed either, but nobody has to be told that it goes on.
    const goesOn = named(comparison.underWay.filter(id => !todos.get(id)?.done));
    const underWay = new Set(comparison.underWay);
    return { review: comparison.review, useTasks: plan.useTasks, change: {
        added: plan.tasks.flatMap(({ id, title, milestoneId }) => {
            if (!added.has(id)) return [];
            const phase = milestoneId === undefined ? undefined : phases.get(milestoneId);
            return [{ id, title, ...(phase ? { phase } : {}) }];
        }),
        addedPhases: comparison.addedPhases.flatMap(position => milestones[position]?.title ?? []),
        gone: named(comparison.removable),
        goesOn,
        rearranged: new Set([...comparison.dependenciesChanged, ...comparison.moved, ...(comparison.detailsChanged ?? [])]).size,
        ...(jobTitle ? { job: jobTitle } : {}),
        picture: projectPlanVersionPicture({ list, ...job, plan, comparison }),
        ...(before ? { readAgain: { began: before.gone.flatMap(({ id, title }) => underWay.has(id) ? [title] : []), goneBefore: before.gone.length } } : {}),
    } };
}

/** What another look at the saved job may still replace. */
function awaitsLookup(state: Presentation['state'], followsSaved: boolean): boolean {
    return state.kind === 'unsaved' || (state.kind === 'changed' && !state.change && !state.look) || (followsSaved && state.kind === 'saved');
}

/** Steps routed elsewhere keep their dependent work out of the lead's Start. */
function selectLeadSteps(
    saved: SavedPlanTasks['tasks'], offered: Readonly<PlanInput['tasks']>,
    routedElsewhere: (planTaskId: string, taskId: string) => boolean, settled: ReadonlySet<string>,
) {
    const excluded = new Set(saved.flatMap(({ planTaskId, taskId }) =>
        routedElsewhere(planTaskId, taskId) ? [planTaskId] : []));
    if (!excluded.size && !settled.size) return undefined;
    const waiting = new Map<string, PlanStepAssignmentResult>();
    const unfinished = new Set(saved.filter(({ taskId }) => !settled.has(taskId)).map(({ planTaskId }) => planTaskId));
    for (let changed = true; changed;) {
        changed = false;
        for (const task of offered) {
            if (excluded.has(task.id) || ![...task.blockedBy ?? [], task.baseFromTaskId].some(id => id !== undefined && excluded.has(id))) continue;
            excluded.add(task.id);
            if (unfinished.has(task.id)) waiting.set(task.id, { kind: 'blocked', reason: 'blocker_not_terminal' });
            changed = true;
        }
    }
    const included = new Set([...unfinished].filter(id => !excluded.has(id)));
    return { included, waiting };
}

export type PlanTaskSaveOffer = {
    key: string;
    presented: Presentation;
    lookedUp?: 'open' | 'answered';
    lookup?: Promise<void>;
    lastWrite?: PlanInput;
    pressedAssignments?: PlanStepAssignments;
    assignmentOperation?: 'save' | 'copy' | 'revise';
    choiceRequest?: ChoiceRequest;
    checkUnconfirmedTake?: () => Promise<boolean>;
    pending?: Promise<SavedPlanTasks | null>;
};

/** Presents the bound Account's Task-owner answers for the offer currently on the card. */
export function usePlanTaskSave({ sessionId, serverId, source: { kind, id }, title, milestones, tasks, visible, answered, started, changePlanId, deliveryKey, begunTaskIds, selectTasksBeforeSave, trackerDestination: offeredDestination }: OfferedPlan) {
    const home = serverId ?? resolveServerIdForSessionIdFromLocalCache(sessionId);
    const { binding, executeCaptured, executeValue, isCurrent, ready, resolution } = useMountedActionExecution(home);
    const trackerPress = usePlanTrackerPress(executeCaptured, sessionId);
    const scope = resolution.kind === 'bound' ? resolution.scope : null;
    const accountId = scope?.accountId;
    const scopedServerId = scope?.serverId;
    const ownsTrackerOffer = useSessionOwnedByViewer(offeredDestination && scope ? sessionId : null, scopedServerId);
    const trackerDestination = ownsTrackerOffer ? offeredDestination : undefined;
    const hasPlan = tasks.length > 0 || Boolean(milestones?.length);

    // Include local Task ids since the writer returns a mapping for this particular offer.
    const offerKey = React.useMemo(() => JSON.stringify([home, scopedServerId, accountId, sessionId, kind, id, title, milestones, tasks, trackerDestination]),
        [home, scopedServerId, accountId, sessionId, kind, id, title, milestones, tasks, trackerDestination]);
    const account = binding ? readServerAccountScopeOwnerLifetime(binding) : null;
    const input = usePlanInputDelivery(deliveryKey ? account : null, sessionId, deliveryKey ?? '');
    const { taskSave: retained, refreshTaskSave } = input;
    const mountedOffer = React.useMemo<PlanTaskSaveOffer>(() => ({
        key: offerKey, presented: UNSAVED,
    }), [offerKey]);
    const offer = retained?.key === offerKey ? retained : mountedOffer;
    const active = React.useRef<PlanTaskSaveOffer | null>(null);
    React.useLayoutEffect(() => {
        active.current = offer;
        return () => { active.current = null; };
    }, [offer]);

    const [, setPublished] = React.useState<Presentation | null>(null);
    const known = offer.presented !== UNSAVED;
    const { state, saved = null, openTaskId, taskChoice, stepAssignments, savedAssignments, hasWorkToStart } = offer.presented;
    const publish = React.useCallback((value: Presentation) => {
        offer.presented = value;
        if (!refreshTaskSave(offer) && active.current === offer) setPublished(value);
    }, [offer, refreshTaskSave]);

    const readJobTitle = React.useCallback(() => {
        const lead = !title && scopedServerId ? selectSessionDisplayNameSource(storage.getState(), sessionId, scopedServerId) : null;
        return title || (lead && readSessionOwnTitle(lead)) || undefined;
    }, [sessionId, title, scopedServerId]);
    const makePlan = React.useCallback((copy = false, tracking = false): PlanInput => {
        const jobTitle = readJobTitle();
        return { sessionId, source: { kind, id }, tasks: [...tasks], ...(milestones ? { milestones } : {}),
            ...(jobTitle ? { title: jobTitle } : {}), ...(copy ? { copy: true } : {}),
            ...(tracking ? { trackerCopy: true } : {}) };
    }, [sessionId, kind, id, tasks, milestones, readJobTitle]);

    const ask = React.useCallback(async (plan: PlanInput, read: boolean, pressedAccount?: ServerAccountScopeLifetime): Promise<ActionReply | null> => {
        try {
            if (read) {
                if (!pressedAccount) return InternalTaskReadOutputSchema.parse(await executeValue('tasks.internal.read', { plan }));
                const result = await executeCaptured(pressedAccount, 'tasks.internal.read', { plan });
                requireActionSuccess(result);
                return InternalTaskReadOutputSchema.parse(result.result);
            }
            const options = { confirmed: true, retainEffectResult: true } as const;
            if (!pressedAccount) {
                return InternalTaskCreateOutputSchema.parse(await executeValue('tasks.internal.create', { plan }, options));
            }
            const result = await executeCaptured(pressedAccount, 'tasks.internal.create', { plan }, options);
            requireActionSuccess(result);
            return InternalTaskCreateOutputSchema.parse(result.result);
        } catch (error) {
            if (error instanceof HappyError && error.code) {
                const { issues } = readRecord(error.details);
                // Older Action owners sent schema validation issues before dispatch without an effect flag.
                const rejectedInput = error.effectAttempted === undefined && error.code === 'invalid_parameters'
                    && Array.isArray(issues) && issues.length > 0 && issues.every(issue => ActionInputIssueSchema.safeParse(issue).success);
                if (error.effectAttempted === false || rejectedInput) return { status: 'refused', reason: error.code };
            }
            // The Task owner may have committed even when its reply could not be read.
            return null;
        }
    }, [executeCaptured, executeValue]);

    const readReview = React.useCallback(async (
        plan: PlanInput, reply: ActionReply | null, ownerAccountId: string, before: PlanVersionChange | undefined,
    ): Promise<Review | undefined> => {
        if (reply?.status !== 'refused' || reply.reason !== 'task_plan_changed' || !('comparison' in reply) || !reply.comparison) return;
        try {
            // The whole list: only it carries the job itself, its phases and the order it was saved in.
            const list = InternalTaskListOutputSchema.parse(await executeValue(INTERNAL_TASK_LIST_ACTION_ID_V1, {}));
            if (list.status !== 'ok') return;
            // Without the job's name the comparison still stands.
            const jobTitle = list.todos.find(task => task.id === reply.jobTaskId && (task.ownerAccountId ?? list.scope.accountId) === ownerAccountId)?.title;
            return projectReview(plan, reply.comparison, list, { ownerAccountId, jobTaskId: reply.jobTaskId }, jobTitle, before);
        } catch {
            return undefined;
        }
    }, [executeValue]);

    const readChoices = React.useCallback(async (choices: PlanTaskChoices['choices']): Promise<readonly PlanTaskChoice[]> => {
        try {
            const list = InternalTaskListOutputSchema.parse(await executeValue(INTERNAL_TASK_LIST_ACTION_ID_V1, {}));
            if (list.status !== 'ok') return choices;
            const todos = new Map(list.todos.map(todo => [JSON.stringify([todo.ownerAccountId ?? list.scope.accountId, todo.id]), todo]));
            return choices.map(choice => {
                const todo = todos.get(JSON.stringify([choice.task.ownerAccountId, choice.task.taskId]));
                if (!todo) return choice;
                const claimed = todo.state === 'started' && !todo.group ? readTodoClaimedSessionIdV1(todo) : undefined;
                const sessionId = todo.attemptBinding?.sessionId ?? todo.lastReturned?.by.sessionId
                    ?? (todo.assignee?.kind === 'session' ? todo.assignee.sessionId : undefined);
                return { ...choice, facts: { state: todo.state, updatedAt: todo.updatedAt, createdAt: todo.createdAt,
                    ...(sessionId === undefined ? {} : { sessionId }),
                    ...(claimed === undefined ? {} : { claim: { sessionId: claimed, readiness: todo.readiness } }) } };
            });
        } catch {
            // Their titles still let the person choose.
            return choices;
        }
    }, [executeValue]);

    const readOfferedPlan = React.useEffectEvent(async (seen: Presentation) => {
        const savedTasks = started && seen.state.kind === 'saved' ? seen.saved?.tasks : undefined;
        const reply = savedTasks ? null : await ask(makePlan(), true);
        const presented = savedTasks ? seen : presentReply(reply, 'lookup');
        if (answered && kind === 'session_plan_offer'
            && (reply?.status === 'refused' && reply.reason === 'task_plan_not_saved'
                || reply?.status === 'plan_applied' && !reply.tasks.length)) {
            return { ...(presented ?? UNSAVED), savedAssignments: new Map<string, SavedPlanStepAssignment>() };
        }
        const mappedTasks = savedTasks ?? (reply?.status === 'plan_applied' ? reply.tasks : undefined);
        const readScope = reply?.status === 'plan_applied' ? reply.scope : scope;
        if (!presented || !mappedTasks?.length || !readScope) return presented;
        try {
            const { selected, outside, assignments } = await readPlanStartTasks(executeValue, mappedTasks.map(({ taskId }) => taskId), readScope, sessionId);
            const savedAssignments = new Map<string, SavedPlanStepAssignment>();
            for (const { planTaskId, taskId } of mappedTasks) {
                const assignment = assignments.get(taskId);
                if (assignment) savedAssignments.set(planTaskId, assignment);
            }
            if (answered && kind === 'session_plan_offer') {
                const settled = new Set(selected.filter(isPlanStepSettled).map(todo => todo.id));
                const selection = selectLeadSteps(mappedTasks, tasks, (planTaskId, taskId) => {
                    const assignment = savedAssignments.get(planTaskId);
                    return outside.has(taskId) || (assignment !== undefined && assignment.kind !== 'returned' && !settled.has(taskId));
                }, settled);
                let stepAssignments = selection?.waiting;
                if (savedTasks) for (const [planTaskId, result] of seen.stepAssignments ?? []) {
                    if (result.kind === 'refused' || result.kind === 'uncertain'
                        || (result.kind === 'blocked' && result.reason !== 'blocker_not_terminal')) {
                        (stepAssignments ??= new Map()).set(planTaskId, result);
                    }
                }
                return { ...presented, savedAssignments, stepAssignments,
                    hasWorkToStart: (selection?.included.size ?? mappedTasks.length) > 0 };
            }
            return { ...presented, savedAssignments,
                hasWorkToStart: answered || kind === 'session_work' ? undefined : selected.some(todo =>
                    !isPlanStepSettled(todo) && !outside.has(todo.id) && assignments.get(todo.id)?.kind !== 'bot' && !readOtherPlanStepClaim(todo, sessionId)) };
        } catch {
            // An unreadable projection leaves the existing Start check available.
            return presented;
        }
    });
    const hasTasks = tasks.length > 0;
    const followsSaved = started === true && hasTasks;
    const canLookup = awaitsLookup(state, followsSaved);
    React.useEffect(() => {
        // Catch up on a hidden card's Tasks or plan change when the person comes back.
        if (!visible && (followsSaved || (state.kind === 'changed' && canLookup))) offer.lookedUp = undefined;
        if (!visible || !binding || !ready || !hasPlan || !canLookup) return;
        const moment = answered ? 'answered' : 'open';
        let disposed = false;
        let queued = false;
        const lookup = (): void => {
            const seen = offer.presented;
            if (disposed || active.current !== offer || !isCurrent() || !awaitsLookup(seen.state, followsSaved)) return;
            const refreshAfter = offer.lookup ?? (followsSaved ? offer.pending : undefined);
            if (refreshAfter) {
                if (!queued) {
                    queued = true;
                    const refresh = () => {
                        queued = false;
                        lookup();
                    };
                    void refreshAfter.then(refresh, refresh);
                }
                return;
            }
            offer.lookedUp = moment;
            offer.lookup = readOfferedPlan(seen).then(presented => {
                if (active.current !== offer || !isCurrent()) return;
                if (followsSaved && (offer.pending || offer.presented !== seen)) {
                    // A Take can be released before its Start returns. Read the resulting Task.
                    lookup();
                    return;
                }
                if (offer.presented === seen) publish(presented ?? { ...seen });
            }).finally(() => { offer.lookup = undefined; });
        };
        const watch = (!answered || followsSaved) && hasTasks && kind !== 'session_work'
            ? registerActivePluginAccountDataChangeWatch({
                pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
                selection: { kind: 'internalTasks' },
                lifetime: binding,
                onInvalidated: change => {
                    const saved = followsSaved ? offer.presented.saved : undefined;
                    if (saved && change?.tasks.length && !change.tasks.some(address =>
                        address.ownerAccountId === binding.scope.accountId && saved.tasks.some(({ taskId }) => taskId === address.taskId))) return;
                    lookup();
                },
            })
            : null;
        if (offer.lookedUp !== moment) lookup();
        return () => {
            disposed = true;
            watch?.dispose();
        };
    }, [visible, answered, binding, ready, hasPlan, hasTasks, kind, offer, state.kind, followsSaved, canLookup, isCurrent, publish]);

    const giveSteps = React.useCallback(async (
        account: ServerAccountScopeLifetime, saved: SavedPlanTasks, plan: PlanInput,
        only?: string, previous?: Presentation['stepAssignments'], missingOnly = false,
    ) => {
        if (!offer.pressedAssignments?.size) return previous;
        const outcomes = new Map(previous);
        const controller = new AbortController();
        const retirement = account.onRetire(() => controller.abort());
        const read = createFrontDoorActionExecute();
        try {
            for (const { planTaskId, taskId } of saved.tasks) {
                if (!account.isCurrent() || (active.current && active.current !== offer)) break;
                if (only !== undefined && only !== planTaskId) continue;
                const pick = offer.pressedAssignments.get(planTaskId);
                const prior = outcomes.get(planTaskId);
                if (pick?.kind !== 'person' || prior?.kind === 'given' || (missingOnly && prior)) continue;
                const task = plan.tasks.find(({ id }) => id === planTaskId);
                // Only a new part without an outside Task to adopt was offered with a direct edit grant.
                const share = (offer.assignmentOperation === 'save' || offer.assignmentOperation === 'copy') &&
                    task?.about === undefined && plan.useTasks?.[planTaskId] === undefined &&
                    !(prior && 'grantApplied' in prior && prior.grantApplied);
                const result = await giveSavedPlanStep((action, input, signal) => action === 'tasks.internal.read'
                    ? read(action, input, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                        serverId: account.scope.serverId, expectedAccountId: account.scope.accountId, signal })
                    : executeCaptured(account, action, input, { confirmed: true, retainEffectResult: true, signal }),
                { scope: account.scope, address: { taskId, ownerAccountId: account.scope.accountId },
                    personId: pick.id, share, recover: true,
                    keepExistingAssignment: only !== undefined }, controller.signal);
                outcomes.set(planTaskId, prior && 'grantApplied' in prior && prior.grantApplied && 'grantApplied' in result
                    ? { ...result, grantApplied: true } : result);
            }
            return outcomes;
        } finally {
            retirement.dispose();
        }
    }, [executeCaptured, offer]);

    const run = React.useCallback((
        operation: Exclude<Operation, 'lookup'>, shownChange?: PlanVersionChange, pressedAccount?: ServerAccountScopeLifetime,
        pressedTasks?: Readonly<PlanInput['tasks']>, ownsSession?: boolean, retry?: ChoiceRequest, assignments?: PlanStepAssignments,
        shownDestination?: TriageTaskCreationDestinationV1, deferTrackerCopy?: (send: () => void) => void,
    ): Promise<SavedPlanTasks | null> => {
        const selectTasks = operation === 'save' && !retry ? selectTasksBeforeSave : undefined;
        // The press can outlive the view while the Run owner answers. An updated offer still supersedes this view.
        const ownsOffer = active.current === offer || (pressedAccount && active.current === null);
        const canBuildPlan = hasPlan || selectTasks || pressedTasks?.length || (operation === 'check' && offer.lastWrite);
        if (!ownsOffer || !canBuildPlan) return Promise.resolve(null);
        if (!binding || !(pressedAccount ? pressedAccount.isCurrent() : isCurrent())) {
            if (operation === 'save' && !offer.pending && canSavePlanTasks(offer.presented.state)) publish({ state: { kind: 'refused', reason: 'task_scope_mismatch' } });
            return Promise.resolve(null);
        }
        if (offer.pending) return offer.pending;
        if (offer.presented.taskChoice && !retry) return Promise.resolve(null);
        const prior = retry?.prior ?? offer.presented;
        const { state, saved, review, useTasks } = prior;
        if (operation === 'save' && state.kind === 'saved') return Promise.resolve(saved ?? null);

        const comparing = operation === 'compare';
        const reading = comparing || operation === 'check';
        const destination = reading ? undefined : retry ? retry.destination
                : shownDestination === trackerDestination && (!pressedAccount || areServerAccountScopesEqual(pressedAccount.scope, binding.scope))
                    ? shownDestination : undefined;
        let plan: PlanInput;
        if (retry) {
            plan = retry.plan;
        } else if (operation === 'revise') {
            if (state.kind !== 'changed' || !shownChange || state.change !== shownChange || review === undefined) return Promise.resolve(null);
            plan = { ...makePlan(false, destination !== undefined), ...(pressedTasks ? { tasks: [...pressedTasks] } : {}), ...(useTasks === undefined ? {} : { useTasks }), revision: { review, remove: shownChange.gone.map(({ id }) => id) } };
        } else if (operation === 'compare') {
            if (state.kind !== 'unsaved' && (state.kind !== 'changed' || state.change)) return Promise.resolve(null);
            plan = { ...makePlan(false, false), compare: true };
        } else if (operation === 'check') {
            if (state.kind !== 'unsure') return Promise.resolve(null);
            // Recover the exact input of the unconfirmed write, including a copy or revision.
            plan = offer.lastWrite ?? makePlan();
        } else if (operation === 'copy') {
            if (!canCopyPlanTasks(state)) return Promise.resolve(null);
            plan = makePlan(true, destination !== undefined);
            if (pressedTasks) plan = { ...plan, tasks: [...pressedTasks] };
        } else {
            if (!canSavePlanTasks(state)) return Promise.resolve(null);
            const pressedPlan = makePlan(false, destination !== undefined);
            plan = pressedTasks ? { ...pressedPlan, tasks: [...pressedTasks] } : pressedPlan;
        }

        if (!retry && (operation === 'save' || operation === 'copy' || operation === 'revise')) {
            offer.pressedAssignments = assignments;
            offer.assignmentOperation = operation;
            if (assignments?.size) {
                plan = { ...plan, tasks: plan.tasks.map(task => {
                    const choice = assignments.get(task.id);
                    return choice?.kind === 'bot' ? { ...task, botId: choice.id } : task;
                }) };
            }
        }
        const bindBegunTasks = !reading && !retry && begunTaskIds?.size && plan !== offer.lastWrite;
        if (!reading && !selectTasks && !bindBegunTasks) offer.lastWrite = plan;
        const inFlight: Presentation = comparing
            ? { state: { kind: 'changed', look: 'reading' }, openTaskId: prior.openTaskId }
            : { state: { kind: reading ? 'checking' : 'saving' }, saved: reading ? saved : undefined, stepAssignments: prior.stepAssignments };
        publish(inFlight);
        const account = pressedAccount ?? readServerAccountScopeOwnerLifetime(binding);
        let sendTrackerCopy: (() => void) | undefined;
        const request = async (): Promise<Presentation | null> => {
            if (selectTasks) {
                try {
                    const list = InternalTaskListOutputSchema.parse(await executeValue(INTERNAL_TASK_LIST_ACTION_ID_V1, {}));
                    if (active.current !== offer || !isCurrent()) return null;
                    if (list.status !== 'ok' || !areServerAccountScopesEqual(list.scope, binding.scope)) {
                        return { state: { kind: 'refused', reason: 'task_content_unavailable' } };
                    }
                    const selected = await selectTasks(list);
                    if (active.current !== offer || !isCurrent()) return null;
                    if (selected.length === 0) return { state: { kind: 'saved', count: 0 }, saved: { tasks: [] } };
                    plan = { ...plan, tasks: [...selected] };
                    offer.lastWrite = plan;
                } catch {
                    return { state: { kind: 'refused', reason: 'task_content_unavailable' } };
                }
            }
            if (bindBegunTasks) {
                const owned = ownsSession ?? await resolveSessionOwnedByViewer(sessionId, account);
                if (owned === null) return { state: { kind: 'refused', reason: 'task_scope_mismatch' } };
                if (owned) plan = { ...plan, tasks: plan.tasks.map(task => begunTaskIds.has(task.id)
                    ? { ...task, work: { state: 'working', attempt: { sessionId } } }
                    : task) };
                offer.lastWrite = plan;
            }
            const reply = await ask(plan, reading, pressedAccount);
            if (destination && reply?.status === 'plan_applied' && reply.jobTaskId
                && reply.trackerCopyTasks?.length && account.isCurrent()) {
                const { jobTaskId, trackerCopyTasks } = reply;
                sendTrackerCopy = () => trackerPress.send(account, jobTaskId, destination, { automatic: trackerCopyTasks });
            }
            if (reply?.status === 'task_choices' && reply.planTaskId !== undefined) {
                const planTaskId = reply.planTaskId;
                const task = plan.tasks.find(({ id }) => id === planTaskId);
                if (task) return { ...prior, state: { kind: 'choosing', title: task.title }, taskChoice: { planTaskId, title: task.title, choices: await readChoices(reply.choices) } };
            }
            const review = comparing || operation === 'revise'
                ? await readReview(plan, reply, binding.scope.accountId, operation === 'revise' ? shownChange : undefined) : undefined;
            return presentReply(reply, operation, prior, review) ?? UNSURE;
        };
        const pending = request().then(async result => {
            if (!result) return null;
            if (operation === 'check' && result.saved && offer.checkUnconfirmedTake) {
                if (await offer.checkUnconfirmedTake()) offer.checkUnconfirmedTake = undefined;
                else result = UNSURE;
            }
            if (operation === 'check') {
                result = result.state.kind === 'unsure' ? prior : { ...result, stepAssignments: prior.stepAssignments };
            }
            // Another offer or Account never gets this answer. Leaving the page keeps it, so a pressed Start still goes on.
            if ((active.current !== null && active.current !== offer) || !account.isCurrent()) return null;
            if (comparing && offer.presented !== inFlight) return null;
            offer.choiceRequest = result.taskChoice ? { operation, plan, prior, shownChange, pressedAccount, destination, deferTrackerCopy } : undefined;
            if (!reading && result.saved) {
                const stepAssignments = await giveSteps(account, result.saved, plan, undefined, prior.stepAssignments);
                result = { ...result, stepAssignments };
                if ((active.current !== null && active.current !== offer) || !account.isCurrent()) return null;
            }
            if (plan.revision && !offer.pressedAssignments?.size && result.state.kind !== 'unsure' && !result.taskChoice) offer.lastWrite = undefined;
            publish(result);
            const savedWork = result.saved;
            if (plan.source.kind === 'session_work' && !reading && savedWork?.tasks.length
                && !plan.tasks.every(({ id }) => savedWork.alreadySaved?.includes(id))) {
                const taskIds = savedWork.tasks.map(({ taskId }) => taskId).sort();
                const identity = JSON.stringify(['happier.session-work-tasks-saved.v1', plan.sessionId, taskIds]);
                recordSessionWorkEvent({
                    lifetime: account, leadSessionId: plan.sessionId, kind: 'saved_as_tasks', helpers: [],
                    key: `saved_as_tasks:${bytesToHex(sha256(utf8ToBytes(identity)))}`,
                });
            }
            return result.state.kind === 'unsure' ? null : savedWork ?? null;
        }).finally(() => {
            offer.pending = undefined;
            if (sendTrackerCopy) {
                if (deferTrackerCopy) deferTrackerCopy(sendTrackerCopy);
                else sendTrackerCopy();
            }
        });
        offer.pending = pending;
        return pending;
    }, [binding, offer, isCurrent, hasPlan, publish, ask, makePlan, readReview, readChoices, executeValue, selectTasksBeforeSave, begunTaskIds, sessionId, giveSteps, trackerDestination, trackerPress.send]);

    const chooseTask = React.useCallback((task: PlanTaskChoice['task']) => {
        const { taskChoice } = offer.presented;
        const request = offer.choiceRequest;
        if (!taskChoice || !request || !taskChoice.choices.some(choice =>
            choice.task.ownerAccountId === task.ownerAccountId && choice.task.taskId === task.taskId)) return Promise.resolve(null);
        const plan = { ...request.plan, useTasks: { ...request.plan.useTasks, [taskChoice.planTaskId]: task } };
        return run(request.operation, request.shownChange, request.pressedAccount, undefined, undefined, { ...request, plan }, undefined, undefined, request.deferTrackerCopy);
    }, [offer, run]);
    const cancelTaskChoice = React.useCallback(() => {
        const request = offer.choiceRequest;
        if (!request || active.current !== offer || !isCurrent()) return;
        offer.choiceRequest = undefined;
        offer.lastWrite = undefined;
        publish(request.prior);
    }, [isCurrent, offer, publish]);

    const chooseSavedStepAgent = React.useCallback(async (
        planTaskId: string, agent: NonNullable<PlanInput['tasks'][number]['agent']>,
    ): Promise<boolean> => {
        const prior = offer.presented;
        const saved = prior.saved;
        const task = saved?.tasks.find(row => row.planTaskId === planTaskId);
        const shown = prior.savedAssignments?.get(planTaskId);
        if (!binding || !task || !saved || !isCurrent() || offer.pending || prior.state.kind !== 'saved'
            || shown?.kind !== 'bot') return false;
        const account = readServerAccountScopeOwnerLifetime(binding);
        const { taskId } = task;
        const choose = async () => {
            try {
                const found = await executeCaptured(account, 'tasks.internal.read', { taskId });
                requireActionSuccess(found);
                const row = InternalTaskReadOutputSchema.parse(found.result);
                if (row.status !== 'applied') throw taskFailure('reason' in row ? row.reason : 'task_read_unavailable');
                if (row.todo.assignee?.kind !== 'bot' || row.todo.assignee.botId !== shown.sessionId) {
                    throw taskFailure('task_version_conflict');
                }
                const expectedVersion = row.todo.version;
                if (expectedVersion === undefined) throw taskFailure('task_version_unavailable');
                const changed = await executeCaptured(account, INTERNAL_TASK_EDIT_ACTION_ID_V1, {
                    taskId, expectedVersion, fields: { planAgent: agent },
                }, { confirmed: true, retainEffectResult: true });
                requireActionSuccess(changed);
                const { clearedHold: _clearedHold, ...mutation } = readRecord(changed.result);
                const edited = InternalTaskMutationOutputSchema.safeParse(mutation);
                if (!edited.success) throw taskFailure('task_write_unconfirmed');
                if (edited.data.status !== 'applied') throw taskFailure('reason' in edited.data ? edited.data.reason : 'task_write_unavailable');
                if (!account.isCurrent() || (active.current && active.current !== offer)) return null;
                const current = offer.presented;
                const savedAssignments = new Map(current.savedAssignments);
                savedAssignments.delete(planTaskId);
                const stepAssignments = new Map(current.stepAssignments);
                stepAssignments.delete(planTaskId);
                const pressedAssignments = new Map(offer.pressedAssignments);
                pressedAssignments.delete(planTaskId);
                offer.pressedAssignments = pressedAssignments;
                const savedAgent = edited.data.todo.planWorker?.agent;
                const retained = { ...saved, tasks: saved.tasks.map(row => row === task
                    ? { planTaskId, taskId, agent: savedAgent } : row) };
                publish({ ...current, saved: retained, savedAssignments, stepAssignments });
                return retained;
            } catch (error) {
                if (account.isCurrent() && active.current === offer) {
                    const reason = readActionErrorCodeV1(error) ?? 'task_write_unconfirmed';
                    Modal.alert(taskFailure(reason).message, reason);
                }
                return null;
            }
        };
        offer.pending = choose().finally(() => { offer.pending = undefined; });
        return await offer.pending !== null;
    }, [binding, executeCaptured, isCurrent, offer, publish]);

    const runPlanTakes = React.useCallback(async (
        account: ServerAccountScopeLifetime, ownsSession: boolean, rows: SavedPlanTasks['tasks'],
        select: (outside: ReadonlySet<string>, settled: ReadonlySet<string>, otherClaim: boolean) => ReadonlySet<string> | undefined,
        picks?: ReadonlyMap<string, Pick<PlanStepAssignment, 'kind' | 'id'>>, deferBots?: true,
    ) => {
        const read = createFrontDoorActionExecute();
        const controller = new AbortController();
        const signal = controller.signal;
        const retirement = account.onRetire(() => controller.abort());
        let startBots: ((signal: AbortSignal) => Promise<void>) | undefined;
        async function routeSteps(selected: readonly PlanStartTask[], outside: ReadonlySet<string>) {
            const holders = new Map(selected.flatMap(todo => {
                const session = readOtherPlanStepClaim(todo, sessionId);
                return session && !isPlanStepSettled(todo) ? [[todo.id, session] as const] : [];
            }));
            const botIds = new Map([...picks ?? []].flatMap(([planTaskId, pick]) =>
                pick.kind === 'bot' ? [[planTaskId, pick.id] as const] : []));
            const byTaskId = new Map(selected.map(todo => [todo.id, todo]));
            for (const { planTaskId, taskId } of rows) {
                const todo = byTaskId.get(taskId);
                if (todo?.assignee?.kind === 'bot' && !isPlanStepSettled(todo) && !holders.has(taskId)
                    && !picks?.has(planTaskId)) botIds.set(planTaskId, todo.assignee.botId);
            }
            const holderIds = ownsSession ? [...holders.values()] : [];
            const sessionIds = [...new Set([...holderIds, ...(botIds.size ? [sessionId] : []), ...botIds.values()])];
            const sessions: ReadonlyMap<string, SessionPresentationSnapshotResult> = sessionIds.length
                ? await readSessionPresentationSnapshotsBySessionId(account.scope, sessionIds, { isCurrent: account.isCurrent, signal })
                : new Map();
            const assignedElsewhere = new Set([...outside, ...holders.keys(),
                ...selected.filter(todo => todo.assignee?.kind === 'bot').map(todo => todo.id)]);
            const settled = new Set(selected.filter(isPlanStepSettled).map(todo => todo.id));
            // An unexpected claim still gets the existing Task-taken refusal if this press cannot proceed.
            const otherClaim = ownsSession && holderIds.some(holder => !isPlanBotSession(sessions.get(holder)));
            const retained = select(assignedElsewhere, settled, otherClaim);
            if (!botIds.size) return retained;
            const planSession = sessions.get(sessionId);
            const preferredMachineId = planSession?.kind === 'available'
                ? readSharedSessionMachineId(planSession.session) ?? resolveSessionMachineId(readSessionOwnerMetadataView(planSession.session))
                : null;
            const executeBotStart: Parameters<typeof startSavedPlanBotStep>[0] = async (action, input, signal) => {
                if (action === INTERNAL_TASK_EDIT_ACTION_ID_V1) {
                    return executeCaptured(account, action, input, { confirmed: true, retainEffectResult: true, signal });
                }
                const [{ captureLazyActionAccountContext }, { resolveUiAccountActionReceiverMachineId }] = await Promise.all([
                    import('@/sync/ops/actions/actionAccountContext'),
                    import('@/sync/ops/actions/accountActionDeps'),
                ]);
                const receiverAccount = await captureLazyActionAccountContext(account.scope.serverId, signal, undefined, account.scope);
                try {
                    const receiver = await resolveUiAccountActionReceiverMachineId(receiverAccount, {
                        actionId: ACTION_INVOKE_ACTION_ID_V1, actionExecutionTarget: 'daemon', input, signal,
                        context: { surface: 'ui', authority: 'present_user', serverId: account.scope.serverId },
                    }, preferredMachineId ?? undefined);
                    if (typeof receiver !== 'string') return receiver;
                    return await executeCaptured(account, ACTION_INVOKE_ACTION_ID_V1, input, {
                        confirmed: true, retainEffectResult: true, signal,
                        externalActionTarget: { kind: 'machine', machineId: receiver },
                    });
                } finally {
                    receiverAccount.dispose();
                }
            };
            startBots = async signal => {
                const outcomes = new Map(offer.presented.stepAssignments);
                const byPlanTaskId = new Map(rows.map(({ planTaskId, taskId }) => [planTaskId, taskId]));
                for (const [planTaskId, botId] of botIds) {
                    if (outcomes.get(planTaskId)?.kind === 'given') continue;
                    if (!account.isCurrent() || (active.current && active.current !== offer)) break;
                    const taskId = byPlanTaskId.get(planTaskId);
                    const todo = taskId === undefined ? undefined : byTaskId.get(taskId);
                    if (!todo) continue;
                    outcomes.set(planTaskId, await startSavedPlanBotStep(executeBotStart, account, todo, botId,
                        sessions.get(botId), outside.has(todo.id), outcomes.get(planTaskId), signal));
                }
                if (account.isCurrent() && (!active.current || active.current === offer)) {
                    publish({ ...offer.presented, stepAssignments: outcomes });
                }
            };
            if (!deferBots) await startBots(signal);
            return retained;
        }
        try {
            const taken = await takePlanTasks(async (action, input) => {
                if (!account.isCurrent()) throw taskFailure('task_scope_mismatch');
                // Reads belong to the pressed Start, which already retains its save across navigation.
                const result = action === 'tasks.internal.read' || action === 'tasks.internal.list'
                    ? await read(action, input, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                        serverId: account.scope.serverId, expectedAccountId: account.scope.accountId, signal })
                    : await executeCaptured(account, action, input, { confirmed: true, retainEffectResult: true });
                requireActionSuccess(result);
                return result.result;
            }, sessionId, { kind, id }, ownsSession, rows.map(({ taskId }) => taskId), check => {
                if (active.current !== null && active.current !== offer) return;
                offer.checkUnconfirmedTake = check;
                const { saved, stepAssignments } = offer.presented;
                // Start on an offer has the save receipt even if the lead Take reply is lost.
                publish({ ...UNSURE, saved: deferBots ? saved : undefined, stepAssignments });
            }, routeSteps);
            if (!taken) return null;
            return { ...taken, startBots: deferBots && startBots ? async () => {
                const release = new AbortController();
                const retire = account.onRetire(() => release.abort());
                try {
                    await startBots?.(release.signal);
                } finally {
                    retire.dispose();
                }
            } : undefined };
        } finally {
            retirement.dispose();
        }
    }, [executeCaptured, id, kind, offer, publish, sessionId]);

    const retryBotId = (stepId: string) => {
        const saved = offer.presented.savedAssignments?.get(stepId);
        if (saved?.kind === 'bot') return saved.sessionId;
        const picked = offer.pressedAssignments?.get(stepId);
        return picked?.kind === 'bot' ? picked.id : undefined;
    };

    const canRetryStepAssignment = (stepId: string) => {
        const { saved, stepAssignments } = offer.presented;
        if (!saved?.tasks.some(row => row.planTaskId === stepId)) return false;
        const result = stepAssignments?.get(stepId);
        if (retryBotId(stepId)) return result?.kind === 'refused'
            || (!result && offer.presented.savedAssignments?.get(stepId)?.kind === 'bot');
        return result?.kind === 'refused' || result?.kind === 'uncertain'
            || (!result && offer.pressedAssignments?.get(stepId)?.kind === 'person');
    };

    const retryStepAssignment = async (stepId: string, selection?: PlanStepAssignment) => {
        const prior = offer.presented;
        const saved = prior.saved;
        if (active.current !== offer || !binding || !isCurrent() || offer.pending || !saved || !canRetryStepAssignment(stepId)) return;
        const account = readServerAccountScopeOwnerLifetime(binding);
        const botId = selection?.kind === 'bot' ? selection.id : retryBotId(stepId);
        if (botId) {
            const work = runPlanTakes(account, false, saved.tasks.filter(row => row.planTaskId === stepId),
                () => undefined, new Map([[stepId, { kind: 'bot', id: botId }]]));
            offer.pending = work.then(() => saved).finally(() => { offer.pending = undefined; });
            await offer.pending;
            return;
        }
        offer.pending = giveSteps(account, saved, offer.lastWrite ?? makePlan(), stepId, prior.stepAssignments).then(stepAssignments => {
            if (active.current === offer && account.isCurrent()) publish({ ...prior, stepAssignments });
            return saved;
        }).finally(() => { offer.pending = undefined; });
        await offer.pending;
    };

    const prepareStart = React.useCallback(async (
        pressedAccount?: ServerAccountScopeLifetime, pressedTasks?: Readonly<PlanInput['tasks']>,
        assignments?: PlanStepAssignments, startKind: 'run' | 'native' | 'offer' | 'workflow' = 'run',
        shownDestination?: TriageTaskCreationDestinationV1,
    ) => {
        const accepted = startKind === 'offer' || startKind === 'workflow';
        const unavailable = () => {
            const { state, saved } = offer.presented;
            if (!accepted || state.kind === 'choosing') return null;
            if (state.kind === 'unsure') {
                if (saved) throw taskFailure('task_take_unavailable');
                // The Tasks row already explains the unconfirmed save.
                return null;
            }
            if (state.kind === 'refused') throw taskFailure(state.reason);
            throw new Error(t('errors.operationFailed'));
        };
        if (!binding || (offer.pending && offer.presented.state.kind === 'saved')) return unavailable();
        const account = pressedAccount ?? readServerAccountScopeOwnerLifetime(binding);
        const admitsBegun = begunTaskIds?.size ? await resolveSessionOwnedByViewer(sessionId, account) : undefined;
        if (admitsBegun === null) throw taskFailure('task_scope_mismatch');
        let sendTrackerCopy: (() => void) | undefined;
        const captureTrackerCopy = (send: () => void) => { sendTrackerCopy = send; };
        try {
            if (accepted && offer.presented.state.kind === 'unsure') await run('check', undefined, account);
            const alreadySaved = offer.presented.state.kind === 'saved';
            const saved = await run('save', undefined, pressedAccount, pressedTasks, admitsBegun, undefined, assignments, shownDestination, captureTrackerCopy);
            if (!saved) return unavailable();
            const picks = assignments?.size ? assignments : offer.pressedAssignments;
            const offered = pressedTasks ?? tasks;
            const releaseTracker = async () => {
                if (sendTrackerCopy) {
                    sendTrackerCopy();
                } else if (alreadySaved && shownDestination && shownDestination === trackerDestination && account.isCurrent()) {
                    // A prior Save or a Task choice may have completed before this press.
                    const savedPlan = offer.lastWrite ?? { ...makePlan(), tasks: [...offered] };
                    const reply = await ask({ ...savedPlan, trackerCopy: true }, true, account);
                    if (reply?.status === 'plan_applied' && reply.jobTaskId && reply.trackerCopyTasks?.length) {
                        trackerPress.send(account, reply.jobTaskId, shownDestination, { automatic: reply.trackerCopyTasks });
                    }
                }
            };
            if (startKind === 'workflow') {
                return { forAgent: saved, account, included: undefined, release: undefined, afterRelease: releaseTracker };
            }
            const owned = admitsBegun ?? await resolveSessionOwnedByViewer(sessionId, account);
            if (owned === null) throw taskFailure('task_scope_mismatch');
            if (offer.pending) return unavailable();
            const remaining = owned && begunTaskIds?.size
                ? saved.tasks.filter(({ planTaskId }) => !begunTaskIds.has(planTaskId))
                : saved.tasks;
            let included: ReadonlySet<string> | undefined;
            const select = (outside: ReadonlySet<string>, settled: ReadonlySet<string>, otherClaim: boolean) => {
                const selection = selectLeadSteps(saved.tasks, offered,
                    (planTaskId, taskId) => Boolean(picks?.has(planTaskId) || outside.has(taskId)), settled);
                if (!selection) return undefined;
                if (startKind === 'native' && otherClaim) throw taskFailure('task_claimed');
                if (accepted) {
                    const outcomes = new Map(offer.presented.stepAssignments);
                    for (const [id, result] of outcomes) {
                        if (!picks?.has(id) && result.kind === 'blocked' && result.reason === 'blocker_not_terminal') outcomes.delete(id);
                    }
                    for (const [id, waiting] of selection.waiting) outcomes.set(id, waiting);
                    publish({ ...offer.presented, stepAssignments: outcomes });
                }
                if (!selection.included.size && otherClaim) throw taskFailure('task_claimed');
                return selection.included;
            };
            const forAgent = () => included ? { tasks: saved.tasks.filter(({ planTaskId }) => included?.has(planTaskId)) } : saved;
            const start = (async () => {
                if (accepted && alreadySaved) {
                    const prior = offer.presented;
                    const stepAssignments = await giveSteps(account, saved, offer.lastWrite ?? makePlan(), undefined, prior.stepAssignments, true);
                    publish({ ...prior, stepAssignments });
                }
                return runPlanTakes(account, owned, remaining, (outside, settled, otherClaim) => {
                    included = select(outside, settled, otherClaim);
                    return included && new Set(remaining.filter(({ planTaskId }) => included?.has(planTaskId)).map(({ taskId }) => taskId));
                }, picks, accepted ? true : undefined);
            })();
            offer.pending = start.then(() => saved, () => null).finally(() => { offer.pending = undefined; });
            try {
                const taken = await start;
                if (!taken) return unavailable();
                if (!accepted && included?.size === 0) return null;
                const { startBots, ...claims } = taken;
                const afterRelease = accepted ? async () => {
                    await startBots?.();
                    await releaseTracker();
                } : undefined;
                return { ...claims, forAgent: owned ? forAgent() : null, included, account, afterRelease };
            } finally {
                await offer.pending;
            }
        } finally {
            // Dispatch only after this press's assignments and claims have settled.
            if (!accepted) sendTrackerCopy?.();
        }
    }, [ask, binding, giveSteps, makePlan, publish, run, runPlanTakes, sessionId, begunTaskIds, offer, tasks, trackerDestination, trackerPress.send]);

    // Task pages show the App's own Account; a plan on another Home has none to open here.
    const appScope = useActiveServerAccountScope();
    const inApp = areServerAccountScopesEqual(appScope, scope);
    const taskHref = React.useCallback((taskId: string) => accountId && inApp
        ? buildPluginAppPageRoutePath(buildTriageEntryPageV1({ source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, accountId) }))
        : null, [accountId, inApp]);
    const openHref = openTaskId ? taskHref(openTaskId) : null;
    const readSavedTasks = async (pressedAccount: ServerAccountScopeLifetime) => {
        if (!offer.presented.saved) await offer.lookup;
        if (!pressedAccount.isCurrent()) return [];
        const saved = offer.presented.saved;
        if (saved) return saved.tasks;
        const reply = await ask(makePlan(), true, pressedAccount);
        return reply?.status === 'plan_applied' ? reply.tasks : [];
    };
    const shownChange = state.kind === 'changed' ? state.change : undefined;
    return {
        hasWorkToStart, savedAssignments,
        state, saved, taskChoice, chooseTask, cancelTaskChoice, stepAssignments, canRetryStepAssignment, retryStepAssignment, trackerPress, trackerDestination,
        /** Somebody has answered whether this plan is saved. */
        known,
        lookupPending: visible && hasPlan && !known && (ready || resolution.kind === 'resolving'),
        account, input, offer,
        /** The Account is bound, so a save can be sent. */
        ready,
        draftAddress: JSON.stringify([sessionId, kind, id]),
        prepareStart,
        readSavedTasks,
        chooseSavedStepAgent,
        openHref,
        taskHref,
        /** Its own page says what a new version does to the saved job. */
        changeHref: state.kind === 'changed' && isPlanChangeSourceKind(kind) ? buildPlanChangeRoute({ sessionId, serverId: home, source: { kind, id: changePlanId ?? id } }) : null,
        save: React.useCallback((pressedAccount?: ServerAccountScopeLifetime, pressedTasks?: Readonly<PlanInput['tasks']>, assignments?: PlanStepAssignments, shownDestination?: TriageTaskCreationDestinationV1) =>
            run('save', undefined, pressedAccount, pressedTasks, undefined, undefined, assignments, shownDestination), [run]),
        check: React.useCallback(() => run('check'), [run]),
        saveAsNew: React.useCallback((pressedAccount?: ServerAccountScopeLifetime, pressedTasks?: Readonly<PlanInput['tasks']>, assignments?: PlanStepAssignments, shownDestination?: TriageTaskCreationDestinationV1) =>
            run('copy', undefined, pressedAccount, pressedTasks, undefined, undefined, assignments, shownDestination), [run]),
        compare: React.useCallback(async () => { await run('compare'); }, [run]),
        useNewVersion: React.useCallback((pressedTasks?: Readonly<PlanInput['tasks']>, assignments?: PlanStepAssignments, shownDestination?: TriageTaskCreationDestinationV1) =>
            run('revise', shownChange, undefined, pressedTasks, undefined, undefined, assignments, shownChange?.added.length ? shownDestination : undefined), [run, shownChange]),
    };
}
