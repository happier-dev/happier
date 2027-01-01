import * as React from 'react';

import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

import { discussionFailureLabel } from '@/components/discussions/discussionFailureLabel';
import { useDiscussionParticipantProfiles } from '@/components/discussions/useDiscussionParticipantProfiles';
import { presentTaskParticipantSelection } from '@/components/sessions/authoring/presentTaskParticipantSelection';
import type { SavedTaskHandoverSelection } from '@/components/sessions/work/sessionWorkTaskItems';
import { postTaskOwnWorkNote } from '@/components/sharing/tasks/showTaskOwnWork';
import { hasReadyTaskEditAccess, readTaskJobPersonAccess, readTaskJobPieces } from '@/components/sharing/tasks/taskJobAccess';
import { showTaskShareSheet } from '@/components/sharing/tasks/showTaskShareSheet';
import { useTaskPersonTop } from '@/components/sharing/tasks/useTaskPersonTop';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { randomUUID } from '@/platform/randomUUID';
import { resolveAccountActorAvatar, resolveAccountActorName, resolveAccountActorWrittenName } from '@/sync/domains/account/accountActorPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';

import { canRepairTakenOffer, changePersonTaskOffer, endPersonTaskOfferAccess, readPersonOfferTask, type AccessKept, type PersonOfferTask, type PersonTaskActions } from './personTaskOffer';

const executeAction = createFrontDoorActionExecute();
const noFoot = () => undefined;
type Chosen = Readonly<{ accountId: string; name: string }>;
type Note = Readonly<{ text: string; localId: string; state: 'moving' | 'over' } | { text: string; localId: string; state: 'failed'; reason: string }>;
/** `of`: what didn't happen. After a lost answer nobody knows, so nothing is claimed. */
type Refusal = Readonly<{ text: string; of: 'question' | 'job' | 'unknown' }>;
type Read = { kind: 'loaded'; task: PersonOfferTask } | { kind: 'failed'; task?: PersonOfferTask };

export function useHandOverPerson({ lifetime, job, leads, lead, onChanged }: Readonly<{
    lifetime: ServerAccountScopeLifetime; job: SavedTaskHandoverSelection | null; leads: boolean; lead: string; onChanged: () => void;
}>) {
    const { scope } = lifetime;
    const { taskId = '', ownerAccountId = '', expectedVersion } = job ?? {};
    const address = React.useMemo(() => ({ taskId, ownerAccountId }), [taskId, ownerAccountId]);
    const execute = React.useCallback<PersonTaskActions>((action, input) => executeAction(action, input,
        { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: scope.serverId, expectedAccountId: scope.accountId }),
    [scope.accountId, scope.serverId]);
    const [read, setRead] = React.useState<Read | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    React.useEffect(() => {
        if (!taskId) return;
        let shown = true;
        void readPersonOfferTask(execute, address).then(task => {
            if (shown && lifetime.isCurrent()) setRead(previous => task ? { kind: 'loaded', task } : { kind: 'failed', task: previous?.task });
        });
        return () => { shown = false; };
    }, [address, attempt, execute, expectedVersion, leads, lifetime, taskId]);

    const task = read?.kind === 'loaded' ? read.task : null;
    const ask = task?.ask?.by === scope.accountId ? task.ask : undefined;
    const { person } = useTaskPersonTop({
        taskRef: { scope, ...address }, title: task?.title ?? '', state: task?.state, done: task?.done ?? false,
        version: task?.version ?? 0, responsible: task?.owner, ask, hasAgentClaim: task?.attemptBinding !== undefined, canEdit: true, onFoot: noFoot,
        ...(task?.group === true ? { group: true as const } : {}),
    });
    const answer = !ask || task?.state === 'completed' || task?.state === 'canceled' ? null
        : ask.answer === 'taken' ? (task?.owner === ask.to ? 'taken' as const : null)
        : ask.answer === 'not_now' ? 'gaveBack' as const : 'asked' as const;

    const [chosen, setChosen] = React.useState<Chosen | null>(null);
    const [withdrawn, setWithdrawn] = React.useState<string>();
    // Access a question gave and that couldn't be taken back. Whoever has the question, or the job, keeps theirs.
    const [keptAccess, setKeptAccess] = React.useState<readonly AccessKept[]>([]);
    const kept = keptAccess.filter(entry => entry.accountId !== task?.owner && (ask?.answer === 'not_now' || ask?.to !== entry.accountId));
    const other = answer === null || answer === 'gaveBack' ? chosen?.accountId ?? ask?.to ?? withdrawn : ask?.to;
    const openAsk = task?.ask?.answer === undefined ? task?.ask : undefined;
    const [access, setAccess] = React.useState<{ address: typeof address; id: string; result: Awaited<ReturnType<typeof readTaskJobPersonAccess>> }>();
    const effectiveAccess = access?.address === address && access.id === other ? access.result : undefined;
    const editors = effectiveAccess?.job?.editors;
    const accountIds = React.useMemo(() => [...new Set([other, ...keptAccess.map(entry => entry.accountId), openAsk?.by, openAsk?.to, ...(editors ?? [])])].filter(id => id !== undefined), [editors, keptAccess, openAsk?.by, openAsk?.to, other]);
    const { accounts } = useDiscussionParticipantProfiles({ scope, roster: null, accountIds, enabled: accountIds.length > 0, accountLifetime: lifetime });
    const nameOf = (accountId: string) => chosen?.accountId === accountId ? chosen.name : resolveAccountActorName(accounts.get(accountId) ?? { profile: null }, false);
    const [accessAttempt, setAccessAttempt] = React.useState(0);
    const refreshAccess = React.useCallback(() => setAccessAttempt(value => value + 1), []);
    const group = read?.task?.group;
    const hasTask = read?.task !== undefined;
    React.useEffect(() => {
        if (!taskId || !other) return;
        let shown = true;
        void (async () => {
            const pieces = hasTask ? await readTaskJobPieces(execute, address, group === true) : null;
            const result = await readTaskJobPersonAccess(execute, address, other, pieces);
            if (shown && lifetime.isCurrent()) setAccess({ address, id: other, result });
        })();
        return () => { shown = false; };
    }, [accessAttempt, address, execute, group, hasTask, lifetime, other, task?.version, taskId]);
    // Whoever has the job, the question or a line of their own on the page isn't named again.
    const named = new Set([scope.accountId, ownerAccountId, task?.owner, other, openAsk?.to, ...kept.map(entry => entry.accountId)]);
    const othersWhoEdit = (editors ?? []).filter(accountId => !named.has(accountId));
    /** What was read before their access ended doesn't name them until the next read. */
    const endedFor = (accountIds: readonly string[]) => setAccess(current => current?.result.job ? { ...current, result: { ...current.result,
        job: { ...current.result.job, editors: current.result.job.editors.filter(accountId => !accountIds.includes(accountId)) } } } : current);

    const inFlight = React.useRef(false);
    const [busy, setBusy] = React.useState(false);
    const [refusal, setRefusal] = React.useState<Refusal | null>(null);
    const [shareFailures, setShareFailures] = React.useState<{ pieces: number; job: boolean } | null>(null);
    const [note, setNote] = React.useState<Note | null>(null);
    const post = async (text: string, localId: string) => {
        if (!lifetime.isCurrent()) return;
        setNote({ text, localId, state: 'moving' });
        const posted = await postTaskOwnWorkNote({ scope, ...address }, text, localId);
        setNote(posted.kind === 'failed' ? { text, localId, state: 'failed', reason: discussionFailureLabel(posted.errorCode) } : { text, localId, state: 'over' });
    };

    const change = async (next: { ask: string } | 'take_back', summary?: string, retryPieceIds?: ReadonlySet<string>) => {
        if (!task || !job || inFlight.current || !lifetime.isCurrent()) return;
        inFlight.current = true;
        setBusy(true);
        setRefusal(null);
        setShareFailures(null);
        const refuse = (text: string, of: Refusal['of'] = typeof next === 'object' && answer !== 'taken' ? 'question' : 'job') => setRefusal({ text, of });
        try {
            const result = await changePersonTaskOffer({ execute, address, shown: task, lead, scope, change: next, retryPieceIds });
            if (!lifetime.isCurrent()) return;
            if (result.shared) setAccess({ address, id: result.shared.accountId, result: result.shared.access });
            else refreshAccess();
            endedFor(result.accessEnded ?? []);
            setKeptAccess(previous => {
                const ended = new Set(result.accessEnded ?? []);
                const next = previous.filter(entry => !ended.has(entry.accountId));
                for (const entry of result.accessKept ?? []) {
                    const index = next.findIndex(previousEntry => previousEntry.accountId === entry.accountId);
                    if (index >= 0) next[index] = entry;
                    else next.push(entry);
                }
                return next;
            });
            if ('task' in result && result.task) setRead({ kind: 'loaded', task: result.task });
            switch (result.kind) {
                case 'readFailed':
                    if (result.task) {
                        if (result.pieces) setShareFailures({ pieces: result.pieces, job: false });
                        refuse(t('errors.operationFailed'), 'unknown');
                    } else {
                        setRead({ kind: 'failed', task });
                    }
                    break;
                case 'changed': refuse(t('session.planOutput.saveConflict')); break;
                case 'piecesUnavailable': refuse(t('errors.operationFailed')); break;
                case 'shareFailed':
                    setShareFailures({ pieces: result.pieces, job: result.job });
                    refuse(t('errors.operationFailed'));
                    break;
                case 'refused':
                    refuse(resolveActionExecutionErrorMessage({ code: result.reason }, t('errors.operationFailed')),
                        isActionOutcomeUnknownErrorCodeV1(result.reason) ? 'unknown' : undefined);
                    break;
                case 'applied':
                    if (next === 'take_back') {
                        setWithdrawn(ask?.to);
                        setChosen(null);
                        setNote(null);
                    } else if (answer !== 'asked' && summary?.trim()) {
                        await post(summary, randomUUID());
                    }
                    break;
            }
            if ('task' in result && result.task) onChanged();
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    };
    /** Once more, without a question. Whoever took the job, or was asked, in the meantime keeps their access. */
    const endAccess = async (entry: AccessKept) => {
        if (inFlight.current || !lifetime.isCurrent()) return;
        inFlight.current = true;
        setBusy(true);
        try {
            const ended = await endPersonTaskOfferAccess({ execute, address, scope, ...entry });
            if (!lifetime.isCurrent()) return;
            if (ended.task) setRead({ kind: 'loaded', task: ended.task });
            if (ended.kind === 'ended') {
                setKeptAccess(previous => previous.filter(value => value.accountId !== entry.accountId));
                endedFor([entry.accountId]);
            }
            refreshAccess();
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    };
    const partlyShared = (answer === 'asked' || answer === 'taken') && effectiveAccess?.fullyShared === false;
    const jobEditReady = hasReadyTaskEditAccess(effectiveAccess?.job ?? null);
    const canRetry = partlyShared && (answer === 'asked' || (canRepairTakenOffer(task) && jobEditReady
        && effectiveAccess?.missingPieces.some(piece => piece.canRepair) === true));
    const leadsHere = task?.savedLeadSessionId === lead;
    const theirLead = answer === 'taken' && !leadsHere ? task?.savedLeadSessionId : undefined;
    // The line keeps the name it was written with, so it waits for the name.
    const theirName = theirLead && other ? (chosen?.accountId === other && chosen.name) || resolveAccountActorWrittenName(accounts.get(other) ?? { profile: null }) : null;
    const newLead = React.useMemo(() => theirLead && theirName ? { name: theirName, sessionId: theirLead, key: `${taskId}:${theirLead}` } : null, [taskId, theirLead, theirName]);
    return {
        /** The chat the person chose to lead the job from now on. */
        newLead,
        /** They were asked before and said no, or the question was taken back. */
        askedBefore: other !== undefined && other === (answer === 'gaveBack' ? ask?.to : withdrawn),
        /** Somebody else who may edit the job asked already; only they can take that back. */
        otherAsk: openAsk && openAsk.by !== scope.accountId ? { by: nameOf(openAsk.by), person: nameOf(openAsk.to) } : null,
        answer, busy, current: task, refusal: read?.kind === 'failed' ? t('errors.operationFailed') : refusal?.text ?? null, refusalOf: refusal?.of ?? null, note, shareFailures,
        jobTitle: job?.title,
        readFailed: read?.kind === 'failed',
        hadQuestion: read?.task?.ask !== undefined,
        retryRead() {
            setRefusal(null);
            setRead(current => current?.task?.ask ? current : null);
            setAttempt(value => value + 1);
        },
        person: other === undefined ? null : {
            accountId: other, name: nameOf(other), chosen: chosen !== null && (answer === null || answer === 'gaveBack'),
            mark: <Avatar {...resolveAccountActorAvatar({ serverId: scope.serverId, accountId: other }, accounts.get(other) ?? null, scope)} size={24} />,
        },
        gaveBack: answer === 'gaveBack' && ask ? { name: nameOf(ask.to), line: person?.kind === 'givenBack' ? person.line : undefined, endsAccess: ask.accessBefore !== undefined } : null,
        canStillOpen: effectiveAccess?.canStillOpen,
        opensPart: effectiveAccess?.canStillOpen === true && effectiveAccess.job?.canOpen === false,
        canTakeBackAccepted: answer === 'taken' && leadsHere && (!group || effectiveAccess?.piecesAllowTakeBack === true),
        partlyShared,
        canRetry,
        missingPieces: effectiveAccess?.missingPieces,
        canChangeJobSharing: hasResourceAccessLevelV1(task?.access ?? null, 'admin') && !jobEditReady,
        accessKept: kept.map(entry => ({ accountId: entry.accountId, name: nameOf(entry.accountId), accessBefore: entry.accessBefore })),
        /** Others who may edit the job, such as somebody who had it and passed it on. */
        othersWhoEdit: othersWhoEdit.map(nameOf),
        endAccess(entry: AccessKept) { void endAccess(entry); },
        openSharing() { if (job && lifetime.isCurrent()) showTaskShareSheet({ ...address, scope, onAccessChanged: refreshAccess }); },
        ready: (chosen !== null || (answer === 'asked' && ask?.by === scope.accountId)) && task !== null && !(openAsk && openAsk.by !== scope.accountId) && leadsHere,
        async choose() {
            if (!job) return false;
            const { result } = presentTaskParticipantSelection(lifetime, { people: [], includeAccountPeople: true, anotherPersonOnly: true });
            const settled = await result;
            if (!lifetime.isCurrent() || settled.kind !== 'taskParticipant' || settled.choice?.kind !== 'person') return false;
            setChosen({ accountId: settled.choice.id, name: settled.choice.label });
            setNote(null);
            setRefusal(null);
            setShareFailures(null);
            return true;
        },
        clear() { setChosen(null); setRefusal(null); setShareFailures(null); },
        ask(summary: string) {
            const recipient = answer === 'asked' ? ask?.to : chosen?.accountId;
            if (recipient) return change({ ask: recipient }, summary);
        },
        retrySharing() {
            if (!canRetry || !ask) return;
            const pieces = answer === 'taken' ? new Set(effectiveAccess?.missingPieces.filter(piece => piece.canRepair).map(piece => piece.address.taskId)) : undefined;
            return change({ ask: ask.to }, undefined, pieces);
        },
        postAgain() { if (note?.state === 'failed') void post(note.text, note.localId); },
        takeBack() { return change('take_back'); },
    };
}
