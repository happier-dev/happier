import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SessionWorkerQuestion } from '@/components/sessions/work/SessionWorkerQuestion';
import { useSessionCockpitPageBottomClearance } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { useDeviceType } from '@/utils/platform/responsive';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import { formatAgentNameListFolded } from '@/components/capabilities/identity/agentNameList';
import { createOwnSessionPageReader } from '@/components/sessions/selection/readSessionSelectionPage';
import { SessionChooserModal, type SessionSelectionCandidate } from '@/components/sessions/selection/SessionChooserModal';
import { sendNoteToLead } from '@/components/sessions/work/sendNoteToLead';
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
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import { readSessionPresentationAgentId, readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSavedTaskHandoverSelections } from '@/components/sessions/work/sessionWorkTaskItems';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useSession } from '@/sync/domains/state/storage';
import { recordSessionWorkEvent } from '@/sync/ops/sessions/sessionWorkEvents';
import { setSessionManager } from '@/sync/ops/relations/setSessionManager';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { sessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';

import { moveSavedJobs } from './handOverSavedJobs';
import { describeHandOverSummary, readHandOverFacts, type HandOverFacts } from './handOverFacts';
import { describeHelperPiles, type HelperHandOver, readHelperHandOver } from './handOverHelpers';
import { HandOverBoard, HandOverWay, type HandOverGood } from './HandOverBoard';
import { closeHandOver } from './handOverPageState';

type Destination = Readonly<{ sessionId: string; title: string; agentId: string | null }>;
type Told = Readonly<{ state: 'moving' | 'over' } | { state: 'failed'; reason: string }>;
/** The saved job goes first: what it refuses keeps everything else here. */
type Job = Told;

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
 * is there. This chat stays as it is.
 */
export function HandOverPage({ sessionId, lifetime, scopeId }: Readonly<{ sessionId: string; lifetime: ServerAccountScopeLifetime; scopeId: string | null }>) {
    const { serverId, accountId } = lifetime.scope;
    const session = useSession(sessionId, serverId);
    const sources = useSessionWorkSources();
    const projection = sources?.projection ?? null;
    const phone = useDeviceType() === 'phone';
    const needsYou = React.useMemo(() => projection ? groupWorkByState(projection).needsYou : [], [projection]);
    const question = useAskedQuestion(projection, serverId, sessionId);
    const facts = React.useMemo(() => readHandOverFacts({ projection, metadata: session ? readSessionOwnerMetadataView(session) : null, question }), [projection, question, session]);
    const title = sessionDisplayTitle(session, serverId) ?? t('session.untitled');
    const agentId = session ? readSessionPresentationAgentId(session) : null;
    const taskItems = sources?.taskItems;
    const savedJobs = readSavedTaskHandoverSelections(taskItems);
    const moveJob = async (to: string) => {
        const refusal = await moveSavedJobs({ jobs: savedJobs, from: sessionId, to, scope: { serverId, accountId } });
        if (refusal !== null) taskItems?.items.refresh?.();
        return refusal;
    };
    const [begun, setBegun] = React.useState<HandOverFacts | null>(null);
    return <HandOverForm key={sessionId} sessionId={sessionId} title={title} agentId={agentId} lifetime={lifetime} accountId={accountId}
        // A phone gives the page the whole screen, so a question that waits stands under it.
        below={phone && sources ? <SessionWorkerQuestion scopeId={scopeId} sources={sources} needsYou={needsYou} /> : null} phone={phone}
        // From the press on the page tells what was handed over, not what is left here afterwards.
        facts={begun ?? facts} leadsSavedJob={savedJobs.length > 0} moveJob={moveJob}
        // A later read of Tasks this page already knows holds nothing up.
        unread={taskItems?.items.complete === false ? taskItems.items.nativeTasksRead : undefined} onReadAgain={taskItems?.items.refresh}
        onBegin={() => setBegun(current => current ?? facts)} />;
}

function useAskedQuestion(projection: WorkProjection | null, serverId: string, sessionId: string): string | null {
    const asking = projection?.sessions.find(({ status, open }) => status.attentionType === 'decision' && open.kind === 'session');
    const { unanswered } = useSessionPendingPrompts({ serverId, sessionId: asking?.open.kind === 'session' ? asking.open.sessionId : sessionId });
    if (!asking) return null;
    for (const request of unanswered?.userActions ?? []) {
        const asked = (request.arguments as { questions?: readonly { question?: unknown }[] } | null)?.questions?.[0]?.question;
        if (typeof asked === 'string' && asked.trim()) return asked.trim();
    }
    return null;
}

function HandOverForm({ sessionId, title, agentId, lifetime, accountId, facts, leadsSavedJob, moveJob, unread, onReadAgain, onBegin, below, phone }: Readonly<{
    sessionId: string; title: string; agentId: string | null; lifetime: ServerAccountScopeLifetime; accountId: string;
    facts: HandOverFacts; leadsSavedJob: boolean; moveJob: (to: string) => Promise<string | null>;
    /** Whether the saved Tasks aren't known: a job among them would stay behind unseen. */
    unread: 'loading' | 'failed' | undefined; onReadAgain: (() => void) | undefined; onBegin: () => void; below: React.ReactNode; phone: boolean;
}>) {
    const { serverId } = lifetime.scope;
    const { helpers } = facts;
    const navigateToSession = useNavigateToSession();
    const [destination, setDestination] = React.useState<Destination | null>(null);
    const [stays, setStays] = React.useState<ReadonlySet<string>>(NOBODY);
    const [moves, setMoves] = React.useState<ReadonlyMap<string, HelperHandOver>>(NOT_BEGUN);
    const [job, setJob] = React.useState<Job | null>(null);
    const [told, setTold] = React.useState<Told | null>(null);
    const [noteId] = React.useState(randomUUID);
    const [wording, setWording] = React.useState<string | null>(null);
    const [reading, setReading] = React.useState(false);
    const [endedAtMs, setEndedAtMs] = React.useState<number | null>(null);
    const going = helpers.filter(helper => !stays.has(helper.key));
    const agent = agentId ? formatAgentLikeIdForDisplay(agentId) : title;
    const message = wording ?? describeHandOverSummary({ facts, title, names: formatAgentNameListFolded(going.map(helper => helper.title), 6) });
    // A job that was refused leaves everything as it was, so the person can press again.
    const begun = moves.size > 0 || job?.state === 'moving' || job?.state === 'over';
    const hasJob = leadsSavedJob || job !== null;
    const waits = begun ? undefined : unread;
    const close = useEventCallback(() => closeHandOver({ sessionId, serverId }));

    const tell = async (to: Destination) => {
        if (!message.trim()) return;
        setTold({ state: 'moving' });
        const failure = await sendNoteToLead({ sessionId: to.sessionId, message, localId: noteId, serverId, expectedAccountId: accountId });
        setTold(failure ? { state: 'failed', reason: failure.message ?? failure.title } : { state: 'over' });
    };
    const move = async (to: Destination, keys: readonly string[]) => {
        if (!lifetime.isCurrent() || waits) return;
        setReading(false);
        if (leadsSavedJob && job?.state !== 'over') {
            setJob({ state: 'moving' });
            const refusal = await moveJob(to.sessionId);
            if (refusal !== null) { setJob({ state: 'failed', reason: refusal }); return; }
            setJob({ state: 'over' });
        }
        onBegin();
        setMoves(current => new Map([...current, ...keys.map(key => [key, { state: 'moving' }] as const)]));
        const settled = await Promise.all(keys.map(async (key): Promise<HelperHandOver> => {
            const result = await setSessionManager({ sessionId: key, managerSessionId: to.sessionId, expectedManagerSessionId: sessionId,
                serverId, expectedAccountId: accountId, confirmed: true }).catch(() => null);
            const outcome: HelperHandOver = result ? readHelperHandOver(result) : { state: 'maybe' };
            setMoves(current => new Map([...current, [key, outcome]]));
            return outcome;
        }));
        if (!leadsSavedJob && job === null && !settled.some(outcome => outcome.state === 'over')) return;
        setEndedAtMs(current => current ?? Date.now());
        // An agent of the same name says nothing new, so its chat is named.
        const name = to.agentId && to.agentId !== agentId ? formatAgentLikeIdForDisplay(to.agentId) : to.title;
        recordSessionWorkEvent({ lifetime, leadSessionId: sessionId, kind: 'lead_changed', helpers: [{ name, sessionId: to.sessionId }], key: `lead_changed:${noteId}:${to.sessionId}` });
        if (told?.state !== 'over') await tell(to);
    };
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
                if (session) setDestination({ sessionId: chosen, title: sessionDisplayTitle(session, serverId) ?? t('session.untitled'), agentId: readSessionRowPresentationAgentId(session) });
            },
            onDismiss: () => undefined,
        } });
    };
    const open = (id: string) => { close(); if (id !== sessionId) navigateToSession(id, { serverId }); };

    const past = endedAtMs !== null;
    const mark = (id: string | null) => id ? <AgentIcon agentId={id} size={24} /> : null;
    // What goes along in words is over there once the new lead has the note.
    const words: Pick<HandOverGood, 'state'> = { state: told?.state === 'over' ? 'over' : told?.state === 'moving' ? 'moving' : 'here' };
    // Saved pieces go over with their job; others are only told about.
    const pieces: Pick<HandOverGood, 'state'> = !hasJob ? words : { state: job?.state === 'over' ? 'over' : job?.state === 'moving' ? 'moving' : 'here' };
    const goods: readonly HandOverGood[] = [
        ...(facts.goal ? [{ key: 'goal', icon: 'target', title: t('stayInCharge.goalGood'), line: facts.goal, ...words } satisfies HandOverGood] : []),
        ...(facts.back.length ? [{ key: 'back', icon: 'tray', title: t('stayInCharge.cameBack', { count: facts.back.length }),
            picture: <WorkPieceMarks workerKey="hand-over-back" pieces={facts.back} size={12} />, ...pieces } satisfies HandOverGood] : []),
        ...(facts.todo.length ? [{ key: 'todo', icon: 'circle', title: t('stayInCharge.stillToDo', { count: facts.todo.length }),
            picture: <WorkPieceMarks workerKey="hand-over-todo" pieces={facts.todo} size={12} />,
            line: facts.paused.length ? t('stayInCharge.pausedStays', { names: formatAgentNameListFolded(facts.paused, 3) }) : undefined, ...pieces } satisfies HandOverGood] : []),
        ...(waits ? [{ key: 'tasks', icon: 'list-checks', title: t('stayInCharge.savedTasks'),
            ...(waits === 'loading' ? { state: 'moving' } : { state: 'failed', line: t('stayInCharge.savedTasksUnread'), onTryAgain: onReadAgain }) } satisfies HandOverGood] : []),
        ...(facts.asking.length ? [{ key: 'question', icon: 'circle', attention: true, title: t('stayInCharge.openQuestions', { count: facts.asking.length }),
            line: facts.question ?? formatAgentNameListFolded(facts.asking, 3), ...words } satisfies HandOverGood] : []),
        ...describeHelperPiles({ helpers, stays, moves, onTryAgain: keys => { if (destination) void move(destination, keys); } }),
        ...(job?.state === 'failed' ? [{ key: 'job', icon: 'list-checks', title, line: job.reason, state: 'failed',
            ...(destination && !waits ? { onTryAgain: () => { void move(destination, going.map(helper => helper.key)); } } : {}) } satisfies HandOverGood] : []),
        ...(told?.state === 'failed' ? [{ key: 'message', icon: 'chat', title: t('stayInCharge.handTell'), line: told.reason, state: 'failed',
            ...(destination ? { onTryAgain: () => { void tell(destination); } } : {}) } satisfies HandOverGood] : []),
    ];
    const summary = <Text testID="hand-over-summary" accessibilityRole="button" accessibilityState={{ expanded: reading }} style={styles.link}
        onPress={() => setReading(current => !current)}>{t('stayInCharge.summaryWord')}</Text>;
    const [before, after] = t('stayInCharge.oldChatStays', { agent, summary: SPLIT }).split(SPLIT);
    const keeps = helpers.filter(helper => stays.has(helper.key)).map(helper => helper.title);
    const actions = <View style={[styles.actions, phone ? styles.actionsPhone : null]}>
        {!begun ? <>
            <RoundButton testID="hand-over-close" size="normal" display="inverted" title={t('common.cancel')} onPress={close} />
            <RoundButton testID="hand-over-go" size="normal" style={phone ? styles.wide : undefined} title={t('stayInCharge.handOverTo')} disabled={destination === null || waits !== undefined || (going.length === 0 && !leadsSavedJob)}
                onPress={() => { if (destination) void move(destination, going.map(helper => helper.key)); }} />
        </> : <>
            <RoundButton testID="hand-over-old" size="normal" display="inverted" title={t('stayInCharge.openOldChat', { agent })} onPress={() => open(sessionId)} />
            {past && destination ? <RoundButton testID="hand-over-open" size="normal" style={phone ? styles.wide : undefined} title={t('stayInCharge.goToThatChat')} onPress={() => open(destination.sessionId)} /> : null}
        </>}
    </View>;
    return <View style={[styles.page, { paddingBottom: useSessionCockpitPageBottomClearance() }]}><ScrollView testID="hand-over-page" contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <HandOverBoard goods={goods}
            from={{ title: agent, mark: mark(agentId), past, line: past ? t('stayInCharge.ledUntil', { time: formatMoment(endedAtMs, endedAtMs) }) : t('stayInCharge.leadsUntilNow') }}
            to={destination ? { title: destination.title, mark: mark(destination.agentId), line: !destination.agentId ? '' : past
                ? t('stayInCharge.leadsThereNow', { agent: formatAgentLikeIdForDisplay(destination.agentId) }) : formatAgentLikeIdForDisplay(destination.agentId) }
                : { title: t('stayInCharge.whereTo'), mark: null, line: '' }}
            choice={begun ? null : <HandOverWay testID="hand-over-choose" icon="chat-circle-dots" title={t('stayInCharge.anotherChat')} line={t('stayInCharge.anotherChatWhy')}
                selected={destination !== null} onPress={choose} />}
            beside={reading && !begun ? <FieldTextInput testID="hand-over-message" value={message} onChangeText={setWording} multiline minLines={11}
                accessibilityLabel={t('stayInCharge.handTell')} /> : null}
            notes={[
                { key: 'stays', text: past ? t('stayInCharge.oldChatOpen', { agent }) : <>{before}{summary}{after}</> },
                ...(keeps.length ? [{ key: 'keeps', text: t('stayInCharge.keepAnswering', { names: formatAgentNameListFolded(keeps, 6), count: keeps.length, agent }) }] : []),
            ]}
            onToggleHelper={begun ? undefined : key => setStays(current => { const next = new Set(current); if (!next.delete(key)) next.add(key); return next; })} />
        {phone ? null : actions}
    </ScrollView>{phone ? actions : null}{below}</View>;
}

const NOBODY: ReadonlySet<string> = new Set();
const NOT_BEGUN: ReadonlyMap<string, HelperHandOver> = new Map();
/** Stands for the pressable word inside a sentence whose word order is the language's own. */
const SPLIT = '\u2063';

const styles = StyleSheet.create(theme => ({
    page: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: theme.colors.surface.base },
    content: { flexGrow: 1, width: '100%', maxWidth: 736, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 4, paddingBottom: 12 },
    link: { color: theme.colors.text.primary, textDecorationLine: 'underline', fontWeight: '600' },
    actions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 10 },
    actionsPhone: { marginTop: 0, paddingHorizontal: 16, paddingVertical: 8 },
    wide: { flex: 1 },
}));
