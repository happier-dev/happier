import * as React from 'react';
import { readWorkSuggestionSourceInstanceIdV1 } from '@happier-dev/protocol/workflows/builtins/sessionWorkSuggestion';
import type { ReviewedConnectedAccountV1 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { SENTRY_PLUGIN_ID } from '@happier-dev/triage-protocol/v1';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

import { InstalledPluginMarkById } from '@/components/plugins/shared/InstalledPluginMarkById';
import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { readSessionBotFaceFacts } from '@/components/sessions/bots/face/sessionBotFaceFacts';
import { useConversationName } from '@/components/sessions/presentation/useConversationName';
import { SessionChooserModal } from '@/components/sessions/selection/SessionChooserModal';
import { createOpenSessionPageReader } from '@/components/sessions/selection/readSessionSelectionPage';
import { LeadMark } from '@/components/workflows/brief/MorningBriefRows';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { useWorkflowRunNowController } from '@/components/workflows/run/useWorkflowRunNowController';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { readAccountNoticeListHeader } from '@/sync/domains/artifacts/usageNoticeArtifacts';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionWorkStateFromMetadata } from '@/sync/domains/session/workState/readSessionWorkState';
import { useArtifact, useSession, useWorkflowRun } from '@/sync/domains/state/storage';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';
import { useWayPluginName } from './useWayPluginName';
import { useWaysSentry } from './useWaysSentry';
import { useWayToHelpNotice } from './useWayToHelpNotice';
import type { WaysPlace } from './WaysMap';
import { WaysToHelpView, type WaysToHelpStep, type WaysWork } from './WaysToHelpView';
import { listOpenWork } from './wayToHelp';
import { readWaysScheduleChoice } from './waysToHelpSchedule';
import { useWaysAccounts } from './useWaysAccounts';
import { useWaysSessions } from './useWaysSessions';
import { describeWaysReadReason } from './waysRefusal';
import { useWaysSchedule, useWaysScheduleRead } from './useWaysSchedule';
import { buildWaysToHelpRunRequest, readWaysToHelpOutcome, type WaysToHelpOutcome } from './waysToHelpRun';

const FACE_PX = 72;
const MARK_PX = 44;

type SheetProps = Readonly<{ sessionId: string; serverId: string; /** Opens on when it looks. */ schedule?: true }>;

export function showWaysToHelpSheet(props: SheetProps): void {
    Modal.show({
        component: WaysToHelpSheet,
        webPlacement: 'top',
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
            dimensions: { size: 'md' }, testID: 'ways-to-help' },
        props,
    });
}

/** Which other Sessions it may look into, several at once. The one it was opened from is always there. */
function showSessionChooser(serverId: string, sessionId: string, chosen: readonly string[], onChoose: (sessionIds: readonly string[]) => void): void {
    const reader = createOpenSessionPageReader(serverId, { allowV1Fallback: false });
    Modal.show({ component: SessionChooserModal, props: {
        testID: 'ways-to-help.sessions', serverIds: [serverId], rowPresentation: 'inline', liveRowDetails: true,
        readPage: { serverId, read: async (cursor, signal) => {
            const page = await reader.read(cursor, signal);
            return { ...page, rows: page.rows.filter(row => row.address.sessionId !== sessionId) };
        } },
        title: t('waysToHelp.whichSessions'), searchPlaceholder: t('transcript.selection.sendTo.searchPlaceholder'),
        emptyStateLabel: t('morningBrief.noLeads'), onSelectSession: target => onChoose([target.sessionId]), onDismiss: () => {},
        multipleSelect: { subtitle: t('waysToHelp.whichSessionsBody'), submitLabel: t('common.done'), submitIcon: 'check',
            initial: chosen.map(id => ({ serverId, sessionId: id })), onSubmit: targets => onChoose(targets.map(target => target.sessionId)) },
    } });
}

const NO_READS: readonly Readonly<{ id: string | undefined; account: ReviewedConnectedAccountV1 }>[] = [];

type Look = Readonly<{ kind: 'asked' }> | Readonly<{ kind: 'running'; runId: string }> | Readonly<{ kind: 'ended'; runId: string; outcome: WaysToHelpOutcome }>;

/** One look: chosen here, run by the ordinary Workflow start, and answered by the one private card. Opening it reads nothing. */
function WaysToHelpSheet({ sessionId, serverId, schedule: opensOnWhen, ...chrome }: SheetProps & CustomModalInjectedProps) {
    const session = useSession(sessionId, serverId);
    const title = useConversationName(serverId, sessionId) ?? '';
    const active = useActiveServerAccountScopeLifetime();
    const lifetime = active && areServerProfileIdentifiersEquivalent(active.scope.serverId, serverId) ? active : null;
    const face = React.useMemo(() => session && readSessionBotFaceFacts(session, serverId), [session, serverId]);
    const work = React.useMemo(() => listOpenWork(readSessionWorkStateFromMetadata(session && readSessionOwnerMetadataView(session))?.items ?? []), [session]);
    const [asksWhen, setAsksWhen] = React.useState(opensOnWhen === true);
    const { schedule: saved } = useWaysScheduleRead(sessionId);
    // What repeats is changed from what it reads now.
    const held = React.useMemo(() => asksWhen && saved ? readWaysScheduleChoice(saved) ?? null : null, [asksWhen, saved]);
    // Further Sessions stay on the list once they were chosen; each is in or out.
    const [others, setOthers] = React.useState<ReadonlyMap<string, boolean> | null>(null);
    const listed = React.useMemo(() => others ?? new Map(held?.sessions.filter(entry => entry.sessionId !== sessionId).map(entry => [entry.sessionId, true] as const)), [held, others, sessionId]);
    const { sessions: otherSessions, readAgain } = useWaysSessions(serverId, React.useMemo(() => [...listed.keys()], [listed]));
    const [items, setItems] = React.useState<Readonly<Record<string, string>>>({});
    const rows = React.useMemo(() => [{ sessionId, name: title, work, read: 'ready' as const }, ...otherSessions].map(row => {
        const asked = items[row.sessionId] ?? held?.sessions.find(entry => entry.sessionId === row.sessionId)?.itemId;
        const item = row.work.find(candidate => candidate.id === asked) ?? row.work[0] ?? null;
        return { ...row, item, chosen: item !== null && (row.sessionId === sessionId || listed.get(row.sessionId) === true) };
    }), [held, items, listed, otherSessions, sessionId, title, work]);
    const sentry = useWaysSentry(lifetime);
    const sentryName = useWayPluginName(SENTRY_PLUGIN_ID);
    // The first until the person says which; none is an answer too.
    const [picked, setPicked] = React.useState<ReadonlySet<string> | null>(null);
    const connected = React.useMemo(() => picked ?? new Set(held ? held.sources.map(entry => entry.sourceInstanceId) : sentry.slice(0, 1).map(({ id }) => id)), [held, picked, sentry]);
    const choice = React.useMemo(() => {
        const sessions = rows.flatMap(row => row.chosen && row.item ? [{ sessionId: row.sessionId, itemId: row.item.id }] : []);
        return sessions.length ? { sessions, sources: sentry.filter(({ id }) => connected.has(id)).map(({ source }) => source) } : null;
    }, [connected, rows, sentry]);

    const { runNow, refusal, pendingStop, isPending, pendingRunId } = useWorkflowRunNowController(lifetime, JSON.stringify(['ways-to-help', serverId, sessionId]));
    const [look, setLook] = React.useState<Look | null>(null);
    const runId = look && look.kind !== 'asked' ? look.runId : null;
    const run = useWorkflowRun(runId)?.summary ?? null;
    const ended = look?.kind === 'running' && run !== null && isTerminalWorkflowRunState(run.state);
    const [problem, setProblem] = React.useState<string | null>(null);
    React.useEffect(() => { if (refusal) { setLook(null); setProblem(refusal.message); } }, [refusal]);
    React.useEffect(() => {
        if (!ended || runId === null) return;
        const asking = new AbortController();
        createWorkflowRunDetailActions({ accountLifetime: lifetime }).getRun(runId, asking.signal, { includeUsage: false }).then(
            read => { if (!asking.signal.aborted) setLook({ kind: 'ended', runId, outcome: readWaysToHelpOutcome(read) }); },
            error => { if (!asking.signal.aborted) { setLook(null); setProblem(resolveWorkflowProblemPresentation(error).message); } });
        return () => asking.abort();
    }, [ended, lifetime, runId]);
    const repeat = useWaysSchedule({ asked: asksWhen, sessionId, choice, lifetime, onDone: chrome.onClose });
    const { review } = repeat;
    const reads = React.useMemo(() => review?.steps.flatMap(({ input, connectedAccount }) => connectedAccount
        ? [{ id: readWorkSuggestionSourceInstanceIdV1(input), account: connectedAccount }] : []) ?? NO_READS, [review]);
    const accounts = useWaysAccounts(React.useMemo(() => reads.map(({ account }) => account), [reads]), serverId, lifetime?.scope.accountId ?? null, sentryName);
    const start = React.useCallback((again: boolean) => {
        if (!choice) return;
        setProblem(null);
        setLook({ kind: 'asked' });
        void runNow(buildWaysToHelpRunRequest(choice, sessionId, again)).then(admitted => setLook(admitted ? { kind: 'running', runId: admitted.run.id } : null));
    }, [choice, runNow, sessionId]);
    const stop = React.useCallback(() => {
        if (!runId || !run) { pendingStop?.cancel(); return; }
        void createWorkflowRunDetailActions({ accountLifetime: lifetime }).cancelCurrentRun({ runId, expectedRevision: run.revision }, () => lifetime?.isCurrent() === true)
            .then(() => setLook(null), error => setProblem(resolveWorkflowProblemPresentation(error).message));
    }, [lifetime, pendingStop, run, runId]);

    const outcome = look?.kind === 'ended' ? look.outcome : null;
    const artifact = useArtifact(outcome?.kind === 'found' ? outcome.suggestions[0].artifactId : null);
    const entry = React.useMemo(() => {
        const header = artifact && readAccountNoticeListHeader(artifact, lifetime?.scope.accountId);
        return artifact && header ? { artifact, header } : null;
    }, [artifact, lifetime]);
    const notice = useWayToHelpNotice(entry, lifetime?.scope ?? null, chrome.onClose);
    // Here every place says for itself whether it was read.
    const card = notice ? { ...notice, way: { ...notice.way, read: null } } : null;

    // The card arrives as any other of the person's notices does; until it has, this is still looking.
    const looking = look !== null && (outcome === null || outcome.kind === 'found' && card === null);
    const busy = pendingRunId !== null && isPending(pendingRunId);
    const step: WaysToHelpStep = asksWhen ? { kind: 'when', when: repeat.when, on: repeat.on, next: repeat.nextRunAt, pending: repeat.pending, onChangeWhen: repeat.onChangeWhen,
        onSave: repeat.onSave, onTurnOff: repeat.onTurnOff, onBack: opensOnWhen ? null : () => setAsksWhen(false) } : outcome?.kind === 'found' && card ? { kind: 'found', card }
        : looking ? { kind: 'looking', onStop: outcome ? null : stop }
            : outcome?.kind === 'nothing' ? { kind: 'nothing', why: outcome.why, onAgain: () => start(true) }
                : outcome?.kind === 'failed' ? { kind: 'failed', message: t('waysToHelp.failedBody'), retry: { title: t('common.retry'), onPress: () => start(false) } }
                    : { kind: 'ask' };
    const asking = step.kind === 'ask' || asksWhen;
    const coverage = outcome && outcome.kind !== 'failed' && !asksWhen ? outcome : null;
    /** What stands on a place now: being read, how it was read, or that a coming look can't read it. */
    const readOf = (id: string, chosen: boolean, told: Readonly<{ kind: 'complete' | 'partial' | 'refused'; reason?: string }> | undefined): Pick<WaysPlace, 'read' | 'reason'> => {
        const refused = asksWhen && chosen ? repeat.refused.get(id) : undefined;
        if (refused !== undefined) return { read: 'refused', reason: refused };
        if (asksWhen || !chosen) return {};
        if (looking) return { read: 'reading' };
        if (!told) return {};
        const reason = told.kind === 'complete' ? null : describeWaysReadReason(told.reason);
        return { read: told.kind, ...(reason ? { reason } : {}) };
    };
    /** Pressing a place that was refused asks for it again. */
    const change = (refused: boolean, apply: (next: boolean) => void) => asking ? { onChange: refused ? repeat.onAskAgain : apply } : {};
    const places: WaysPlace[] = [
        ...rows.map((row): WaysPlace => {
            const own = row.sessionId === sessionId;
            const state = readOf(row.sessionId, row.chosen, coverage?.sessions.find(entry => entry.sessionId === row.sessionId));
            const refused = asksWhen && state.read === 'refused';
            return { id: own ? 'session' : `session.${row.sessionId}`, name: row.name, chosen: row.chosen && !refused,
                icon: own ? <AgentMarkGlyph agentId={session ? readSessionPresentationAgentId(session) : null} size={20} /> : <LeadMark sessionId={row.sessionId} serverId={serverId} />,
                detail: row.item ? t(row.item.status === 'blocked' ? 'waysToHelp.workBlocked' : 'waysToHelp.workOpen', { item: row.item.title }) : row.read === 'loading' ? t('common.loading') : t(row.read === 'failed' ? 'waysToHelp.workUnread' : 'waysToHelp.workNone'),
                ...(row.read === 'loading' ? { read: 'reading' as const } : row.read === 'failed' ? { read: 'refused' as const } : state),
                // One that couldn't be opened is tried again by the person's press on it.
                ...(asking && row.read === 'failed' ? { onChange: () => readAgain(row.sessionId) } : own || !row.item ? {} : change(refused, next => setOthers(new Map(listed).set(row.sessionId, next)))) };
        }),
        ...sentry.map((place): WaysPlace => {
            const chosen = connected.has(place.id);
            const state = readOf(place.id, chosen, coverage?.sources.find(entry => entry.sourceInstanceId === place.id));
            const refused = asksWhen && state.read === 'refused';
            const account = asksWhen && chosen ? accounts[reads.findIndex(read => read.id === place.id)] : undefined;
            return { id: place.id, icon: <InstalledPluginMarkById pluginId={SENTRY_PLUGIN_ID} size={20} />, name: sentryName, chosen: chosen && !refused,
                ...(sentry.length > 1 && place.label ? { said: joinHappierFacts(sentryName, place.label) } : {}),
                ...(account ? { account } : {}), ...state,
                detail: sentry.length > 1 && place.label ? place.label : t('waysToHelp.sentryDetail'),
                ...change(refused, next => {
                    const changed = new Set(connected);
                    if (next) changed.add(place.id); else changed.delete(place.id);
                    setPicked(changed);
                }) };
        }),
    ];
    const several = rows.filter(row => row.chosen).length > 1;
    const workChoices = rows.flatMap((row): WaysWork[] => row.chosen && row.item && row.work.length > 1 ? [{ sessionId: row.sessionId, title: several ? row.name : t('waysToHelp.work'),
        items: row.work, selectedId: row.item.id, onSelect: id => setItems(current => ({ ...current, [row.sessionId]: id })) }] : []);
    const chooseSessions = () => showSessionChooser(serverId, sessionId, [...listed].flatMap(([id, chosen]) => chosen ? [id] : []),
        chosen => setOthers(new Map([...[...listed.keys()].map(id => [id, false] as const), ...chosen.map(id => [id, true] as const)])));
    return <WaysToHelpView {...chrome} step={step} name={face ? title : 'Happier'} places={places} work={workChoices} onMoreSessions={lifetime ? chooseSessions : null}
        face={face ? <SessionBotFace facts={face} size={FACE_PX} /> : <AgentMarkGlyph agentId={session ? readSessionPresentationAgentId(session) : null} size={MARK_PX} />}
        onTry={!choice || !lifetime || busy ? null : () => start(false)} onSchedule={!choice || !lifetime ? null : () => setAsksWhen(true)} problem={asksWhen ? repeat.problem : problem} />;
}
