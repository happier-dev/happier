import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowTriggerListRequestV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { useReturnedResults, type ReturnedResultRow } from '@/components/results/useReturnedResults';
import { usePersonalPlainCloudComputerOffer } from '@/components/sessions/new/components/machineSelection/ManagedMachineSelectionOffers';
import { useConversationName } from '@/components/sessions/presentation/useConversationName';
import { isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { buildTriggerDefinition, readDeviceTimeZone } from '@/components/workflows/triggers/sessionTriggerForm';
import { useProposedScheduleOccurrence } from '@/components/workflows/triggers/useProposedScheduleOccurrence';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { getStorage, useArtifact, useWorkflowRun } from '@/sync/domains/state/storage';
import { readSessionTriggerProject } from '@/sync/domains/workflows/workflowProjectTarget';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { addWorkflowTrigger, updateWorkflowTrigger, writeAccountTriggerEnabled } from '@/sync/domains/workflows/workflowTriggerActions';
import { readSessionMessagesSnapshot, useActiveServerAccountScopeLifetime, useSessionSelector, useSessionTranscriptLoaded } from '@/sync/store/hooks';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { RepeatResultView, type RepeatResultStep, type RepeatResultTrial } from './RepeatResultView';
import { useRepeatResultOrigin } from './useRepeatResultOrigin';
import { useRepeatResultStart } from './useRepeatResultStart';
import { readRepeatResultRow } from './useRepeatResultRow';
import { useRepeatResultFacts } from './RepeatResultOptions';
import { describeRepeatResultCard, readRepeatSessionId } from './repeatResultCard';
import {
    buildRepeatResultWrite,
    createRepeatResultForm,
    findRepeatResultSchedules,
    followRepeatResultSchedule,
    readRepeatCloudReport,
    readRepeatResultForm,
    repeatSupportsCloudReport,
    readRepeatResultPeriod,
    readRepeatResultRunOutcome,
    type RepeatResultForm,
    type RepeatResultPeriod,
    type RepeatResultSchedule,
    type RepeatResultSession,
} from './repeatResult';


const NO_DATES: readonly number[] = Object.freeze([]);

export function showRepeatResultSheet(row: ReturnedResultRow): void {
    const sessionId = readRepeatSessionId(row.returned);
    if (sessionId === null) return;
    Modal.show({
        component: RepeatResultSheet,
        webPlacement: 'top',
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
            dimensions: { size: 'md' }, testID: 'repeat-result' },
        props: { row, sessionId },
    });
}

/** What this device holds of the conversation: one read when the window opens. */
export function readRepeatSession(serverId: string, sessionId: string): RepeatResultSession {
    const state = getStorage().getState();
    const held = state.sessionMessages[sessionId];
    return { serverId, sessionId, ownerAccountId: state.sessions[sessionId]?.ownerAccountId, turns: state.sessions[sessionId]?.sessionTurns?.turns ?? [],
        messages: held ? readSessionMessagesSnapshot(sessionId, held.messageIdsOldestFirst, held.messagesById, held.messagesVersion, held.isLoaded) : [] };
}

/** The same for a window: also asks for a conversation this device hasn't opened, whose words it then waits for. An empty id reads and asks for nothing. */
export function useRepeatSessionReader(serverId: string, sessionId: string): () => RepeatResultSession {
    const loaded = useSessionTranscriptLoaded(sessionId);
    React.useEffect(() => { if (sessionId !== '') sync.onSessionOpenRequested(sessionId, serverId); }, [serverId, sessionId]);
    // A new reader once it is loaded: what was read from it is read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return React.useCallback(() => readRepeatSession(serverId, sessionId), [loaded, serverId, sessionId]);
}

/** The computer and folder the conversation works in: where its results are made while nothing else is chosen. */
export function useRepeatChatProject(serverId: string, sessionId: string): WorkflowProjectTargetV1 | null {
    return useSessionSelector(sessionId, serverId, useShallow(session =>
        readSessionTriggerProject(session ? readSessionOwnerMetadataView(session) : null) ?? null));
}

type SheetProps = Readonly<{ row: ReturnedResultRow; sessionId: string }>;

/** The schedules of one conversation that make its result again: the ordinary trigger read, nothing of its own. */
export function useRepeatResultSchedules(sessionId: string | null) {
    const query = React.useMemo((): WorkflowTriggerListRequestV1 | null => sessionId === null ? null : { lifetimeSession: { sessionId } }, [sessionId]);
    const read = useWorkflowTriggerSets(query);
    const schedules = React.useMemo(() => sessionId === null ? [] : findRepeatResultSchedules(read.sets, sessionId), [read.sets, sessionId]);
    return { ...read, schedules };
}

/** The one that is on; else the last one turned off, which is turned on again as it was. Several on: their own list keeps them. */
export function pickRepeatResultSchedule(schedules: readonly RepeatResultSchedule[]): RepeatResultSchedule | null {
    return schedules.find(isRepeatResultOn) ?? schedules[0] ?? null;
}

export function isRepeatResultOn({ set, trigger }: RepeatResultSchedule): boolean {
    return set.enabled && trigger.enabled;
}

function RepeatResultSheet(props: SheetProps & CustomModalInjectedProps) {
    const read = useRepeatResultSchedules(props.sessionId);
    // The one it opened with stays its subject; turning it on makes it that one.
    const [existing, setExisting] = React.useState<RepeatResultSchedule | null | undefined>(undefined);
    const subject = existing === undefined ? read.status === 'loading' ? undefined : pickRepeatResultSchedule(read.schedules) : existing;
    const waiting = subject === undefined;
    return <RepeatResultForm key={waiting ? 'waiting' : 'form'} {...props} existing={subject ?? null} waiting={waiting}
        onExisting={setExisting} acknowledge={read.acknowledge} />;
}

function RepeatResultForm(props: SheetProps & CustomModalInjectedProps & Readonly<{
    existing: RepeatResultSchedule | null;
    waiting: boolean;
    onExisting: (schedule: RepeatResultSchedule | null) => void;
    acknowledge: ReturnType<typeof useWorkflowTriggerSets>['acknowledge'];
}>) {
    const { row, sessionId, existing, waiting, onExisting, acknowledge, onClose } = props;
    const router = useRouter();
    const sessionTitle = useConversationName(row.serverId, sessionId) ?? '';
    const [step, setStep] = React.useState<RepeatResultStep>(existing && isRepeatResultOn(existing) ? 'change' : 'ask');
    const readSession = useRepeatSessionReader(row.serverId, sessionId);
    // Turning it on is what both answers of this window do, so what was turned off comes back on.
    const [form, setForm] = React.useState<RepeatResultForm>(() => ({ ...(existing ? readRepeatResultForm(existing) : null)
        ?? createRepeatResultForm({ result: row, session: readSession(), timezone: readDeviceTimeZone() ?? 'UTC' }), enabled: true }));
    const chatProject = useRepeatChatProject(row.serverId, sessionId);
    const { facts, chatMachineName, machineName, machineWaits } = useRepeatResultFacts(row.serverId, sessionId, form.project);
    const { sources, prompt } = useRepeatResultOrigin(row, readSession);
    // Words read after the window opened fill an empty field; they never replace what stands there.
    React.useEffect(() => { if (prompt) setForm(current => current.then.kind !== 'sendPrompt' || current.then.prompt ? current : { ...current, then: { ...current.then, prompt } }); }, [prompt]);
    const [pending, setPending] = React.useState<'save' | 'off' | null>(null);
    const [status, setStatus] = React.useState<string | null>(null);
    const cloudReport = React.useMemo(() => readRepeatCloudReport(form, row, sessionId), [form, row, sessionId]);
    const change = (next: RepeatResultForm) => {
        setStatus(null);
        setForm(cloudReport?.chosen && next.project === form.project && !repeatSupportsCloudReport(next, sessionId)
            ? { ...next, project: null } : next);
    };
    const offer = usePersonalPlainCloudComputerOffer(!waiting && cloudReport && chatMachineName && (machineWaits || cloudReport.chosen)
        ? row.serverId : null, preset => {
        if (cloudReport) change(cloudReport.select({ homeId: preset.homeId, presetId: preset.id }));
    });
    const cloud = chatMachineName && cloudReport && offer.plain && (cloudReport.chosen || offer.select) ? {
        price: null, chosen: cloudReport.chosen, other: chatMachineName,
        onSwitch: () => { if (cloudReport.chosen) change(cloudReport.useChat()); else offer.select?.(); },
    } : undefined;
    const result = React.useMemo(() => describeRepeatResultCard(row, Date.now()), [row]);

    const definition = React.useMemo(() => buildTriggerDefinition({ when: form.when, enabled: true, sessionId: null }), [form.when]);
    const preview = useProposedScheduleOccurrence(definition?.kind === 'schedule' ? definition.schedule : null);
    // The dates read last stay in place while the next ones are read, so no sheet disappears under a hand.
    const lastDates = React.useRef(NO_DATES);
    if (preview?.status === 'ready') lastDates.current = preview.nextRunAts?.length ? preview.nextRunAts : [preview.nextRunAt];
    const datesProblem = preview === null || preview.status === 'invalid_schedule' ? t('workflows.triggers.popover.invalidSchedule')
        : preview.status === 'failed' ? preview.message : null;
    const dates = datesProblem === null ? lastDates.current : NO_DATES;

    const write = React.useMemo(() => buildRepeatResultWrite(form, row, sessionId, existing ?? undefined, chatProject ?? undefined),
        [form, row, sessionId, existing, chatProject]);
    const act = React.useCallback(async (kind: 'save' | 'off', run: () => Promise<void>) => {
        setPending(kind);
        setStatus(null);
        try {
            await run();
            fireAndForget(sync.refreshAutomations());
        } catch (error) {
            setStatus(resolveWorkflowProblemPresentation(error).message);
        } finally {
            setPending(null);
        }
    }, []);
    const onSave = React.useCallback(() => {
        if (!write) return;
        void act('save', async () => {
            const { set } = write.kind === 'add' ? await addWorkflowTrigger(write.request) : await updateWorkflowTrigger(write.request);
            const on = set.enabled ? set : (await writeAccountTriggerEnabled(set, null, true)).set;
            acknowledge(on);
            onExisting(pickRepeatResultSchedule(findRepeatResultSchedules([on], sessionId)));
            if (step === 'change') onClose(); else setStep('on');
        });
    }, [write, act, acknowledge, onExisting, sessionId, step, onClose]);
    const onTurnOff = React.useCallback(() => {
        if (!existing) return;
        void act('off', async () => {
            const { set } = await updateWorkflowTrigger({ automationId: existing.set.automationId, triggerId: existing.trigger.id,
                expectedRevision: existing.set.revision, patch: { enabled: false } });
            acknowledge(set);
            onClose();
        });
    }, [existing, act, acknowledge, onClose]);

    const trial = useRepeatTrial({ row, sessionId, form, onProblem: setStatus,
        onOpen: (path) => { onClose(); router.push(path as never); } });
    const missingPrompt = form.then.kind === 'sendPrompt' && form.then.prompt.trim() === '';
    return <RepeatResultView {...props} serverId={row.serverId} step={step} onStep={setStep} result={result} form={form} dates={dates} datesProblem={datesProblem}
        onChange={change} cloud={cloud}
        onChangeWhen={(when) => { setStatus(null); setForm(current => followRepeatResultSchedule(current, when)); }}
        trial={trial.trial} onMakeNow={waiting ? null : trial.make} sources={sources} sessionTitle={sessionTitle} chatProject={chatProject} machineName={machineName} machineWaits={machineWaits}
        facts={facts} pending={pending} problem={status} status={missingPrompt && step !== 'on' ? t('repeatResult.needsPrompt') : null}
        canSave={!waiting && write !== null && datesProblem === null} onSave={onSave} onTurnOff={onTurnOff} />;
}

/** Make one now: the same work started by hand for the days so far. It is an ordinary Run; nothing is turned on. */
export function useRepeatTrial(input: Readonly<{
    row: ReturnedResultRow;
    sessionId: string;
    form: RepeatResultForm;
    onProblem: (message: string) => void;
    onOpen: (path: string) => void;
}>): Readonly<{ trial: RepeatResultTrial | null; make: (() => void) | null }> {
    const { row, sessionId, form, onProblem, onOpen } = input;
    const lifetime = useActiveServerAccountScopeLifetime();
    const review = useRepeatResultStart({ row, sessionId, form, surface: 'trial' });
    const [started, setStarted] = React.useState<Readonly<{ period: RepeatResultPeriod; runId: string | null }> | null>(null);
    const run = useWorkflowRun(started?.runId)?.summary ?? null;
    const ended = run !== null && isTerminalWorkflowRunState(run.state);
    const { rows } = useReturnedResults({ kind: 'session', serverId: row.serverId, sessionId }, { enabled: started !== null });
    const outcome = React.useMemo(() => started?.runId && ended
        ? readRepeatResultRunOutcome(started.runId, rows, readRepeatSession(row.serverId, sessionId)) : null,
    [ended, row.serverId, rows, sessionId, started?.runId]);
    const saved = outcome?.saved[0];
    const savedArtifact = useArtifact(saved?.artifactId ?? '');
    const made = React.useMemo(() => outcome?.results[0]
        ?? (saved?.bodyVersion !== undefined && savedArtifact ? readRepeatResultRow(savedArtifact, saved.bodyVersion, row.serverId, sessionId) : null),
    [outcome, row.serverId, saved, savedArtifact, sessionId]);
    const { confirm, pendingStop, refusal, retainedPeriod } = review;
    React.useEffect(() => { if (refusal) { setStarted(null); onProblem(refusal.message); } }, [onProblem, refusal]);
    const make = React.useCallback(() => {
        const period = retainedPeriod ?? readRepeatResultPeriod({ at: Date.now(), timezone: form.when.timezone ?? 'UTC' });
        setStarted({ period, runId: null });
        void confirm(period).then(admitted => setStarted(admitted ? { period, runId: admitted.run.id } : null));
    }, [confirm, form.when.timezone, retainedPeriod]);
    const trial = React.useMemo((): RepeatResultTrial | null => {
        if (!started) return null;
        const { period, runId } = started;
        if (!ended) return { kind: 'making', period, onStop: () => {
            if (!runId || !run) { pendingStop?.cancel(); return; }
            void createWorkflowRunDetailActions({ accountLifetime: lifetime }).cancelCurrentRun({ runId, expectedRevision: run.revision }, () => lifetime?.isCurrent() === true)
                .then(() => setStarted(null)).catch(error => onProblem(resolveWorkflowProblemPresentation(error).message));
        } };
        return { kind: 'made', period, result: made ? describeRepeatResultCard(made, Date.now()) : null,
            onOpen: () => onOpen(made ? artifactViewRoute(made.artifact.id, { serverId: made.serverId, bodyVersion: made.returnedVersion }) : createWorkflowRunRoute({ kind: 'managed', runId: runId! }, row.serverId)) };
    }, [ended, lifetime, made, onOpen, onProblem, pendingStop, row.serverId, run, started]);
    return { trial, make: review.canConfirm && !review.pending ? make : null };
}
