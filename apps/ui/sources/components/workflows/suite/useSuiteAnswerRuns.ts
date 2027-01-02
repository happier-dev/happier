import { compileBrowserRequestOriginDecisionV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import type { WorkflowSuiteAnswerRecordingResultV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import * as React from 'react';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { projectWorkflowCaptureMetadata } from '@/sync/domains/workflows/workflowCaptureMetadata';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { readSuiteStartingState, type SuiteOutsideService, type SuiteOutsideServices } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { isFailureOfHomeItself, isFailureToReachHome } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { useWorkflowRunRows } from '@/sync/store/hooks';

import { useWorkflowRunWindow } from '../library/workflowLibraryReads';
import { useOpenedWorkflowRunDetail } from '../run/useOpenedWorkflowRunDetail';
import { useWorkflowRunNowController } from '../run/useWorkflowRunNowController';
import type { SuiteAnswerRun, SuiteAnswerRuns } from './useSuiteAnswerRecording';
import type { SuitePlace } from './suiteStartingStateSources';

const ignoreFailure = () => {};
const NO_OUTSIDE_SERVICES: SuiteOutsideServices = [];

type RecordingRead = {
    invocationId: string;
    revision: number;
    rootRevision: string | undefined;
    controller: AbortController;
    state: 'reading' | 'reconnected' | 'pending';
};

type StartedRecording = Readonly<{
    runId: string;
    serviceId: string;
    suiteId: string;
    lifetime: ServerAccountScopeLifetime;
    inlineService?: SuiteOutsideService;
    answer?: WorkflowSuiteAnswerRecordingResultV1 | { errorCode: string };
}>;

/** Outside services and answer recording from the newest Run of a suite saved on the Home. */
export function useSuiteAnswerRuns(
    suiteId: string | null,
    place: SuitePlace | null,
    accountLifetime: ServerAccountScopeLifetime | null | undefined,
    services: SuiteOutsideServices = NO_OUTSIDE_SERVICES,
): SuiteAnswerRuns | null {
    const activeLifetime = useActiveServerAccountScopeLifetime(accountLifetime === undefined);
    const lifetime = accountLifetime === undefined ? activeLifetime : accountLifetime;
    const { rows } = useWorkflowRunWindow(`source:${suiteId ?? ''}`, { enabled: suiteId !== null, ...(accountLifetime === undefined ? {} : { accountLifetime }) });
    const runNow = useWorkflowRunNowController(accountLifetime);
    const [started, setStarted] = React.useState<StartedRecording | null>(null);
    const currentStart = started && lifetime && started.lifetime.isCurrent() && started.suiteId === suiteId
        && areServerAccountScopesEqual(started.lifetime.scope, lifetime.scope) ? started : null;
    const runId = currentStart?.runId;
    const ids = React.useMemo(() => runId === undefined ? [] : [runId], [runId]);
    const [ownRow] = useWorkflowRunRows(ids, { scope: lifetime?.scope, retainDemand: true });
    const own = ownRow?.summary ?? null;

    // Keep using the editor's Run for recording even if a newer Run appears in the list.
    const newest = rows[0]?.summary ?? null;
    const summary = own ?? newest;
    const origins = newest && (!own || newest.createdAt > own.createdAt) ? newest.outsideServiceOrigins : own?.outsideServiceOrigins;
    const read = React.useRef<RecordingRead | null>(null);
    const [wake, wakeReads] = React.useReducer((version: number) => version + 1, 0);
    React.useEffect(() => {
        if (!lifetime || runId === undefined) return;
        const unsubscribe = subscribeHomeAccountChange(event => {
            const request = read.current;
            if (event.source !== 'connected' || !lifetime.isCurrent() || !request) return;
            if (request.state === 'pending') {
                read.current = null;
                wakeReads();
            } else {
                request.state = 'reconnected';
            }
        }, {
            serverIds: [lifetime.scope.serverId],
            reconnect: { readNotCurrent: () => read.current !== null },
        });
        return () => {
            unsubscribe();
            read.current?.controller.abort();
            read.current = null;
        };
    }, [lifetime, runId]);
    React.useEffect(() => {
        const root = own?.stepProgressCurrentness;
        if (!lifetime?.isCurrent() || !currentStart?.inlineService || currentStart.answer || own?.state !== 'succeeded' || !root
            || own.answerRecording?.status === 'recording' || own.answerRecording?.status === 'unsaved') {
            read.current?.controller.abort();
            read.current = null;
            return;
        }
        const previous = read.current;
        if (previous?.invocationId === root.recordId && previous.revision === own.revision
            && previous.rootRevision === root.contentRevision) return;
        previous?.controller.abort();
        const controller = new AbortController();
        const request: RecordingRead = { invocationId: root.recordId, revision: own.revision, rootRevision: root.contentRevision, controller, state: 'reading' };
        read.current = request;
        const settle = (answer: NonNullable<StartedRecording['answer']>) => {
            if (controller.signal.aborted || !lifetime.isCurrent()) return;
            setStarted(previous => previous === currentStart ? { ...currentStart, answer } : previous);
        };
        const waitForChange = () => {
            if (request.state === 'reconnected') {
                read.current = null;
                wakeReads();
            } else {
                request.state = 'pending';
            }
        };
        const actions = createWorkflowRunDetailActions({ accountLifetime: lifetime });
        void actions.getInvocation({ runId: currentStart.runId, invocationId: root.recordId }, controller.signal).then(({ suiteAnswerRecording: answer }) => {
            if (controller.signal.aborted) return;
            if (answer?.serviceId === currentStart.serviceId) settle(answer);
            else if (answer) settle({ errorCode: 'browser_har_no_answers' });
            // The compact status can be absent while the daemon is still publishing the attachment.
            else waitForChange();
        }, error => {
            if (controller.signal.aborted) return;
            if (error instanceof WorkflowActionError && error.code && !isFailureToReachHome(error.actionFailure)
                && !isFailureOfHomeItself(error.actionFailure ?? error)) {
                settle({ errorCode: error.code });
            } else {
                waitForChange();
            }
        });
    }, [currentStart, lifetime, own, wake]);
    const outsideServices = React.useMemo((): SuiteOutsideServices => {
        if (!origins?.length) return NO_OUTSIDE_SERVICES;
        const existing = compileBrowserRequestOriginDecisionV1({ v: 1, services: [...services] });
        const savedIds = new Set(services.map(service => service.id));
        const discovered = origins.flatMap(origin => {
            if (existing(origin)) return [];
            let id = `observed:${encodeURIComponent(origin)}`;
            while (savedIds.has(id)) id += ':';
            return [{ id, name: new URL(origin).hostname, origins: [origin], mode: 'passThrough' as const }];
        });
        return discovered.length === 0 ? NO_OUTSIDE_SERVICES : discovered;
    }, [origins, services]);
    const pageRecording = summary !== null && summary.id === currentStart?.runId ? currentStart : null;
    const startedHere = pageRecording !== null;
    const inline = React.useMemo((): SuiteAnswerRun['inline'] => {
        if (!pageRecording?.inlineService) return undefined;
        const result = pageRecording.answer && 'kind' in pageRecording.answer ? pageRecording.answer : undefined;
        return { service: pageRecording.inlineService, ...(result ? { result } : {}) };
    }, [pageRecording]);
    const readFailure = pageRecording?.answer && 'errorCode' in pageRecording.answer ? pageRecording.answer.errorCode : null;
    const storedRecording = summary?.answerRecording;
    const recording = React.useMemo((): SuiteAnswerRun['recording'] => readFailure
        ? { status: 'unsaved', errorCode: readFailure, count: storedRecording?.count ?? 0 } : storedRecording,
    [readFailure, storedRecording]);
    const knownService = pageRecording?.serviceId ?? (recording?.status === 'saved' ? recording.serviceId : null);
    // Only the definition a Run was started with names the service it records.
    const detail = useOpenedWorkflowRunDetail(summary !== null && recording && knownService === null ? summary.id : null, lifetime, { attempt: 0, reportFailure: ignoreFailure });
    const serviceId = knownService ?? (detail ? readSuiteStartingState({ ...detail.definition, draftId: detail.run.id, name: '' }).services.find(service => service.record)?.id ?? null : null);
    const latest = React.useMemo((): SuiteAnswerRun | null => summary === null || (!recording && !startedHere) ? null
        : { id: summary.id, state: summary.state, recording, serviceId, startedHere, ...(inline ? { inline } : {}) }, [inline, recording, serviceId, startedHere, summary]);

    const start = useEventCallback(async ({ serviceId, inlineService, definition, draft }: Parameters<SuiteAnswerRuns['start']>[0]) => {
        if (suiteId === null || place === null || !lifetime) return;
        const title = draft.name.trim();
        const accepted = await runNow.runNow({
            source: { kind: 'inline', sourceArtifactId: suiteId, definition },
            ...(title === '' ? {} : { metadata: { title, ...projectWorkflowCaptureMetadata(draft) } }),
            project: { machineId: place.machineId, directory: place.directory },
        });
        if (accepted && lifetime.isCurrent()) {
            setStarted({ runId: accepted.run.id, serviceId, suiteId, lifetime, ...(inlineService ? { inlineService } : {}) });
        }
    });
    const stop = useEventCallback(async (runId: string) => {
        if (!lifetime || summary?.id !== runId) return;
        await createWorkflowRunDetailActions({ accountLifetime: lifetime }).cancelCurrentRun({ runId, expectedRevision: summary.revision }, lifetime.isCurrent);
    });
    const cancelStart = runNow.pendingStop?.cancel ?? null;
    return React.useMemo(() => suiteId === null || place === null ? null : { latest, outsideServices, start, cancelStart, stop },
        [cancelStart, latest, outsideServices, place, start, stop, suiteId]);
}
