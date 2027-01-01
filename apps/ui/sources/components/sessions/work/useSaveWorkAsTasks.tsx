import * as React from 'react';
import type { InternalTaskListOutput } from '@happier-dev/protocol/actions/internalTaskActions';
import { ExecutionRunIntentSchema } from '@happier-dev/protocol/execution/runs/index';

import { readSessionManagedWorkflowRunFlow } from '@/components/workflows/run/useContextManagedWorkflowRuns';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { usePlanTaskSave } from '@/components/sessions/plans/usePlanTaskSave';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { projectWorkflowWorkTasks } from './projectWorkflowWorkTasks';
import type { SessionWorkSources } from './sessionWorkSources';
import { useLeadAgent } from './useLeadAgent';
import { WorkTasksSaved, type WorkTasksCounts } from './WorkTasksSaved';
import { useWorkSelection } from './workSelection';
import { useWorkTasksPress, type WorkTasksPlace, type WorkTasksPress } from './workTasksPress';
import { hasWorkTasksToSave, projectWorkTasksToSave, readWorkTaskSaveRuns, readWorkTasksAlreadyRepresented, type WorkTasksToSaveInput } from './workTasksToSave';
import { useWorkShowPreference, useWorkViewPreference } from './workViewPreference';

type Sources = Pick<SessionWorkSources, 'projection' | 'agentActivity' | 'operationBinding' | 'taskItems'>;
type Work = Pick<WorkTasksToSaveInput, 'sessionId' | 'projection' | 'readRunIntent'>;
type Offer = WorkTasksPress['offer'];

function countParts(parts: Offer['parts']): WorkTasksCounts {
    const count = (group: Offer['parts'][number]['group']) => parts.filter(part => part.group === group).length;
    return { needsYou: count('needs_you'), review: count('ready_for_review'), working: count('working'),
        waiting: count('waiting'), open: count('can_start') };
}

function readTaskDrafts(parts: Offer['parts']) {
    return parts.map(({ key, title, about, blockedBy, work, endedAttempt }) => ({
        id: key, title, ...(about ? { about } : {}), ...(blockedBy ? { blockedBy } : {}),
        ...(work ? { work } : {}), ...(endedAttempt ? { endedAttempt } : {}),
    }));
}

async function readPressedWorkflowParts({ sessionId, account, workflowRuns }: WorkTasksPress): Promise<Offer['parts']> {
    const controller = new AbortController();
    const retirement = account.onRetire(() => controller.abort());
    try {
        return (await Promise.all(workflowRuns.map(async run => projectWorkflowWorkTasks(
            run, sessionId, await readSessionManagedWorkflowRunFlow(run.runId, account, controller.signal),
        )))).flat();
    } finally {
        controller.abort();
        retirement.dispose();
    }
}

/** Saves what stood there at the press, once. A lost reply is checked with exactly that, never with newer work. */
function SaveWorkOnce(props: Readonly<{
    press: WorkTasksPress; finished: React.RefObject<boolean>; onAdded: () => void; onAgain: () => void; onClose: () => void;
}>) {
    const { press: { sessionId, serverId, account, offer }, finished, onAdded } = props;
    const router = useRouter();
    const { name: leadName } = useLeadAgent(sessionId, serverId);
    const tasks = React.useMemo(() => readTaskDrafts(offer.parts), [offer.parts]);
    const pressedParts = React.useRef(offer.parts);
    const selectTasksBeforeSave = React.useCallback(async (list: Extract<InternalTaskListOutput, { status: 'ok' }>) => {
        const runs = props.press.workflowRuns;
        const parts = runs.length ? [...offer.parts, ...await readPressedWorkflowParts(props.press)] : offer.parts;
        pressedParts.current = parts;
        const drafts = runs.length ? readTaskDrafts(parts) : tasks;
        const represented = readWorkTasksAlreadyRepresented(sessionId, offer.projection, parts, list);
        if (drafts.every(({ id }) => represented.has(id))) return [];
        return drafts.map(task => {
            const representedBy = represented.get(task.id);
            return representedBy === undefined ? task : { ...task, representedBy };
        });
    }, [sessionId, offer, props.press, tasks]);
    const { state, saved, account: saveAccount, ready, openHref, save, check, saveAsNew } = usePlanTaskSave({
        sessionId, serverId, source: { kind: 'session_work', id: offer.sourceId ?? props.press.workflowRuns[0]?.runId ?? sessionId },
        title: undefined, tasks, visible: false, selectTasksBeforeSave,
    });
    const asked = React.useRef(false);
    React.useEffect(() => {
        if (!ready || saveAccount !== account || asked.current) return;
        asked.current = true;
        void save();
    }, [account, ready, save, saveAccount]);
    React.useLayoutEffect(() => {
        finished.current = state.kind !== 'unsaved' && state.kind !== 'saving' && state.kind !== 'unsure' && state.kind !== 'checking';
    }, [finished, state.kind]);
    // An answer that was given leaves with its place: drawn again, it would save that old press once more.
    const leave = React.useEffectEvent(() => { if (finished.current) props.onClose(); });
    React.useEffect(() => () => leave(), []);
    const counts = React.useMemo(() => {
        if (!saved) return countParts(offer.parts);
        const alreadySaved = new Set(saved.alreadySaved);
        const added = new Set(saved.tasks.map(({ planTaskId }) => planTaskId));
        const parts = pressedParts.current.filter(({ key }) => added.has(key) && !alreadySaved.has(key));
        return parts.length === 0 ? null : countParts(parts);
    }, [saved, offer]);
    const added = Boolean(saved) && counts !== null;
    const told = React.useRef(false);
    React.useEffect(() => {
        if (!added || told.current) return;
        told.current = true;
        onAdded();
    }, [added, onAdded]);
    return (
        <WorkTasksSaved counts={counts} job={saved?.jobTaskId !== undefined} leadName={leadName} state={state} onSave={props.onAgain} onCheck={async () => { await check(); }}
            onOpen={openHref ? () => router.push(openHref as never) : undefined}
            onSaveAsNew={async () => {
                await saveAsNew(undefined, props.press.workflowRuns.length ? readTaskDrafts(pressedParts.current) : undefined);
            }} onClose={props.onClose} />
    );
}

/** "Save as tasks" for what this Session's helpers are doing, and the line that says how it went. */
export function useSaveWorkAsTasks(input: Readonly<{
    sessionId: string; serverId: string | null; own: boolean; sources: Sources | null; place: WorkTasksPlace; onAdded?: () => void;
}>): Readonly<{
    /** Null while nothing here is, or could become, a Task. */
    action: ItemAction | null;
    /** Only in the place where it was pressed. */
    line: React.ReactElement | null;
}> {
    const { sessionId, serverId, own, sources, place, onAdded } = input;
    const projection = sources?.projection;
    const activityEntries = sources?.agentActivity.entries;
    const activitySubagents = sources?.agentActivity.subagents;
    const readSubagentForEntry = sources?.agentActivity.readSubagentForEntry;
    const binding: ServerAccountScopeLifetime | null | undefined = sources?.operationBinding;
    const account = binding && readServerAccountScopeOwnerLifetime(binding);
    const pressed = useWorkTasksPress();
    const press = pressed?.press ?? null;
    const setPress = pressed?.setPress;
    const finished = pressed?.finished;
    // The Activity resolver stays stable while its entry and Run data change.
    const work = React.useMemo<Work | null>(() => own && projection && readSubagentForEntry ? {
        sessionId, projection,
        readRunIntent: item => {
            const run = item.open.kind === 'agent_activity' ? readSubagentForEntry(item.open.entryId)?.runRef : undefined;
            return ExecutionRunIntentSchema.safeParse(run?.intent).data;
        },
    } : null, [activityEntries, activitySubagents, own, projection, readSubagentForEntry, sessionId]);
    const offered = React.useMemo(() => work !== null && (hasWorkTasksToSave(work)
        || work.projection.pieces.some(piece => piece.ref.kind === 'task' && piece.workerKeys.length > 0)), [work]);

    const makesJob = React.useMemo(() => work !== null && hasWorkTasksToSave(work, 2), [work]);

    const save = React.useCallback(() => {
        if (!work || !account?.isCurrent() || !setPress || !finished) return;
        const transcript = readStoredSessionTranscriptForAddress(storage.getState(), normalizeSessionAddress(serverId, sessionId));
        const offer = projectWorkTasksToSave({
            ...work, latestWorkerUpdates: transcript?.latestWorkerUpdates, readMessage: id => transcript?.messagesById[id],
        }, true);
        setPress(current => {
            const here = current && current.sessionId === sessionId && current.serverId === serverId && current.account === account;
            if (here && !finished.current) return current;
            return {
                number: (current?.number ?? 0) + 1, place, sessionId, serverId, account,
                offer: { ...offer, projection: work.projection }, workflowRuns: readWorkTaskSaveRuns(work),
            };
        });
    }, [account, finished, place, serverId, sessionId, setPress, work]);
    const action = React.useMemo<ItemAction | null>(() => !work || !offered || !account ? null : {
        id: 'work.saveAsTasks', icon: 'list-checks', title: t('session.planOutput.saveWorkAsTasks'), subtitle: t('session.planOutput.workGoesOn', { job: makesJob }),
        inlineTestID: 'session-work-more.work.saveAsTasks',
        onPress: save,
    }, [account, makesJob, offered, save, work]);

    const settle = React.useCallback(() => { if (finished) finished.current = true; }, [finished]);
    const close = React.useCallback(() => { settle(); setPress?.(null); }, [setPress, settle]);
    // The answer goes with the place it was asked in.
    React.useEffect(() => () => setPress?.(current => {
        if (current?.place !== place) return current;
        settle();
        return null;
    }), [place, setPress, settle]);
    // The check found nothing saved, so this takes the work as it stands now.
    const saveAgain = React.useCallback(() => { settle(); save(); }, [save, settle]);
    // What was added stands on the Board: all of it, with nothing chosen.
    const [, setView] = useWorkViewPreference(account?.scope ?? null, sessionId, 'board');
    const [, setShow] = useWorkShowPreference(account?.scope ?? null, sessionId);
    const { end: endSelecting } = useWorkSelection();
    const refreshTaskItems = sources?.taskItems?.items.refresh;
    const showAdded = React.useCallback(() => {
        refreshTaskItems?.();
        endSelecting();
        setShow('everything');
        setView('board');
        onAdded?.();
    }, [endSelecting, onAdded, refreshTaskItems, setShow, setView]);
    // Another Session or Account never shows this answer.
    const shown = work && press?.place === place && press.sessionId === sessionId && press.serverId === serverId && press.account === account ? press : null;
    const line = shown && finished
        ? <SaveWorkOnce key={shown.number} press={shown} finished={finished} onAdded={showAdded} onAgain={saveAgain} onClose={close} />
        : null;
    return { action, line };
}
