import * as React from 'react';
import type { WorkflowRunInvocationIndexV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';

import { getStorage } from '@/sync/domains/state/storageStore';
import { workflowRunStoreKey, type WorkflowRunInvocationFact } from '@/sync/store/domains/workflowRuns';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { t } from '@/text';
import type { WorkflowFlowProjection } from '../flow/workflowFlowProjection';
import { resolveWorkflowConditionHeadline } from '../presentation/workflowConditionPresentation';
import { formatWorkflowInvocationElapsedLabel } from '../presentation/workflowUsagePresentation';
import type { WorkflowReviewerStatus } from './workflowRunReviewResult';
import {
    formatWorkflowOccurrenceLabel,
    type createWorkflowInvocationStructureProjector,
    type WorkflowInvocationStructureInputs,
} from './workflowInvocationStructure';

export type WorkflowActivityPresentation = Readonly<{
    reviewerStatuses?: ReadonlyMap<string, WorkflowReviewerStatus>;
    scope: ServerAccountScope | null;
    definition: WorkflowInvocationStructureInputs['definition'];
    projection: WorkflowFlowProjection | null;
    project: ReturnType<typeof createWorkflowInvocationStructureProjector>;
}>;

export type WorkflowActivityInvocationPresentation = Readonly<{
    statusPresentation?: WorkflowReviewerStatus;
    invocation: WorkflowRunInvocationIndexV1;
    label: string | null;
    occurrence: string | null;
    blockKind: string | null;
    elapsed: string | null;
}>;

type Present = (value: WorkflowActivityInvocationPresentation) => React.ReactElement;

const subscribeInactive = () => () => {};
const EMPTY_ADDRESSES: readonly Readonly<{ sessionId: string; serverId: string | undefined }>[] = Object.freeze([]);

type AncestorState = Readonly<{
    id: string;
    rawFact: WorkflowRunInvocationFact | undefined;
    parentId: string | null | undefined;
    blockId: unknown;
    scopeKey: unknown;
    ownsFrame: unknown;
    selectedBranch: unknown;
    labelScope: string | undefined;
    label: string | undefined;
}>;

type RowSnapshotCache = Readonly<{
    key: string;
    invocationId: string;
    fallbackInvocation: WorkflowRunInvocationIndexV1;
    project: WorkflowActivityPresentation['project'];
    selfRawFact: WorkflowRunInvocationFact | undefined;
    labelScopes: readonly string[] | null;
    ancestors: readonly AncestorState[];
    facts: readonly WorkflowRunInvocationFact[];
}>;

function readAncestorState(
    id: string,
    rawFact: WorkflowRunInvocationFact | undefined,
    project: WorkflowActivityPresentation['project'],
    labelScopes: readonly string[] | null,
): AncestorState {
    const needStructure = labelScopes === null;
    let labelScope: string | undefined;
    let label: string | undefined;
    if (rawFact !== undefined && labelScopes?.length !== 0) {
        const frameLabel = project.itemFrameLabel(rawFact, rawFact.opened);
        if (frameLabel && (labelScopes === null || labelScopes.includes(frameLabel.scopeKey))) {
            labelScope = frameLabel.scopeKey;
            label = frameLabel.label;
        }
    }
    return {
        id,
        rawFact,
        parentId: rawFact?.parentRecordId,
        blockId: needStructure ? project.ancestorStructureInput(rawFact, 'blockId') : undefined,
        scopeKey: needStructure ? project.ancestorStructureInput(rawFact, 'scopeKey') : undefined,
        ownsFrame: needStructure ? project.ancestorStructureInput(rawFact, 'ownsFrame') : undefined,
        selectedBranch: needStructure ? project.ancestorStructureInput(rawFact, 'selectedBranch') : undefined,
        labelScope,
        label,
    };
}

function ancestorStatesMatch(left: readonly AncestorState[], right: readonly AncestorState[]): boolean {
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
        const a = left[i]!;
        const b = right[i]!;
        if (
            a.id !== b.id
            || !Object.is(a.parentId, b.parentId)
            || !Object.is(a.blockId, b.blockId)
            || !Object.is(a.scopeKey, b.scopeKey)
            || !Object.is(a.ownsFrame, b.ownsFrame)
            || !Object.is(a.selectedBranch, b.selectedBranch)
            || !Object.is(a.labelScope, b.labelScope)
            || !Object.is(a.label, b.label)
        ) {
            return false;
        }
    }
    return true;
}

/**
 * Subscribe once per mounted row to its own fact and only the consumed ancestor
 * structure/item-label scalars, avoiding 1 + 7*depth root store listeners.
 */
function useRowInvocationFacts(
    invocation: WorkflowRunInvocationIndexV1,
    scope: ServerAccountScope | null,
    project: WorkflowActivityPresentation['project'],
): readonly WorkflowRunInvocationFact[] {
    const presented = useLayoutPresentationActive();
    const store = getStorage();
    const key = workflowRunStoreKey(invocation.runId, scope);
    const cacheRef = React.useRef<RowSnapshotCache | null>(null);
    const read = () => {
        const factsById = store.getState().workflowRunInvocationsByRunId[key]?.factsById;
        const selfRawFact = factsById?.[invocation.id];
        const cached = cacheRef.current;
        const sameContext = cached !== null
            && cached.key === key
            && cached.invocationId === invocation.id
            && cached.fallbackInvocation === invocation
            && cached.project === project
            && cached.selfRawFact === selfRawFact;
        if (sameContext) {
            let allRawIdentical = true;
            for (let i = 0; i < cached.ancestors.length; i += 1) {
                const anc = cached.ancestors[i]!;
                if (factsById?.[anc.id] !== anc.rawFact) {
                    allRawIdentical = false;
                    break;
                }
            }
            if (allRawIdentical) return cached.facts;
        }

        const selfFact: WorkflowRunInvocationFact = selfRawFact ?? invocation;
        const labelScopes = sameContext ? cached.labelScopes : project.ancestorLabelScopes(selfRawFact?.opened);
        const ancestors: AncestorState[] = [];
        const seen = new Set<string>([selfFact.id]);
        let nextParentId = selfFact.parentRecordId;
        while (nextParentId !== null && !seen.has(nextParentId)) {
            seen.add(nextParentId);
            const rawFact = factsById?.[nextParentId];
            const state = readAncestorState(nextParentId, rawFact, project, labelScopes);
            ancestors.push(state);
            nextParentId = state.parentId ?? null;
        }

        if (sameContext && ancestorStatesMatch(cached.ancestors, ancestors)) {
            cacheRef.current = { ...cached, ancestors };
            return cached.facts;
        }

        const facts: WorkflowRunInvocationFact[] = [];
        for (let i = ancestors.length - 1; i >= 0; i -= 1) {
            const anc = ancestors[i]!;
            if (anc.rawFact === undefined) continue;
            let fact = anc.rawFact;
            if (labelScopes !== null && (anc.labelScope === undefined || anc.label === undefined)) {
                const { opened: _opened, ...index } = fact;
                fact = index;
            }
            facts.push(fact);
        }
        facts.push(selfFact);
        cacheRef.current = {
            key,
            invocationId: invocation.id,
            fallbackInvocation: invocation,
            project,
            selfRawFact,
            labelScopes,
            ancestors,
            facts,
        };
        return facts;
    };
    const subscribe = React.useCallback((listener: () => void) => store.subscribe(listener, { workflowRunInvocationsByRunId: [key] }), [store, key]);
    return React.useSyncExternalStore(presented ? subscribe : subscribeInactive, read, read);
}

/** Each mounted row reads only its own Session names through their existing privacy/title owners. */
function InvocationPresentation(props: Readonly<{
    facts: readonly WorkflowRunInvocationFact[];
    presentation: WorkflowActivityPresentation;
    children: Present;
}>): React.ReactElement {
    const { facts, presentation } = props;
    const presented = useLayoutPresentationActive();
    const invocation = facts[facts.length - 1]!;
    const baseProjection = React.useMemo(() => {
        const evidence = new Map(facts.flatMap(fact => fact.opened ? [[fact.id, fact.opened] as const] : []));
        const progress = new Map([...evidence].map(([id, opened]) => [id, opened.progress]));
        const sessionIds = new Set<string>();
        const inputs = { invocations: facts, progressByInvocationId: progress, invocationEvidenceById: evidence };
        const unnamed = presentation.project({ ...inputs, sessionDisplayLabelsById: {
            get(id) { sessionIds.add(id); return undefined; },
        } });
        const addresses = sessionIds.size === 0
            ? EMPTY_ADDRESSES
            : [...sessionIds].map(sessionId => ({ sessionId, serverId: presentation.scope?.serverId }));
        return { progress, inputs, unnamed, addresses };
    }, [facts, presentation.project, presentation.scope?.serverId]);

    const { progress, inputs, unnamed, addresses } = baseProjection;
    const activeAddresses = presented ? addresses : EMPTY_ADDRESSES;
    const titles = useSessionDisplayTitles(activeAddresses);
    const visible = useSessionRecordingVisibility(presented && addresses.length > 0);
    const entry = React.useMemo(() => {
        if (addresses.length === 0) return unnamed.get(invocation.id);
        const labels = new Map(addresses.flatMap((address, index) => {
            const title = visible(address) ? titles[index] : t('message.sessionReferenceUnavailable');
            return title == null ? [] : [[address.sessionId, title] as const];
        }));
        return presentation.project({ ...inputs, sessionDisplayLabelsById: labels }).get(invocation.id);
    }, [addresses, inputs, invocation.id, presentation.project, titles, unnamed, visible]);

    const node = entry?.nodeId == null ? undefined : presentation.projection?.nodesById.get(entry.nodeId);
    let label = node?.label ?? (entry?.blockId === '$root' ? t('workflows.run.untitled') : null);
    const block = node?.kind !== 'if' || entry?.blockId == null || presentation.definition === null
        ? null : findWorkflowBlock(presentation.definition, entry.blockId);
    if (block?.kind === 'if' && !block.name?.trim() && presentation.definition !== null) {
        const headline = resolveWorkflowConditionHeadline(presentation.definition, block.when, 'run');
        label = headline.unconditional === true ? headline.sentence
            : t('workflows.page.inspector.ifSentence', { condition: headline.sentence });
    }
    return props.children({ invocation, label, blockKind: node?.kind ?? null,
        statusPresentation: entry?.blockId == null ? undefined : presentation.reviewerStatuses?.get(entry.blockId),
        occurrence: formatWorkflowOccurrenceLabel(entry?.occurrence ?? [], presentation.projection) ?? null,
        elapsed: formatWorkflowInvocationElapsedLabel(progress.get(invocation.id)?.timing),
    });
}

/** Raw facts already keep per-id identity at the store; the recycler needs no whole-map invalidator. */
export function WorkflowActivityInvocation(props: Readonly<{
    invocation: WorkflowRunInvocationIndexV1;
    presentation: WorkflowActivityPresentation;
    children: Present;
}>): React.ReactElement {
    const facts = useRowInvocationFacts(props.invocation, props.presentation.scope, props.presentation.project);
    return <InvocationPresentation facts={facts} presentation={props.presentation}>{props.children}</InvocationPresentation>;
}
