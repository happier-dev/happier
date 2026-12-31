import * as React from 'react';
import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ImageRectV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';
import { isTerminalWorkflowInvocationLifecycleV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { useShallow } from 'zustand/react/shallow';

import { useWorkflowInlineRunInvocations } from '@/components/workflows/run/useWorkflowInlineRunControls';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getStorage, useStorage } from '@/sync/domains/state/storage';

import { readReviewTesterSessions } from '../../runningReviewerProgress';
import type { RunningTester } from '../useAddedTryItExpectations';
import { mergeAppFeatureDiscoveries, readAppFeatureDiscoveries, type AppFeatureUpdate } from './appFeatureDiscoveries';

/** One thing a tester found, and the picture taken of it while its screen was watched. */
export type AppMapFound = Readonly<{ tester: RunningTester; update: AppFeatureUpdate; still: Uint8Array | null }>;
type Found = Readonly<{ key: string; found: readonly AppMapFound[] }>;

const NOTHING: readonly AppMapFound[] = [];

/**
 * What the testers of one round reported about the app, read from their own Sessions: whole when the page opens, then
 * only the rows after the last read, each time a tester's Session or its step moves on. Nothing polls.
 */
export function useAppMapExploration(input: Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    round: ReviewArtifactV1['rounds'][number] | undefined;
    workflowRunId: string | null;
    enabled: boolean;
    /** Takes the picture of a part that has just been reported. */
    readPart?: React.RefObject<((sessionId: string, crop: ImageRectV1) => Promise<Uint8Array | null>) | null>;
}>): Readonly<{ found: readonly AppMapFound[]; testers: readonly RunningTester[] }> {
    const { enabled, lifetime, readPart, round, workflowRunId } = input;
    const runIds = React.useMemo(() => workflowRunId ? [workflowRunId] : [], [workflowRunId]);
    const { byRunId } = useWorkflowInlineRunInvocations({ runIds, accountLifetime: lifetime, enabled });
    const invocations = workflowRunId ? byRunId.get(workflowRunId) : undefined;
    const testerIds = round?.tryItReviewerIds;
    const outcomes = round?.reviewerOutcomes;
    const read = React.useMemo(() => {
        const steps = (invocations ?? []).map(({ index, progress }) => ({ lifecycle: index.lifecycle, progress }));
        const testers = new Map(readReviewTesterSessions(steps, testerIds).map(tester => [tester.sessionId, tester]));
        for (const { reviewerId, tryIt } of outcomes ?? []) {
            const sessionId = tryIt?.sourceTurn?.sessionId;
            if (sessionId) testers.set(sessionId, { reviewerId, sessionId });
        }
        return { testers: [...testers.values()], ended: steps.filter(({ lifecycle }) => isTerminalWorkflowInvocationLifecycleV1(lifecycle)).length };
    }, [invocations, outcomes, testerIds]);
    const key = JSON.stringify([lifetime?.scope.serverId, lifetime?.scope.accountId, read.testers]);
    // The list is read from its key, so a step that only moved on keeps the testers as they were.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const testers = React.useMemo(() => read.testers, [key]);
    const sessionIds = React.useMemo(() => testers.map(({ sessionId }) => sessionId), [testers]);
    const seqs = useStorage(useShallow(state => sessionIds.map(id => state.sessions[id]?.seq ?? 0)), { sessions: sessionIds });

    const [state, setState] = React.useState<Found>({ key: '', found: NOTHING });
    const reads = React.useRef({ key: '', known: new Map<string, readonly AppMapFound[]>(), cursors: new Map<string, number>() });
    const wake = React.useRef<(() => void) | null>(null);
    const takeStill = useEventCallback(async (sessionId: string, update: AppFeatureUpdate) => {
        const crop = update.discovery.picture?.crop;
        return crop ? await readPart?.current?.(sessionId, crop) ?? null : null;
    });
    React.useEffect(() => {
        if (!enabled || !lifetime || testers.length === 0) return undefined;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        // Turning to another page and back goes on after the last read.
        if (reads.current.key !== key) reads.current = { key, known: new Map(), cursors: new Map() };
        const { cursors, known } = reads.current;
        const watched = new Set<string>();
        let reading = false;
        let again = false;
        const readAll = async () => {
            if (reading) { again = true; return; }
            reading = true;
            do {
                again = false;
                for (const tester of testers) {
                    const { sessionId } = tester;
                    const upTo = getStorage().getState().sessions[sessionId]?.seq ?? 0;
                    const afterSeq = cursors.get(sessionId);
                    const answer = await readAppFeatureDiscoveries(lifetime.scope, { sessionId, afterSeq, signal: controller.signal }).catch(() => null);
                    if (controller.signal.aborted) return;
                    if (!answer?.ok) continue;
                    cursors.set(sessionId, Math.max(upTo, afterSeq ?? 0, ...answer.items.map(({ seq }) => seq)));
                    const watching = watched.has(sessionId);
                    watched.add(sessionId);
                    if (answer.items.length === 0) continue;
                    const before = new Map(known.get(sessionId)?.map(item => [item.update.discovery.page.name, item]));
                    for (const update of answer.items) {
                        const { name } = update.discovery.page;
                        // The screen stands where the last one was seen. What came before has its picture in the recording.
                        const still = watching && update === answer.items.at(-1) ? await takeStill(sessionId, update) : null;
                        if (controller.signal.aborted) return;
                        before.set(name, { tester, update, still: still ?? before.get(name)?.still ?? null });
                    }
                    known.set(sessionId, mergeAppFeatureDiscoveries([], [...before.values()].map(({ update }) => update))
                        .map(({ discovery }) => before.get(discovery.page.name)!));
                    // The same name from two testers is one feature: the later answer stands.
                    const byName = new Map([...known.values()].flat().map(item => [item.update.discovery.page.name, item]));
                    setState({ key, found: [...byName.values()] });
                }
            } while (again);
            reading = false;
        };
        wake.current = () => { void readAll(); };
        void readAll();
        return () => { wake.current = null; retirement.dispose(); controller.abort(); };
    }, [enabled, key, lifetime, takeStill, testers]);
    const moved = `${seqs.join()}:${read.ended}`;
    const seen = React.useRef(moved);
    React.useEffect(() => {
        if (seen.current === moved) return;
        seen.current = moved;
        wake.current?.();
    }, [moved]);
    return { found: state.key === key ? state.found : NOTHING, testers };
}
