import * as React from 'react';
import { buildTaskAddressKeyV1 } from '@happier-dev/protocol/todos/taskResourceV1';
import { isSessionQuestionManagerHandlerV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SessionWorkerQuestion } from '@/components/sessions/work/SessionWorkerQuestion';
import { useSessionCockpitPageBottomClearance } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { useDeviceType } from '@/utils/platform/responsive';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import { formatAgentNameListFolded } from '@/components/capabilities/identity/agentNameList';
import { createOwnSessionPageReader } from '@/components/sessions/selection/readSessionSelectionPage';
import { SessionChooserModal, type SessionSelectionCandidate } from '@/components/sessions/selection/SessionChooserModal';
import { sendNoteToLead } from '@/components/sessions/work/sendNoteToLead';
import { useLeadAgent } from '@/components/sessions/work/useLeadAgent';
import { useSaveWorkAsTasks } from '@/components/sessions/work/useSaveWorkAsTasks';
import { useSessionWorkSources } from '@/components/sessions/work/sessionWorkSources';
import { WorkPieceMarks } from '@/components/sessions/work/WorkPieceRow';
import { groupWorkByState, type WorkProjection } from '@/components/sessions/work/workProjection';
import { useSessionPendingPrompts } from '@/components/voice/presence/VoiceNeedsYouPrompts';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { useLayoutMaxWidth } from '@/components/ui/layout/layout';
import { PaneMainBody } from '@/components/ui/panels/paneMainComposerAnchor';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useSessionMachineAway } from '@/components/sessions/model/useSessionMachineAway';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import { readSessionPresentationAgentId, readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSavedJobTaskKeys, readSavedTaskHandoverSelections, type SavedTaskHandoverSelection } from '@/components/sessions/work/sessionWorkTaskItems';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useSession } from '@/sync/domains/state/storage';
import { recordSessionWorkEvent } from '@/sync/ops/sessions/sessionWorkEvents';
import { setSessionManager } from '@/sync/ops/relations/setSessionManager';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { joinList } from '@/utils/text/joinList';
import { sessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { getSessionWorkContextParts } from '@/utils/sessions/sessionUtils';

import { describeRefusedJobs, moveSavedJobs, type SavedJobMoveOutcome } from './handOverSavedJobs';
import { describeHandOverSummary, readAsker, readHandOverFacts, type HandOverFacts, readJobFacts } from './handOverFacts';
import { describeHelperPiles, type HelperHandOver, readHelperHandOver } from './handOverHelpers';
import { HandOverBoard, HandOverWay, type HandOverGood } from './HandOverBoard';
import { describeHandOverRuns, moveHandOverRun, readHandOverRuns, type HandOverRun, type RunHandOver } from './handOverRuns';
import { closeHandOver } from './handOverPageState';
import { useHandOverPerson } from './useHandOverPerson';

type Destination = Readonly<{ sessionId: string; title: string; agentId: string | null; agent: string | null }>;
type HandoverMove = Readonly<{ kind: 'helper'; outcome: HelperHandOver } | { kind: 'run'; outcome: RunHandOver }>;
type Told = Readonly<{ state: 'moving' | 'over' } | { state: 'failed'; reason: string }>;
/** The saved jobs go first: one that is refused keeps everything else here, and those that went over stay over. */
type Jobs = Readonly<{ state: 'moving' | 'over' | 'failed'; outcomes: ReadonlyMap<string, SavedJobMoveOutcome> }>;

/** The page's own band, in the place of the chat's header. */
export function HandOverHeader({ sessionId, serverId, title }: Readonly<{ sessionId: string; serverId: string; title: string }>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const close = () => closeHandOver({ sessionId, serverId });
    return <PaneMainBody>
        <PaneHeader testID="hand-over-header" title={t('stayInCharge.handOver')} subtitle={title} columnMaxWidthPx={useLayoutMaxWidth('conversation')}
            {...(phone ? { onBack: close } : { leading: <Icon name="users" size={17} color={theme.colors.text.primary} />, onClose: close })} />
    </PaneMainBody>;
}

/**
 * Another chat leads from now on: the helpers go over one by one, and the new lead is told once at least one of them
 * is there. This chat stays as it is. Or a person is asked to take the saved job over, and nothing moves until they do.
 */
export function HandOverPage({ sessionId, lifetime, scopeId }: Readonly<{ sessionId: string; lifetime: ServerAccountScopeLifetime; scopeId: string | null }>) {
    const { serverId, accountId } = lifetime.scope;
    const session = useSession(sessionId, serverId);
    const sources = useSessionWorkSources();
    const projection = sources?.projection ?? null;
    const phone = useDeviceType() === 'phone';
    const needsYou = React.useMemo(() => projection ? groupWorkByState(projection).needsYou : [], [projection]);
    const [begun, setBegun] = React.useState<Readonly<{ facts: HandOverFacts; runs: readonly HandOverRun[] }> | null>(null);
    const runs = React.useMemo(() => readHandOverRuns(projection, sessionId), [projection, sessionId]);
    const { question, held } = useAskedQuestion(begun ? begun.facts.asker : readAsker(projection), serverId, sessionId);
    const facts = React.useMemo(() => readHandOverFacts({ projection, metadata: session ? readSessionOwnerMetadataView(session) : null, question }), [projection, question, session]);
    const title = sessionDisplayTitle(session, serverId) ?? t('session.untitled');
    const agentId = session ? readSessionPresentationAgentId(session) : null;
    const agent = useLeadAgent(sessionId, serverId).name || title;
    const taskItems = sources?.taskItems;
    const savedJobs = React.useMemo(() => readSavedTaskHandoverSelections(taskItems), [taskItems]);
    const [selected, setSelected] = React.useState<string>();
    // A person takes over one job. Of several, "A person" asks which one first and goes on with it.
    const [choosingJob, setChoosingJob] = React.useState(false);
    // "A person" was pressed while nothing here is saved yet.
    const [needsTasks, setNeedsTasks] = React.useState(false);
    const [shownJob, setShownJob] = React.useState<SavedTaskHandoverSelection>();
    // While jobs go to another chat, those left here say nothing about whom the page is for.
    const [handing, setHanding] = React.useState<Readonly<{ job: SavedTaskHandoverSelection | undefined }> | null>(null);
    const ledJob = savedJobs.length === 1 ? savedJobs[0] : savedJobs.find(address => buildTaskAddressKeyV1(address) === selected);
    if (ledJob && ledJob !== shownJob) setShownJob(ledJob);
    // Once the person has chosen who leads, this chat no longer leads the job; the page still says how it went.
    const selectedJob = handing ? handing.job : ledJob ?? (savedJobs.length === 0 ? shownJob : undefined);
    const jobKey = selectedJob ? buildTaskAddressKeyV1(selectedJob) : undefined;
    const moveJobs = async (to: string, jobs: readonly SavedTaskHandoverSelection[]) => {
        setHanding(current => current ?? { job: selectedJob });
        const outcomes = await moveSavedJobs({ jobs, from: sessionId, to, scope: { serverId, accountId } });
        if (outcomes.some(({ error }) => error !== null)) taskItems?.items.refresh?.();
        return outcomes;
    };
    const several = savedJobs.length > 1;
    const jobFacts = React.useMemo(() => selectedJob && taskItems && (several || taskItems.items.complete)
        ? readJobFacts(facts, readSavedJobTaskKeys(taskItems, selectedJob), { includeChatContext: !several })
        : facts, [facts, selectedJob, several, taskItems]);
    const jobChoices = several && (choosingJob || selectedJob) ? <View style={styles.jobs}>
        <Text accessibilityRole="header" style={styles.jobsTitle}>{t('stayInCharge.whichJob')}</Text>
        {savedJobs.map(address => {
            const key = buildTaskAddressKeyV1(address);
            return <HandOverWay key={key} testID="hand-over-job-choice" icon="list-checks" title={address.title}
                selected={key === jobKey} onPress={() => { setSelected(key); setChoosingJob(true); }} />;
        })}
    </View> : null;
    const onTasksSaved = React.useCallback(() => {
        if (needsTasks) setChoosingJob(true);
    }, [needsTasks]);
    const saving = useSaveWorkAsTasks({ sessionId, serverId, own: true, sources, place: 'handOver', onAdded: onTasksSaved });
    // The first saved job this page learns of belongs to the form already open; another job begins with nobody chosen.
    const [firstJob, setFirstJob] = React.useState(jobKey);
    if (firstJob === undefined && jobKey !== undefined && selected === undefined) setFirstJob(jobKey);
    return <HandOverJobForm key={JSON.stringify([serverId, accountId, sessionId, jobKey === firstJob ? null : jobKey])} selectedJob={selectedJob} leads={savedJobs.some(address => buildTaskAddressKeyV1(address) === jobKey)} onChanged={() => taskItems?.items.refresh?.()}
        jobChoices={jobChoices} jobFacts={jobFacts} onChooseJob={several && !selectedJob ? () => setChoosingJob(true) : undefined} choosesPerson={choosingJob && selectedJob !== undefined}
        sessionId={sessionId} title={title} agentId={agentId} agent={agent} lifetime={lifetime} accountId={accountId}
        // A phone gives the page the whole screen, so a question that waits stands under it.
        below={phone && sources ? <SessionWorkerQuestion scopeId={scopeId} sources={sources} needsYou={needsYou} /> : null} phone={phone}
        // From the press on the page tells what was handed over, not what is left here afterwards.
        facts={begun?.facts ?? facts} runs={begun?.runs ?? runs} questionHeld={held} savedJobs={savedJobs} moveJobs={moveJobs} onNothingMoved={() => setHanding(null)}
        // A later read of Tasks this page already knows holds nothing up.
        unread={taskItems?.items.complete === false ? taskItems.items.nativeTasksRead : undefined} onReadAgain={taskItems?.items.refresh}
        needsTasks={needsTasks} setNeedsTasks={setNeedsTasks} saveAsTasks={saving.action?.onPress} saved={saving.line} onBegin={() => setBegun(current => current ?? { facts, runs })} />;
}

function HandOverJobForm({ selectedJob, leads, onChanged, ...form }: Omit<React.ComponentProps<typeof HandOverForm>, 'person'> & Readonly<{
    selectedJob: ReturnType<typeof readSavedTaskHandoverSelections>[number] | undefined;
    /** False once somebody else's chat leads it: then its Task is read again. */
    leads: boolean;
    onChanged: () => void;
}>) {
    const person = useHandOverPerson({ lifetime: form.lifetime, job: selectedJob ?? null, leads, lead: form.sessionId, onChanged });
    return <HandOverForm {...form} person={person} />;
}

/** What the first helper that waits asks, and whether its question still answers to this chat because its computer is away. */
function useAskedQuestion(asker: string | null, serverId: string, sessionId: string): Readonly<{ question: string | null; held: boolean }> {
    const { unanswered } = useSessionPendingPrompts({ serverId, sessionId: asker ?? sessionId });
    const { machineAway } = useSessionMachineAway(asker ?? '', serverId);
    if (!asker) return NOTHING_ASKED;
    for (const { arguments: input, currentHandler } of unanswered?.userActions ?? []) {
        const asked = (input as { questions?: readonly { question?: unknown }[] } | null)?.questions?.[0]?.question;
        if (typeof asked === 'string' && asked.trim()) return { question: asked.trim(),
            held: machineAway && isSessionQuestionManagerHandlerV1(currentHandler) && currentHandler.sessionId === sessionId };
    }
    return NOTHING_ASKED;
}

/** The page over facts somebody hands it; exported for the dev scene. */
export function HandOverForm({ sessionId, title, agentId, agent, lifetime, accountId, facts, runs = EMPTY_RUNS, savedJobs, moveJobs, onNothingMoved, unread, onReadAgain, person, questionHeld = false, needsTasks, setNeedsTasks, saveAsTasks, saved, onBegin, below, phone, jobChoices, jobFacts = facts, onChooseJob, choosesPerson = false }: Readonly<{
    sessionId: string; title: string; agentId: string | null; agent: string; lifetime: ServerAccountScopeLifetime; accountId: string;
    facts: HandOverFacts; runs?: readonly HandOverRun[]; savedJobs: readonly SavedTaskHandoverSelection[];
    moveJobs: (to: string, jobs: readonly SavedTaskHandoverSelection[]) => Promise<readonly SavedJobMoveOutcome[]>;
    /** Every job was refused, so the page is as it was before the press. */
    onNothingMoved: () => void;
    /** Whether the saved Tasks aren't known: a job among them would stay behind unseen. */
    unread?: 'loading' | 'failed'; onReadAgain?: () => void;
    person: ReturnType<typeof useHandOverPerson>;
    /** The first open question still answers to this chat, and its computer is away. */
    questionHeld?: boolean;
    /** Of several saved jobs: which one, what belongs to it, how to ask for it, and that a person comes next. */
    jobChoices?: React.ReactNode; jobFacts?: HandOverFacts; onChooseJob?: () => void; choosesPerson?: boolean;
    needsTasks: boolean; setNeedsTasks: (needs: boolean) => void;
    saveAsTasks: (() => void) | undefined; saved: React.ReactNode; onBegin: () => void; below: React.ReactNode; phone: boolean;
}>) {
    const { serverId } = lifetime.scope;
    const { helpers } = facts;
    const leadsSavedJob = savedJobs.length > 0;
    const navigateToSession = useNavigateToSession();
    const [destination, setDestination] = React.useState<Destination | null>(null);
    const [stays, setStays] = React.useState<ReadonlySet<string>>(NOBODY);
    const [moves, setMoves] = React.useState<ReadonlyMap<string, HandoverMove>>(NOT_BEGUN);
    const [jobs, setJobs] = React.useState<Jobs | null>(null);
    const [told, setTold] = React.useState<Told | null>(null);
    const [noteId] = React.useState(randomUUID);
    const [wording, setWording] = React.useState<string | null>(null);
    const [reading, setReading] = React.useState(false);
    const [endedAtMs, setEndedAtMs] = React.useState<number | null>(null);
    const going = helpers.filter(helper => !stays.has(helper.key));
    const goingRuns = runs.filter(run => run.reachable && !stays.has(run.key));
    const helperMoves = new Map([...moves].flatMap(([key, move]) => move.kind === 'helper' ? [[key, move.outcome] as const] : []));
    const somebody = person.person;
    // Who was asked has it on their side; what they can see, and what goes on here, doesn't change with the question.
    const asked = person.answer === 'asked' || person.answer === 'taken';
    const toPerson = somebody !== null && (asked || somebody.chosen);
    const taken = person.answer === 'taken';
    const shown = toPerson ? jobFacts : facts;
    const message = person.note?.text ?? wording ?? (toPerson
        ? describeHandOverSummary({ facts: jobFacts, title: person.jobTitle ?? title, forPerson: true, names: '' })
        : describeHandOverSummary({ facts, title, names: formatAgentNameListFolded([...going, ...goingRuns].map(({ title: name }) => name), 6) }));
    const jobOutcomes = [...(jobs?.outcomes.values() ?? [])];
    // Jobs that were all refused leave everything as it was, so the person can press again.
    const begun = moves.size > 0 || jobs?.state === 'moving' || jobOutcomes.some(({ error }) => error === null);
    const hasJob = leadsSavedJob || jobs !== null;
    const waits = begun && jobs?.state !== 'failed' ? undefined : unread;
    const close = useEventCallback(() => closeHandOver({ sessionId, serverId }));

    const tell = async (to: Destination) => {
        if (!message.trim()) return;
        setTold({ state: 'moving' });
        const failure = await sendNoteToLead({ sessionId: to.sessionId, message, localId: noteId, serverId, expectedAccountId: accountId });
        setTold(failure ? { state: 'failed', reason: failure.message ?? failure.title } : { state: 'over' });
    };
    const noteHandover = async (to: Destination) => {
        if (endedAtMs !== null) return;
        setEndedAtMs(current => current ?? Date.now());
        // An agent of the same name says nothing new, so its chat is named.
        const name = to.agent && to.agent !== agent ? to.agent : to.title;
        recordSessionWorkEvent({ lifetime, leadSessionId: sessionId, kind: 'lead_changed', helpers: [{ name, sessionId: to.sessionId }], key: `lead_changed:${noteId}:${to.sessionId}` });
        if (told?.state !== 'over') await tell(to);
    };
    const moveRun = async (to: Destination, run: HandOverRun, previous?: Extract<RunHandOver, { state: 'failed' | 'maybe' }>) => {
        const outcome = await moveHandOverRun({ run, from: sessionId, to: to.sessionId, lifetime, previous });
        setMoves(current => new Map([...current, [run.key, { kind: 'run', outcome } as const]]));
        return outcome;
    };
    const move = async (to: Destination, keys: readonly string[], chosenJobs = savedJobs, chosenRuns: readonly HandOverRun[] = EMPTY_RUNS) => {
        if (!lifetime.isCurrent() || waits || jobs?.state === 'moving') return;
        setReading(false);
        let jobsWent = jobs?.state === 'over';
        if (!jobsWent && (leadsSavedJob || jobs)) {
            // A refused job that another chat leads by now isn't this chat's to give any more.
            const led = new Set(savedJobs.map(buildTaskAddressKeyV1));
            const outcomes = new Map([...(jobs?.outcomes ?? [])].filter(([key, { error }]) => error === null || led.has(key)));
            setJobs({ state: 'moving', outcomes });
            const settled = new Map(outcomes);
            for (const outcome of await moveJobs(to.sessionId, chosenJobs)) settled.set(buildTaskAddressKeyV1(outcome.job), outcome);
            const errors = [...settled.values()].map(({ error }) => error);
            jobsWent = errors.includes(null);
            if (errors.some(error => error !== null)) {
                setJobs({ state: 'failed', outcomes: settled });
                if (jobsWent) onBegin();
                else onNothingMoved();
                return;
            }
            setJobs(jobsWent ? { state: 'over', outcomes: settled } : null);
        }
        onBegin();
        setMoves(current => new Map([
            ...current,
            ...keys.map(key => [key, { kind: 'helper', outcome: { state: 'moving' } }] as const),
            ...chosenRuns.map(run => [run.key, { kind: 'run', outcome: { state: 'moving' } }] as const),
        ]));
        const helperSettlements = keys.map(async (key): Promise<HelperHandOver> => {
            const result = await setSessionManager({ sessionId: key, managerSessionId: to.sessionId, expectedManagerSessionId: sessionId,
                serverId, expectedAccountId: accountId, confirmed: true }).catch(() => null);
            const outcome: HelperHandOver = result ? readHelperHandOver(result) : { state: 'maybe' };
            setMoves(current => new Map([...current, [key, { kind: 'helper', outcome } as const]]));
            return outcome;
        });
        const settled = await Promise.all([...helperSettlements, ...chosenRuns.map(run => moveRun(to, run))]);
        if (jobsWent || settled.some(outcome => outcome.state === 'over')) await noteHandover(to);
    };
    const askPerson = () => { setReading(false); void person.ask(message); };
    const choosePerson = useEventCallback(() => {
        if (!leadsSavedJob) setNeedsTasks(!waits);
        if (onChooseJob) onChooseJob();
        else if (leadsSavedJob) void person.choose().then(chosen => {
            if (chosen) { setNeedsTasks(false); setDestination(null); setStays(NOBODY); setWording(null); }
        });
    });
    // The job was the question in between: the person who pressed "A person" goes on to who it is.
    const continued = React.useRef(false);
    React.useEffect(() => {
        if (!choosesPerson || continued.current) return;
        continued.current = true;
        choosePerson();
    }, [choosePerson, choosesPerson]);
    const newLead = person.newLead;
    React.useEffect(() => {
        if (!newLead) return;
        setEndedAtMs(current => current ?? Date.now());
        // Their App can't write into this private chat, so this one does once it sees the change.
        recordSessionWorkEvent({ lifetime, leadSessionId: sessionId, kind: 'lead_changed', helpers: [{ name: newLead.name, sessionId: newLead.sessionId }], key: `lead_changed:${newLead.key}` });
    }, [lifetime, newLead, sessionId]);
    const candidates = React.useRef(new Map<string, SessionSelectionCandidate>());
    const choose = () => {
        const taken = new Set([sessionId, ...helpers.map(helper => helper.key)]);
        Modal.show({ component: SessionChooserModal, closeOnBackdrop: true, props: {
            title: t('stayInCharge.anotherChat'), subtitle: t('stayInCharge.anotherChatWhy'), testID: 'hand-over-chooser',
            searchPlaceholder: t('sessionWork.putUnder.search'), emptyStateLabel: t('transcript.selection.sendTo.noResults'),
            readPage: createOwnSessionPageReader(serverId, session => {
                if (taken.has(session.id)) return false;
                candidates.current.set(session.id, session);
                return true;
            }),
            onSelectSession: ({ sessionId: chosen }: Readonly<{ sessionId: string }>) => {
                const session = candidates.current.get(chosen);
                if (session) { person.clear(); setNeedsTasks(false); setDestination({ sessionId: chosen, title: sessionDisplayTitle(session, serverId) ?? t('session.untitled'), agentId: readSessionRowPresentationAgentId(session), agent: getSessionWorkContextParts(session, serverId).agentLabel }); }
            },
            onDismiss: () => undefined,
        } });
    };
    const open = (id: string) => { close(); if (id !== sessionId) navigateToSession(id, { serverId }); };

    const past = endedAtMs !== null;
    const mark = (id: string | null) => id ? <AgentIcon agentId={id} size={24} /> : null;
    // What goes along in words is over there once the new lead has the note.
    const words: Pick<HandOverGood, 'state'> = { state: told?.state === 'over' ? 'over' : told?.state === 'moving' ? 'moving' : 'here' };
    // The person has the job once they said yes; the helpers and what they ask stay here.
    const theirs: Pick<HandOverGood, 'state'> | null = taken ? { state: 'over' } : null;
    // Saved pieces go over with their job; others are only told about.
    const pieces: Pick<HandOverGood, 'state'> = theirs ?? (!hasJob ? words : { state: jobs?.state === 'over' ? 'over' : jobs?.state === 'moving' ? 'moving' : 'here' });
    const goods: readonly HandOverGood[] = [
        ...(shown.goal ? [{ key: 'goal', icon: 'target', title: t('stayInCharge.goalGood'), line: shown.goal, ...(theirs ?? words) } satisfies HandOverGood] : []),
        ...(shown.back.length ? [{ key: 'back', icon: 'tray', title: t('stayInCharge.cameBack', { count: shown.back.length }),
            picture: <WorkPieceMarks workerKey="hand-over-back" pieces={shown.back} size={12} />, ...pieces } satisfies HandOverGood] : []),
        ...(shown.todo.length ? [{ key: 'todo', icon: 'circle', title: t('stayInCharge.stillToDo', { count: shown.todo.length }),
            picture: <WorkPieceMarks workerKey="hand-over-todo" pieces={shown.todo} size={12} />,
            line: shown.paused.length ? t('stayInCharge.pausedStays', { names: formatAgentNameListFolded(shown.paused, 3) }) : undefined, ...pieces } satisfies HandOverGood] : []),
        ...(waits ? [{ key: 'tasks', icon: 'list-checks', title: t('stayInCharge.savedTasks'),
            ...(waits === 'loading' ? { state: 'moving' } : { state: 'failed', line: t('stayInCharge.savedTasksUnread'), onTryAgain: onReadAgain }) } satisfies HandOverGood] : []),
        ...(shown.asking.length ? [{ key: 'question', icon: 'circle', attention: true, title: t('stayInCharge.openQuestions', { count: shown.asking.length }),
            line: shown.question ?? formatAgentNameListFolded(shown.asking, 3), ...words,
            // The helper went over; its question follows once its own computer has seen that.
            ...(past && questionHeld && facts.asker && !stays.has(facts.asker) ? { state: 'waiting', line: t('stayInCharge.waitingForComputer') } : {}) } satisfies HandOverGood] : []),
        ...describeHelperPiles({ helpers, stays, moves: helperMoves, onTryAgain: keys => { if (destination) void move(destination, keys); } }),
        ...describeHandOverRuns({ runs, stays, serverId, readMove: key => {
            const move = moves.get(key);
            return move?.kind === 'run' ? move.outcome : undefined;
        }, onTryAgain: (run, previous) => {
            if (!destination || !lifetime.isCurrent()) return;
            setMoves(current => new Map([...current, [run.key, { kind: 'run', outcome: { state: 'moving' } } as const]]));
            void moveRun(destination, run, previous).then(outcome => {
                if (outcome.state === 'over') return noteHandover(destination);
            });
        } }),
        ...describeRefusedJobs({ outcomes: jobOutcomes, moving: jobs?.state === 'moving', onTryAgain: destination && !waits ? refused => {
            const key = buildTaskAddressKeyV1(refused);
            void move(destination, going.map(helper => helper.key), savedJobs.filter(address => buildTaskAddressKeyV1(address) === key), goingRuns);
        } : undefined }),
        ...(person.refusal && destination === null ? [{ key: 'job', icon: 'list-checks', title: person.readFailed || !somebody || person.refusalOf !== 'question' ? person.jobTitle ?? title : t('stayInCharge.personNotAsked', { person: somebody.name }),
            line: person.readFailed && !person.hadQuestion ? t('stayInCharge.personJobUnread')
                : person.shareFailures ? person.shareFailures.pieces > 0 ? t('stayInCharge.personPiecesUnshared', { count: person.shareFailures.pieces }) : t('stayInCharge.personJobUnshared')
                : person.refusal, state: 'failed',
            ...(person.readFailed || person.refusalOf === 'unknown' ? { onTryAgain: person.retryRead } : somebody?.chosen ? { onTryAgain: askPerson } : {}) } satisfies HandOverGood] : []),
        ...(somebody && person.note?.state === 'failed' ? [{ key: 'message', icon: 'chat', title: t('stayInCharge.personMessage', { person: somebody.name }), line: person.note.reason,
            state: 'failed', onTryAgain: person.postAgain } satisfies HandOverGood] : []),
        ...(told?.state === 'failed' ? [{ key: 'message', icon: 'chat', title: t('stayInCharge.handTell'), line: told.reason, state: 'failed',
            ...(destination ? { onTryAgain: () => { void tell(destination); } } : {}) } satisfies HandOverGood] : []),
    ];
    const summary = <Text testID="hand-over-summary" accessibilityRole="button" accessibilityState={{ expanded: reading }} style={styles.link}
        onPress={() => setReading(current => !current)}>{t('stayInCharge.summaryWord')}</Text>;
    const [before, after] = (toPerson ? t('stayInCharge.personSummary', { agent, person: somebody.name, summary: SPLIT }) : t('stayInCharge.oldChatStays', { agent, summary: SPLIT })).split(SPLIT);
    const keeps = [...helpers.filter(helper => stays.has(helper.key)), ...runs.filter(run => !moves.has(run.key) && (stays.has(run.key) || !run.reachable))].map(({ title: name }) => name);
    // A person takes over what the Home keeps as Tasks; work that isn't saved yet is saved first.
    const needs = needsTasks && !leadsSavedJob ? <View testID="hand-over-needs-tasks" style={styles.needs}>
        <Text style={styles.needsWords}>{t('stayInCharge.personNeedsTasks')}</Text>
        {saveAsTasks ? <RoundButton testID="hand-over-save-tasks" size="small" display="secondary" title={t('session.planOutput.saveWorkAsTasks')} onPress={saveAsTasks} /> : null}
    </View> : null;
    const takeBack = <RoundButton testID="hand-over-take-back" size="normal" display="secondary" title={t('stayInCharge.takeItBack')} disabled={person.busy} onPress={() => { void person.takeBack(); }} />;
    const actions = <View style={[styles.actions, phone ? styles.actionsPhone : null, phone && asked && person.canRetry ? styles.actionsWrap : null]}>
        {taken ? <>
            <RoundButton testID="hand-over-old" size="normal" display="inverted" title={t('stayInCharge.openOldChat', { agent })} onPress={close} />
            {person.canTakeBackAccepted ? takeBack : null}
        </> : asked && somebody ? <>
                <Text style={[styles.waits, phone && person.canRetry ? styles.waitsAbove : null]}>{t('stayInCharge.waitsForPerson', { agent, person: somebody.name })}</Text>
                {person.canRetry ? <RoundButton testID="hand-over-retry-share" size="normal" style={phone ? styles.wide : undefined} display="secondary" title={t('stayInCharge.givePerson', { person: somebody.name })}
                    disabled={person.busy || !person.ready} onPress={() => { void person.retrySharing(); }} /> : null}
                {takeBack}
            </> : !begun ? <>
            <RoundButton testID="hand-over-close" size="normal" display="inverted" title={t('common.cancel')} onPress={close} />
            {toPerson ? <RoundButton testID="hand-over-ask" size="normal" style={phone ? styles.wide : undefined} title={t('stayInCharge.givePerson', { person: somebody.name })}
                disabled={person.busy || !person.ready} onPress={askPerson} /> : needs ? null : <RoundButton testID="hand-over-go" size="normal" style={phone ? styles.wide : undefined} title={t('stayInCharge.handOverTo')} disabled={destination === null || waits !== undefined || (going.length === 0 && goingRuns.length === 0 && !leadsSavedJob)}
                onPress={() => { if (destination) void move(destination, going.map(helper => helper.key), savedJobs, goingRuns); }} />}
        </> : <>
            <RoundButton testID="hand-over-old" size="normal" display="inverted" title={t('stayInCharge.openOldChat', { agent })} onPress={() => open(sessionId)} />
            {past && destination ? <RoundButton testID="hand-over-open" size="normal" style={phone ? styles.wide : undefined} title={t('stayInCharge.goToThatChat')} onPress={() => open(destination.sessionId)} /> : null}
        </>}
    </View>;
    const said = person.gaveBack;
    // "Not now" takes nothing away; taking the question back gives the person the access they had before it.
    const press = (testID: string, title: string, onPress: () => void, disabled = false) => <Text testID={testID} accessibilityRole="button"
        accessibilityState={disabled ? { disabled } : undefined} style={styles.link} onPress={disabled ? undefined : onPress}>{title}</Text>;
    const kept = person.accessKept.map((entry, index) => ({ key: `kept:${entry.accountId}`, text: <>
        {t(person.opensPart && somebody?.accountId === entry.accountId ? 'stayInCharge.personStillOpensPart' : 'stayInCharge.personStillOpens', { person: entry.name })}{' '}
        {press(index === 0 ? 'hand-over-end-access' : `hand-over-end-access:${entry.accountId}`, t('common.retry'), () => person.endAccess(entry))}</> }));
    const access = somebody && !person.accessKept.some(entry => entry.accountId === somebody.accountId) && person.canStillOpen !== false && (person.canStillOpen || person.askedBefore || person.shareFailures) ? [{ key: 'access', text: <>
        {t(!person.canStillOpen ? 'stayInCharge.personMayOpen' : person.opensPart ? 'stayInCharge.personStillOpensPart'
            : person.askedBefore ? 'stayInCharge.personStillOpens' : 'stayInCharge.personAlreadyOpens', { person: somebody.name })}{' '}
        {said?.endsAccess ? press('hand-over-take-back', t('stayInCharge.takeItBack'), () => { void person.takeBack(); }) : press('hand-over-sharing', t('stayInCharge.personSharing'), person.openSharing)}</> }] : [];
    const others = person.othersWhoEdit.length ? [{ key: 'others', text: <>{person.othersWhoEdit.length === 1 ? t('stayInCharge.personStillOpens', { person: person.othersWhoEdit[0]! })
        : t('stayInCharge.peopleStillOpen', { people: formatAgentNameListFolded(person.othersWhoEdit) })}{' '}{press('hand-over-others-sharing', t('stayInCharge.personSharing'), person.openSharing)}</> }] : [];
    return <View style={[styles.page, { paddingBottom: useSessionCockpitPageBottomClearance() }]}><ScrollView testID="hand-over-page" contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <HandOverBoard goods={goods}
            from={{ title: agent, mark: mark(agentId), past, line: toPerson && !past ? t('stayInCharge.leadsForNow') : past ? t('stayInCharge.ledUntil', { time: formatMoment(endedAtMs, endedAtMs) }) : t('stayInCharge.leadsUntilNow') }}
            to={toPerson ? { title: somebody.name, mark: somebody.mark, line: taken ? t('stayInCharge.personHasIt') : asked ? t('stayInCharge.inTheirInbox', { person: somebody.name })
                : t('stayInCharge.askedFirst') } : destination ? { title: destination.title, mark: mark(destination.agentId), line: !destination.agent ? '' : past
                ? t('stayInCharge.leadsThereNow', { agent: destination.agent }) : destination.agent }
                : { title: t('stayInCharge.whereTo'), mark: null, line: '' }}
            choice={begun || asked ? null : <><HandOverWay testID="hand-over-choose" icon="chat-circle-dots" title={t('stayInCharge.anotherChat')} line={t('stayInCharge.anotherChatWhy')}
                selected={destination !== null} onPress={choose} />
                <HandOverWay testID="hand-over-person" icon="user-circle" title={t('stayInCharge.aPerson')} line={t('stayInCharge.aPersonWhy')} selected={toPerson || needsTasks} onPress={choosePerson} />
                {destination ? null : jobChoices}
                {phone ? needs : null}</>}
            beside={reading && !begun && !taken ? <View style={styles.message}><FieldTextInput testID="hand-over-message" value={message} onChangeText={setWording} editable={!asked} multiline minLines={11}
                accessibilityLabel={toPerson ? t('stayInCharge.personMessage', { person: somebody.name }) : t('stayInCharge.handTell')} />
                {toPerson ? <Text style={styles.needsWords}>{t('stayInCharge.personNoteReaders')}</Text> : null}</View> : phone ? null : needs}
            notes={toPerson ? [
                { key: 'until', text: taken ? t(past ? 'stayInCharge.personChose' : 'stayInCharge.personTook', { person: somebody.name }) : t('stayInCharge.untilAccepted', { agent, person: somebody.name }) },
                { key: 'stays', text: taken ? t('stayInCharge.oldChatOpen', { agent }) : <>{before}{asked && !person.note ? t('stayInCharge.summaryWord') : summary}{after}</> },
                { key: 'gets', text: person.partlyShared ? <>{t('stayInCharge.personGetsPartly', { person: somebody.name })}
                    {taken && person.missingPieces?.length ? <>{' ('}{joinList(person.missingPieces.map(piece => piece.title))}{')'}</> : null}
                    {taken && person.canRetry ? <>{' '}{press('hand-over-retry-share', t('common.retry'), () => { void person.retrySharing(); }, person.busy)}</> : null}
                    {taken && person.canChangeJobSharing ? <>{' '}{press('hand-over-sharing', t('stayInCharge.personSharing'), person.openSharing)}</> : null}</>
                    : t('stayInCharge.personGets', { person: somebody.name, count: jobFacts.back.length + jobFacts.todo.length }) },
                ...(person.current?.workSpendingLimit ? [{ key: 'limit', text: t('stayInCharge.personLimit', { person: somebody.name }) }] : []),
                ...(asked || (taken && person.partlyShared) ? [] : access),
                ...others,
                ...kept,
            ] : [
                ...(person.otherAsk ? [{ key: 'other', text: t('stayInCharge.personOtherAsked', person.otherAsk) }] : []),
                ...(said ? [{ key: 'said', text: [t('sessionWork.cameBack.person.gaveBack', { name: said.name }), said.line ? t('sessionWork.cameBack.person.said', { line: said.line }) : null].filter(Boolean).join(': ') }] : []),
                ...access,
                ...others,
                ...kept,
                { key: 'stays', text: past ? t('stayInCharge.oldChatOpen', { agent }) : <>{before}{summary}{after}</> },
                ...(keeps.length ? [{ key: 'keeps', text: t('stayInCharge.keepAnswering', { names: formatAgentNameListFolded(keeps, 6), count: keeps.length, agent }) }] : []),
            ]}
            onToggleHelper={begun || toPerson ? undefined : key => setStays(current => { const next = new Set(current); if (!next.delete(key)) next.add(key); return next; })} />
        {phone ? null : actions}
        {saved}
    </ScrollView>{phone ? actions : null}{below}</View>;
}

const NOTHING_ASKED = { question: null, held: false };
const NOBODY: ReadonlySet<string> = new Set();
const NOT_BEGUN: ReadonlyMap<string, HandoverMove> = new Map();
const EMPTY_RUNS: readonly HandOverRun[] = [];
/** Stands for the pressable word inside a sentence whose word order is the language's own. */
const SPLIT = '\u2063';

const styles = StyleSheet.create(theme => ({
    page: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: theme.colors.surface.base },
    content: { flexGrow: 1, width: '100%', maxWidth: 736, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 4, paddingBottom: 12 },
    link: { color: theme.colors.text.primary, textDecorationLine: 'underline', fontWeight: '600' },
    actions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 10 },
    actionsPhone: { marginTop: 0, paddingHorizontal: 16, paddingVertical: 8 },
    // Two buttons leave the sentence no room beside them on a phone.
    actionsWrap: { flexWrap: 'wrap' },
    waits: { ...Typography.variant('body', 'regular'), lineHeight: 18, color: theme.colors.text.secondary, flex: 1 },
    waitsAbove: { flexGrow: 0, flexShrink: 0, flexBasis: '100%' },
    message: { gap: 6 },
    jobs: { gap: 2, paddingTop: 4 },
    jobsTitle: { ...Typography.variant('label', 'medium'), color: theme.colors.text.secondary, paddingHorizontal: 12, paddingVertical: 4 },
    needs: { gap: 8, alignItems: 'flex-start', paddingHorizontal: 9, paddingVertical: 4 },
    needsWords: { ...Typography.variant('body', 'regular'), lineHeight: 18, color: theme.colors.text.secondary },
    wide: { flex: 1 },
}));
