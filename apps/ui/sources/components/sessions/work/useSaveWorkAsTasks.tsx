import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { usePlanTaskSave } from '@/components/sessions/plans/usePlanTaskSave';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

import type { SessionWorkSources } from './sessionWorkSources';
import { WorkTasksSaved, type WorkTasksCounts } from './WorkTasksSaved';
import { hasWorkTasksToSave, projectWorkTasksToSave, type WorkTasksToSave, type WorkTasksToSaveInput } from './workTasksToSave';

type Sources = Pick<SessionWorkSources, 'projection' | 'agentActivity' | 'operationBinding'>;
type Work = Pick<WorkTasksToSaveInput, 'sessionId' | 'projection' | 'isSideQuestion'>;
type Offer = WorkTasksToSave & { sourceId: string };
/** One press. `offer` null: everything was a Task already. */
type Press = Readonly<{ number: number; sessionId: string; serverId: string | null; account: object; offer: Offer | null }>;

const NOTHING_TO_CHECK = () => {};

function countParts(parts: Offer['parts']): WorkTasksCounts {
    const count = (group: Offer['parts'][number]['group']) => parts.filter(part => part.group === group).length;
    const [needsYou, review, working] = [count('needs_you'), count('ready_for_review'), count('working')];
    return { needsYou, review, working, open: parts.length - needsYou - review - working };
}

/** Saves what stood there at the press, once. A lost reply is checked with exactly that, never with newer work. */
function SaveWorkOnce(props: Readonly<{ press: Press & { offer: Offer }; finished: React.RefObject<boolean>; onAgain: () => void; onClose: () => void }>) {
    const { press: { sessionId, serverId, offer }, finished } = props;
    const router = useRouter();
    const tasks = React.useMemo(() => offer.parts.map(({ key, title, work }) => ({ id: key, title, ...(work ? { work } : {}) })), [offer]);
    const { state, saved, ready, openHref, save, check, saveAsNew } = usePlanTaskSave({
        sessionId, serverId, source: { kind: 'session_work', id: offer.sourceId }, title: undefined, tasks, visible: false,
    });
    const asked = React.useRef(false);
    React.useEffect(() => {
        if (!ready || asked.current) return;
        asked.current = true;
        void save();
    }, [ready, save]);
    React.useLayoutEffect(() => {
        finished.current = state.kind !== 'unsaved' && state.kind !== 'saving' && state.kind !== 'unsure' && state.kind !== 'checking';
    }, [finished, state.kind]);
    const alreadySaved = saved?.alreadySaved;
    const counts = React.useMemo(() => {
        const known = new Set(alreadySaved);
        const parts = offer.parts.filter(({ key }) => !known.has(key));
        return parts.length === 0 ? null : countParts(parts);
    }, [alreadySaved, offer]);
    return (
        <WorkTasksSaved counts={counts} state={state} onSave={props.onAgain} onCheck={async () => { await check(); }}
            onOpen={openHref ? () => router.push(openHref as never) : undefined}
            onSaveAsNew={async () => { await saveAsNew(); }} onClose={props.onClose} />
    );
}

/** "Save as tasks" for what this Session's helpers are doing, and the line that says how it went. */
export function useSaveWorkAsTasks(input: Readonly<{ sessionId: string; serverId: string | null; own: boolean; sources: Sources | null }>): Readonly<{
    /** Null while nothing here is, or could become, a Task. */
    action: ItemAction | null;
    line: React.ReactElement | null;
}> {
    const { sessionId, serverId, own, sources } = input;
    const projection = sources?.projection;
    const activityEntries = sources?.agentActivity.entries;
    const activitySubagents = sources?.agentActivity.subagents;
    const readSubagentForEntry = sources?.agentActivity.readSubagentForEntry;
    const binding: ServerAccountScopeLifetime | null | undefined = sources?.operationBinding;
    const account = binding && readServerAccountScopeOwnerLifetime(binding);
    const [press, setPress] = React.useState<Press | null>(null);
    // A save that is still running, or whose answer is unknown, is settled before another one begins.
    const finished = React.useRef(true);
    // The Activity resolver stays stable while its entry and Run data change.
    const work = React.useMemo<Work | null>(() => own && projection && readSubagentForEntry ? {
        sessionId, projection,
        isSideQuestion: item => {
            const run = item.open.kind === 'agent_activity' ? readSubagentForEntry(item.open.entryId)?.runRef : undefined;
            return run ? run.intent === 'side_question' : undefined;
        },
    } : null, [activityEntries, activitySubagents, own, projection, readSubagentForEntry, sessionId]);
    const offered = React.useMemo(() => work !== null && (hasWorkTasksToSave(work)
        || work.projection.pieces.some(piece => piece.ref.kind === 'task' && piece.workerKeys.length > 0)), [work]);

    const save = React.useCallback(() => {
        if (!work || !account?.isCurrent()) return;
        const transcript = readStoredSessionTranscriptForAddress(storage.getState(), normalizeSessionAddress(serverId, sessionId));
        const { sourceId, parts } = projectWorkTasksToSave({
            ...work, latestWorkerUpdates: transcript?.latestWorkerUpdates, readMessage: id => transcript?.messagesById[id],
        });
        setPress(current => {
            const here = current && current.sessionId === sessionId && current.serverId === serverId && current.account === account;
            if (here && current.offer && !finished.current) return current;
            return { number: (current?.number ?? 0) + 1, sessionId, serverId, account, offer: sourceId === null ? null : { sourceId, parts } };
        });
    }, [account, serverId, sessionId, work]);
    const action = React.useMemo<ItemAction | null>(() => !work || !offered || !account ? null : {
        id: 'work.saveAsTasks', icon: 'list-checks', title: t('session.planOutput.saveWorkAsTasks'), subtitle: t('session.planOutput.workGoesOn'),
        inlineTestID: 'session-work-more.work.saveAsTasks',
        onPress: save,
    }, [account, offered, save, work]);

    const close = React.useCallback(() => { finished.current = true; setPress(null); }, []);
    // The check found nothing saved, so this takes the work as it stands now.
    const saveAgain = React.useCallback(() => { finished.current = true; save(); }, [save]);
    // Another Session or Account never shows this answer.
    const shown = work && press && press.sessionId === sessionId && press.serverId === serverId && press.account === account ? press : null;
    const line = !shown ? null : shown.offer
        ? <SaveWorkOnce key={shown.number} press={{ ...shown, offer: shown.offer }} finished={finished} onAgain={saveAgain} onClose={close} />
        : <WorkTasksSaved key={shown.number} counts={null} state={{ kind: 'unsaved' }} onSave={NOTHING_TO_CHECK} onCheck={NOTHING_TO_CHECK}
            onSaveAsNew={NOTHING_TO_CHECK} onClose={close} />;
    return { action, line };
}
