import { compileBrowserRequestOriginDecisionV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import * as React from 'react';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { projectWorkflowCaptureMetadata } from '@/sync/domains/workflows/workflowCaptureMetadata';
import { createWorkflowRunDetailActions } from '@/sync/domains/workflows/workflowRunDetailActions';
import { readSuiteStartingState, type SuiteOutsideServices } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { useWorkflowRun } from '@/sync/store/hooks';

import { useWorkflowRunWindow } from '../library/workflowLibraryReads';
import { useOpenedWorkflowRunDetail } from '../run/useOpenedWorkflowRunDetail';
import { useWorkflowRunNowController } from '../run/useWorkflowRunNowController';
import type { SuiteAnswerRun, SuiteAnswerRuns } from './useSuiteAnswerRecording';
import type { SuitePlace } from './suiteStartingStateSources';

const ignoreFailure = () => {};
const NO_OUTSIDE_SERVICES: SuiteOutsideServices = [];

/** Outside services and answer recording from the newest Run of a suite saved on the Home. */
export function useSuiteAnswerRuns(
    suiteId: string | null,
    place: SuitePlace | null,
    accountLifetime: ServerAccountScopeLifetime | null | undefined,
    services: SuiteOutsideServices = NO_OUTSIDE_SERVICES,
): (SuiteAnswerRuns & Readonly<{ outsideServices: SuiteOutsideServices }>) | null {
    const activeLifetime = useActiveServerAccountScopeLifetime(accountLifetime === undefined);
    const lifetime = accountLifetime === undefined ? activeLifetime : accountLifetime;
    const { rows } = useWorkflowRunWindow(`source:${suiteId ?? ''}`, { enabled: suiteId !== null, ...(accountLifetime === undefined ? {} : { accountLifetime }) });
    const runNow = useWorkflowRunNowController(accountLifetime);
    const [started, setStarted] = React.useState<Readonly<{ runId: string; serviceId: string }> | null>(null);
    const startedRow = useWorkflowRun(started?.runId, { scope: lifetime?.scope });

    // The page's own start shows at once; the suite's list learns of it a moment later.
    const newest = rows[0]?.summary ?? null;
    const own = startedRow?.summary ?? null;
    const summary = own !== null && (newest === null || newest.id === own.id || newest.createdAt <= own.createdAt) ? own : newest;
    const origins = summary?.outsideServiceOrigins;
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
    const recording = summary?.answerRecording;
    const startedHere = summary !== null && summary.id === started?.runId;
    const knownService = startedHere ? started.serviceId : recording?.status === 'saved' ? recording.serviceId : null;
    // Only the definition a Run was started with names the service it records.
    const detail = useOpenedWorkflowRunDetail(summary !== null && recording && knownService === null ? summary.id : null, lifetime, { attempt: 0, reportFailure: ignoreFailure });
    const serviceId = knownService ?? (detail ? readSuiteStartingState({ ...detail.definition, draftId: detail.run.id, name: '' }).services.find(service => service.record)?.id ?? null : null);
    const latest = React.useMemo((): SuiteAnswerRun | null => summary === null || (!recording && !startedHere) ? null
        : { id: summary.id, state: summary.state, recording, serviceId, startedHere }, [recording, serviceId, startedHere, summary]);

    const start = useEventCallback(async ({ serviceId, definition, draft }: Parameters<SuiteAnswerRuns['start']>[0]) => {
        if (suiteId === null || place === null) return;
        const title = draft.name.trim();
        const accepted = await runNow.runNow({
            source: { kind: 'inline', sourceArtifactId: suiteId, definition },
            ...(title === '' ? {} : { metadata: { title, ...projectWorkflowCaptureMetadata(draft) } }),
            project: { machineId: place.machineId, directory: place.directory },
        });
        if (accepted) setStarted({ runId: accepted.run.id, serviceId });
    });
    const stop = useEventCallback(async (runId: string) => {
        if (!lifetime || summary?.id !== runId) return;
        await createWorkflowRunDetailActions({ accountLifetime: lifetime }).cancelCurrentRun({ runId, expectedRevision: summary.revision }, lifetime.isCurrent);
    });
    const cancelStart = runNow.pendingStop?.cancel ?? null;
    return React.useMemo(() => suiteId === null || place === null ? null : { latest, outsideServices, start, cancelStart, stop },
        [cancelStart, latest, outsideServices, place, start, stop, suiteId]);
}
