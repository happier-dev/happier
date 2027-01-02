import type { BrowserAnswerRecordingV1, BrowserRequestServiceV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowAnswerRecordingV1, WorkflowRunStateV1, WorkflowSuiteAnswerRecordingResultV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { firstBlockingWorkflowIssue, toWorkflowRunDefinition, validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';
import { applySuiteRecordedAnswers, hasSuiteServiceAnswers, prepareSuiteAnswerRecording, readSuiteAnswerRecording, readSuiteStartingState, type SuiteOutsideService, type SuiteOutsideServices } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';

import { createWorkflowEditorReadable, type WorkflowEditorReadable } from '../editor/workflowEditorDraftStore';
import { formatWorkflowIssueText } from '../editor/workflowIssueText';
import { isTerminalWorkflowRunState } from '../presentation/workflowLifecyclePresentation';
import type { SuiteSheetTarget } from './SuiteSheet';
import { describeUnsavedAnswers } from './suiteStartingStatePresentation';
import type { SuiteStartingStateSources } from './suiteStartingStateSources';

/** A Run of the suite that records, as its host reads it. */
export type SuiteAnswerRun = Readonly<{
    id: string;
    state: WorkflowRunStateV1;
    recording: WorkflowAnswerRecordingV1 | null | undefined;
    /** Null until it is known which service the Run records. */
    serviceId: string | null;
    /** This page started it; it records before its first Browser says so. */
    startedHere: boolean;
    inline?: Readonly<{ service: SuiteOutsideService; result?: WorkflowSuiteAnswerRecordingResultV1 }>;
}>;

/** The ordinary Run start and Run stop of a saved suite, and the newest of its Runs while that one records. */
export type SuiteAnswerRuns = Readonly<{
    latest: SuiteAnswerRun | null;
    /** What the app reached in the newest Run that no service of the suite covers. */
    outsideServices: SuiteOutsideServices;
    /** Runs the suite with this one definition; a refusal is said by the start itself. */
    start: (request: Readonly<{ serviceId: string; inlineService?: SuiteOutsideService; definition: WorkflowDefinitionV1; draft: ReturnType<SuiteSheetTarget['draftStore']['get']> }>) => Promise<void>;
    /** Calls off a start that the Home hasn't answered yet; null while there is none. */
    cancelStart: (() => void) | null;
    stop: (runId: string) => Promise<void>;
}>;

/** What the section and its sheets show of a recording. */
export type SuiteAnswerRecording = Readonly<{
    /** Null where nothing can be recorded: a suite nobody saved, or one without a place to run. */
    record: ((serviceId: string) => void) | null;
    active: Readonly<{ serviceId: string | null; count: number | null; stop: (() => void) | null }> | null;
    unsaved: Readonly<{ serviceId: string; reason: string }> | null;
    /** The Run whose answers are in the file now, so that an open sheet reads the file again. */
    savedBy: string | null;
    /** Services only the newest Run has seen; a choice takes one into the suite. */
    seen: SuiteOutsideServices;
}>;

const NONE_SEEN: SuiteOutsideServices = [];
const RECORDINGS = '.happier/recordings';

/** "Google Maps" is kept in ".happier/recordings/google-maps.har"; a name without Latin letters gives way to its address. */
function recordingName(service: BrowserRequestServiceV1): string {
    const plain = (text: string) => text.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '');
    return plain(service.name) || plain(service.origins[0]?.replace(/^https?:\/\//u, '') ?? '') || 'answers';
}

/** Pick where the recording goes. A first file recording uses a free name in the checkout. */
async function chooseRecordingDestination(service: BrowserRequestServiceV1, services: readonly BrowserRequestServiceV1[],
    sources: SuiteStartingStateSources, signal: AbortSignal): Promise<BrowserAnswerRecordingV1> {
    if (service.recordingFile) return { file: service.recordingFile, expectedHash: await sources.readRecordingHash(service.recordingFile, signal) };
    if (await sources.readCheckoutRoot(signal) === null) return { destination: 'suite' };
    const named = new Set(services.map(other => other.recordingFile));
    for (let index = 1; ; index += 1) {
        const file = `${RECORDINGS}/${recordingName(service)}${index === 1 ? '' : `-${index}`}.har`;
        if (!named.has(file) && await sources.readRecordingHash(file, signal) === 'absent') return { file, expectedHash: 'absent' };
    }
}

/** What the Run says about its recording. */
function readRun(run: SuiteAnswerRun | null): WorkflowAnswerRecordingV1 | undefined {
    if (run === null || run.inline?.result) return undefined;
    if (!run.recording && !run.startedHere) return undefined;
    const recording: WorkflowAnswerRecordingV1 = run.recording ?? { status: 'recording' };
    // Only the editor that started this Run waits for publication after it passes.
    if (run.startedHere && run.state === 'succeeded' && recording.status === 'recording') return recording;
    return readSuiteAnswerRecording(run.state, recording);
}

/**
 * "Record answers": the suite runs once with this service live, and after a pass the service takes the answers.
 * The section holds it, so it goes on while its sheets open and close.
 */
export function useSuiteAnswerRecording({ draftStore, onChange, sources }: Pick<SuiteSheetTarget, 'draftStore' | 'onChange' | 'sources'>, runs: SuiteAnswerRuns | null, editable: boolean): WorkflowEditorReadable<SuiteAnswerRecording> {
    const [starting, setStarting] = React.useState<Readonly<{ serviceId: string; controller: AbortController }> | null>(null);
    const [stopping, setStopping] = React.useState<string | null>(null);
    /** What the person should know of answers that came in; another file chosen since then ends it. */
    const [notice, setNotice] = React.useState<Readonly<{ runId: string; file: string | undefined; reason: string }> | null>(null);
    const here = React.useRef(true);
    React.useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);

    const run = runs?.latest ?? null;
    const outcome = readRun(run);
    const goesOn = outcome?.status === 'recording';

    const applied = React.useRef<string | null>(null);
    const take = useEventCallback((finished: SuiteAnswerRun, saved: WorkflowAnswerRecordingV1 | undefined) => {
        const inline = finished.inline;
        if (applied.current === finished.id || (!inline?.result && saved?.status !== 'saved')) return;
        applied.current = finished.id;
        const draft = draftStore.get();
        const services = readSuiteStartingState(draft).services;
        if (inline?.result) {
            const current = services.find(service => service.id === inline.service.id);
            const changed = !sameStrictJsonValue(current, inline.service);
            const reason = changed ? t('workflowSuites.start.unsavedServiceChanged')
                : inline.result.omittedCount ? t('workflowSuites.start.answersWithheld', { count: inline.result.omittedCount }) : null;
            setNotice(reason === null ? null : { runId: finished.id, file: changed ? current?.recordingFile : undefined, reason });
            const next = applySuiteRecordedAnswers(draft, inline.result, inline.service);
            if (next !== draft) onChange(next);
        } else if (saved?.status === 'saved') {
            const service = services.find(candidate => candidate.id === saved.serviceId);
            // A person who changed it while this page recorded learns why it has no answers; its file keeps them.
            if (finished.startedHere && service && service.mode !== 'answers' && !service.recordingFile) setNotice({ runId: finished.id, file: undefined, reason: t('workflowSuites.start.unsavedServiceChanged') });
            // Only a service that still waits for its answers takes them.
            if (service?.mode !== 'answers' || service.recordingFile) return;
            const next = applySuiteRecordedAnswers(draft, saved);
            if (next !== draft) onChange(next);
        }
    });
    React.useEffect(() => { if (editable && run) take(run, outcome); }, [editable, outcome, run, take]);

    const record = useEventCallback((serviceId: string) => {
        if (!sources || !runs || starting || goesOn) return;
        const controller = new AbortController();
        setStarting({ serviceId, controller });
        void (async () => {
            const services = readSuiteStartingState(draftStore.get()).services;
            const service = services.find(candidate => candidate.id === serviceId);
            if (!service) return;
            const destination = await chooseRecordingDestination(service, services, sources, controller.signal);
            if (controller.signal.aborted || !here.current) return;
            const current = draftStore.get();
            if (!sameStrictJsonValue(readSuiteStartingState(current).services.find(candidate => candidate.id === serviceId), service)) return;
            const draft = prepareSuiteAnswerRecording(current, serviceId, destination);
            const validation = draft && validateWorkflowEditorDraft(draft, { allowOutsideServiceRecording: true });
            const issue = validation && firstBlockingWorkflowIssue(validation);
            if (!draft || !validation?.normalizedDefinition || issue) {
                void Modal.alertAsync(t('workflows.start.workflow'), issue && draft ? formatWorkflowIssueText(issue, draft) : t('workflowSuites.start.recordNoTests'));
                return;
            }
            await runs.start({ serviceId, draft, definition: toWorkflowRunDefinition(validation.normalizedDefinition),
                ...('destination' in destination ? { inlineService: service } : {}) });
        })().catch((error: unknown) => {
            if (!controller.signal.aborted && here.current) void Modal.alertAsync(t('workflows.start.workflow'), resolveActionExecutionErrorMessage(error, t('common.requestFailed')));
        }).finally(() => { if (here.current) setStarting(current => current?.controller === controller ? null : current); });
    });
    const stop = useEventCallback(() => {
        if (starting) {
            starting.controller.abort();
            runs?.cancelStart?.();
            return;
        }
        if (!runs || !run || !goesOn) return;
        setStopping(run.id);
        runs.stop(run.id).catch((error: unknown) => {
            if (!here.current) return;
            setStopping(null);
            void Modal.alertAsync(t('common.error'), resolveActionExecutionErrorMessage(error, t('common.requestFailed')));
        });
    });

    const names = readSuiteStartingState(draftStore.get()).services;
    const unsavedId = run?.serviceId ?? null;
    const unsavedService = names.find(service => service.id === unsavedId);
    // Another file chosen since then has the answers this Run didn't save.
    const [missed, setMissed] = React.useState<Readonly<{ runId: string; file: string | undefined }> | null>(null);
    if (run && unsavedId !== null && outcome?.status === 'unsaved' && missed?.runId !== run.id) setMissed({ runId: run.id, file: unsavedService?.recordingFile });
    const told = starting === null && run && notice?.runId === run.id && notice.file === unsavedService?.recordingFile ? notice.reason : null;
    const reason = told ?? (starting || !run || outcome?.status !== 'unsaved' || (missed?.runId === run.id && missed.file !== unsavedService?.recordingFile) ? null
        : describeUnsavedAnswers(run.state === 'cancelled' ? 'cancelled' : outcome.errorCode, unsavedService?.name ?? '', outcome.count,
            unsavedService !== undefined && hasSuiteServiceAnswers(unsavedService)));
    const canRecord = editable && sources !== null && runs !== null;
    const activeId = starting ? starting.serviceId : goesOn ? run?.serviceId ?? null : null;
    const active = starting !== null || goesOn;
    const count = starting === null && outcome?.status === 'recording' ? outcome.count ?? null : null;
    const stoppable = active && editable && (starting ? true : run !== null && stopping !== run.id && !isTerminalWorkflowRunState(run.state));
    const savedBy = run && outcome?.status === 'saved' ? run.id : null;
    const unsaved = React.useMemo(() => reason !== null && unsavedId !== null ? { serviceId: unsavedId, reason } : null,
        [reason, unsavedId]);
    const seen = runs?.outsideServices ?? NONE_SEEN;
    const value = React.useMemo((): SuiteAnswerRecording => ({
        record: canRecord ? record : null,
        active: active ? { serviceId: activeId, count, stop: stoppable ? stop : null } : null,
        unsaved,
        savedBy,
        seen,
    }), [active, activeId, canRecord, count, record, savedBy, seen, stop, stoppable, unsaved]);
    const [store] = React.useState(() => createWorkflowEditorReadable(value));
    store.stage(value);
    React.useLayoutEffect(() => { store.publish(); });
    return store;
}
