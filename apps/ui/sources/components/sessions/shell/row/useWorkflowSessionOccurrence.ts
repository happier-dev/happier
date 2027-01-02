import * as React from 'react';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import type { SessionAwarenessOriginV1 } from '@happier-dev/protocol/sessions/awareness/projectionV1';
import type { WorkflowInvocationLifecycleV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { isReviewSessionStepV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import { readWorkflowSessionContinuationProducerV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowV1';

import type { StorageState } from '@/sync/store/types';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { WorkflowRunListRow, WorkflowRunRow, WorkflowRunInvocations } from '@/sync/store/domains/workflowRuns';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { projectWorkflowFlow } from '@/components/workflows/flow/workflowFlowProjection';
import { formatWorkflowOccurrenceLabel, projectWorkflowFlowRunStates, projectWorkflowInvocationStructure, resolveWorkflowInvocationBlockContext } from '@/components/workflows/run/workflowInvocationStructure';
import { isTerminalWorkflowInvocationLifecycle } from '@/components/work/status/resolveWorkStatusTone';
import { isWorkflowAttentionInvocation, isWorkflowRunStopPending } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { getPreferredLanguage, subscribePreferredLanguage } from '@/text/preferredLanguage';

type Occurrence = Readonly<{ title?: string; lifecycle?: WorkflowInvocationLifecycleV1; blockKind?: string; runStopPending?: boolean }>;
type Facts = WorkflowRunInvocations['factsById'];

// Sibling conversation rows consume one projection of the same immutable Run/fact
// snapshot. Rebuilding the whole invocation tree for each child would be quadratic.
type Detail = NonNullable<WorkflowRunRow['detail']>;
const projections = new WeakMap<Detail, WeakMap<Facts, Readonly<{
    language: string; summary: WorkflowRunListRow['summary']; occurrences: ReadonlyMap<string, Occurrence>;
}>>>();

function projectConversationOccurrences(detail: Detail, summary: WorkflowRunListRow['summary'], facts: Facts, language: string): ReadonlyMap<string, Occurrence> {
    let byFacts = projections.get(detail);
    const cached = byFacts?.get(facts);
    if (cached?.language === language && cached.summary === summary) return cached.occurrences;
    const result = new Map<string, Occurrence>();
    const { definition, acceptedContext } = detail;
    const invocations = Object.values(facts);
    const evidence = new Map(invocations.flatMap(fact => fact.opened ? [[fact.id, fact.opened] as const] : []));
    const progress = new Map([...evidence].map(([id, opened]) => [id, opened.progress]));
    const projection = projectWorkflowFlow(definition, acceptedContext.frozenChildren, undefined, { presentation: 'run' });
    const structure = projectWorkflowInvocationStructure({ definition, frozenChildren: acceptedContext.frozenChildren,
        invocations, progressByInvocationId: progress, invocationEvidenceById: evidence });
    const states = projectWorkflowFlowRunStates({ invocations, structure, progressByInvocationId: progress, projection });
    const reviewSteps = new Set([...walkWorkflowBlocks(definition.blocks, 'execution')]
        .flatMap(block => block.kind === 'step' && isReviewSessionStepV1(block) ? [block.id] : []));
    const sharedSessionSteps = new Set(acceptedContext.materializedLeaves.flatMap(leaf => {
        const producer = readWorkflowSessionContinuationProducerV1(leaf);
        return producer === undefined ? []
            : [JSON.stringify([leaf.sourceKey, producer]), JSON.stringify([leaf.sourceKey, leaf.blockId])];
    }));
    const attentionSessions = new Set<string>();
    for (const occurrences of states.values()) for (const occurrence of occurrences) {
        const opened = evidence.get(occurrence.invocationId);
        const execution = opened?.progress.execution;
        if (!opened || opened.index.attempt !== occurrence.attempt || opened.progress.attempt !== occurrence.attempt
            || execution?.kind !== 'session') continue;
        const sessionId = execution.sessionId;
        const attention = isWorkflowAttentionInvocation(opened.index,
            structure.get(occurrence.invocationId)?.coverageKind, summary?.state);
        // Like Review next, the first actionable occurrence leads. Unsettled
        // work leads settled siblings; an entirely settled conversation uses its last indexed occurrence.
        if (attentionSessions.has(sessionId)) continue;
        const previous = result.get(sessionId);
        if (!attention && previous?.lifecycle !== undefined
            && !isTerminalWorkflowInvocationLifecycle(previous.lifecycle)) continue;
        if (attention) attentionSessions.add(sessionId);
        const node = projection.nodesById.get(occurrence.nodeId);
        if (!node) continue;
        const coordinates = structure.get(occurrence.invocationId)?.occurrence ?? [];
        const invocationPath = opened.progress.invocationPath;
        const source = sharedSessionSteps.size === 0 ? undefined : resolveWorkflowInvocationBlockContext({
            definition, frozenChildren: acceptedContext.frozenChildren, invocationPath,
        });
        const usesSessionTitle = source !== undefined
            && sharedSessionSteps.has(JSON.stringify([source.sourceRef ?? '$root', invocationPath.blockId]));
        const title = usesSessionTitle ? undefined : reviewSteps.has(node.nodeId) ? node.label
            : [node.stepOrdinal, node.label, formatWorkflowOccurrenceLabel(coordinates, projection)].filter(Boolean).join(' · ');
        result.set(sessionId, {
            title,
            lifecycle: occurrence.lifecycle, blockKind: opened.progress.blockKind,
            runStopPending: isWorkflowRunStopPending(summary ?? detail.run),
        });
    }
    if (!byFacts) { byFacts = new WeakMap(); projections.set(detail, byFacts); }
    byFacts.set(facts, { language, summary, occurrences: result });
    return result;
}

type OccurrenceAddress = Readonly<{
    sessionId: string; origin?: SessionAwarenessOriginV1; serverId?: string; enabled: boolean;
}>;

function requestedOccurrenceRunId(address: OccurrenceAddress): string | undefined {
    return address.enabled && address.origin?.kind === 'run_step' ? address.origin.runId : undefined;
}

function occurrenceRunKey(scope: StorageState['profileScope'], address: OccurrenceAddress): string | null {
    const runId = requestedOccurrenceRunId(address);
    if (!runId || !scope
        || (address.serverId && !areServerProfileIdentifiersEquivalent(scope.serverId, address.serverId))) return null;
    return workflowRunStoreKey(runId);
}

/** The same held Workflow occurrence the visible row uses, read when naming it in an action. */
export function readWorkflowSessionOccurrence(state: StorageState, address: OccurrenceAddress): Occurrence | null {
    const key = occurrenceRunKey(state.profileScope, address);
    if (!key) return null;
    const detail = state.workflowRunDetailsById[key];
    const facts = state.workflowRunInvocationsByRunId[key]?.factsById;
    if (!detail || !facts) return null;
    const summary = state.workflowRunsById[key]?.summary ?? null;
    return projectConversationOccurrences(detail, summary, facts, getPreferredLanguage()).get(address.sessionId) ?? null;
}

/** A nested Workflow conversation previews the Map's exact occurrence when that evidence is available. */
export function useWorkflowSessionOccurrence(params: OccurrenceAddress): Occurrence | null {
    const runId = requestedOccurrenceRunId(params);
    const runKey = useStorage(state => runId ? occurrenceRunKey(state.profileScope, params) : null);
    const summary = useStorage(state => runKey ? state.workflowRunsById[runKey]?.summary ?? null : null,
        runKey ? { workflowRunsById: [runKey] } : undefined);
    const detail = useStorage(state => runKey ? state.workflowRunDetailsById[runKey] : undefined,
        runKey ? { workflowRunDetailsById: [runKey] } : undefined);
    const facts = useStorage(state => runKey ? state.workflowRunInvocationsByRunId[runKey]?.factsById ?? null : null,
        runKey ? { workflowRunInvocationsByRunId: [runKey] } : undefined);
    const hasOccurrenceInputs = Boolean(detail && facts);
    const subscribeLanguage = React.useCallback((listener: () => void) =>
        hasOccurrenceInputs ? subscribePreferredLanguage(listener) : () => {}, [hasOccurrenceInputs]);
    const readLanguage = () => hasOccurrenceInputs ? getPreferredLanguage() : null;
    const language = React.useSyncExternalStore(subscribeLanguage, readLanguage, readLanguage);
    return React.useMemo(() => {
        // Without exact evidence, keep the canonical saved Session title. History
        // must not replace the authored step name with a generic Workflow label.
        return detail && facts && language ? projectConversationOccurrences(detail, summary, facts, language).get(params.sessionId) ?? null : null;
    }, [detail, facts, language, params.sessionId, summary]);
}
