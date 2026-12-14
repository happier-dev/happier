import { buildDeterministicSessionWorkStateItemId } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateItemIds';
import { mergeSessionWorkStateV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import { readSessionWorkStateV1FromMetadata, writeSessionWorkStateV1ToMetadata } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import type { SessionWorkStateItemKindV1, SessionWorkStateTruncationV1, SessionWorkStateV1 } from '@happier-dev/protocol';

const SOURCE_PREFIX_MARKER = '__happier_source_prefix__';

/** One work-state source's normalized publication: the input both the runner and its daemon merge. */
export type SessionWorkStateSourcePublication = Readonly<{
    sourceKey: string;
    sourceFamily: string;
    itemKinds: readonly SessionWorkStateItemKindV1[];
    agentId: string;
    observedAtMs: number;
    items: readonly SessionWorkStateV1['items'][number][];
    primaryItemId: string | null;
    truncation?: SessionWorkStateTruncationV1;
    /** The transcript position current at publication; stamps step transitions. */
    transcriptSeq?: number;
}>;

function ownedItemPrefix(kind: SessionWorkStateItemKindV1, sourceFamily: string): string {
    const marked = buildDeterministicSessionWorkStateItemId({
        kind,
        sourceFamily,
        stableParts: [SOURCE_PREFIX_MARKER],
    });
    return marked.slice(0, -SOURCE_PREFIX_MARKER.length);
}

type WorkStateItemV1 = SessionWorkStateV1['items'][number];

export function readStepSeq(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/**
 * Pairs each published item with the same step in the source's previous snapshot.
 * Identity: same id (position for checklist publishers) and title, then the same title
 * (a re-plan inserted or reordered steps), then the same id (the step was renamed in place).
 * A finished step is never renamed in place: a different title in its position is a new plan's step.
 */
function matchPreviousSteps(
    items: readonly WorkStateItemV1[],
    previous: readonly WorkStateItemV1[],
): Array<WorkStateItemV1 | undefined> {
    const unmatched = new Set(previous);
    const matches: Array<WorkStateItemV1 | undefined> = items.map(() => undefined);
    const rules: Array<(item: WorkStateItemV1, prior: WorkStateItemV1) => boolean> = [
        (item, prior) => prior.id === item.id && prior.title === item.title,
        (item, prior) => prior.title === item.title,
        (item, prior) => prior.id === item.id && prior.status !== 'complete',
    ];
    for (const rule of rules) {
        items.forEach((item, index) => {
            if (matches[index]) return;
            for (const prior of unmatched) {
                if (prior.kind !== item.kind || !rule(item, prior)) continue;
                matches[index] = prior;
                unmatched.delete(prior);
                return;
            }
        });
    }
    return matches;
}

/**
 * Stamps task/todo steps with the transcript position current at publication: `startedSeq`
 * when a step first becomes active, `completedSeq` when it completes. Stamps carry across
 * replacement snapshots; an unchanged status is never restamped. One span per step: a step
 * that returns to active keeps its first `startedSeq` and drops `completedSeq`. A pending step has not
 * started, so it carries no span and owns no transcript rows.
 */
function stampStepBoundaries(params: Readonly<{
    items: readonly WorkStateItemV1[];
    previous: readonly WorkStateItemV1[];
    transcriptSeq: number | undefined;
}>): WorkStateItemV1[] {
    const matches = matchPreviousSteps(params.items, params.previous);
    return params.items.map((item, index) => {
        if (item.kind !== 'task' && item.kind !== 'todo') return item;
        if (item.status === 'pending') return item;
        const prior = matches[index];
        // Only a transition stamps; an unchanged status (including an old unstamped item) carries.
        const transitionSeq = prior?.status === item.status ? undefined : params.transcriptSeq;
        const startedSeq = readStepSeq(prior?.startedSeq)
            ?? (item.status === 'active' ? transitionSeq : undefined);
        const completedSeq = item.status !== 'complete'
            ? undefined
            : readStepSeq(prior?.completedSeq) ?? transitionSeq;
        return {
            ...item,
            ...(startedSeq === undefined ? {} : { startedSeq }),
            ...(completedSeq === undefined ? {} : { completedSeq }),
        };
    });
}

function buildAggregateTruncation(
    sourceTruncations: Readonly<Record<string, SessionWorkStateTruncationV1>>,
): SessionWorkStateTruncationV1 | undefined {
    const values = Object.values(sourceTruncations);
    if (values.length === 0) return undefined;
    const reason = values.some((value) => value.reason === 'item_limit')
        ? 'item_limit' as const
        : 'provider_limit' as const;
    const omittedCounts = values.map((value) => value.omittedCount);
    const omittedCount = omittedCounts.every((value): value is number => value !== undefined)
        ? omittedCounts.reduce((sum, value) => sum + value, 0)
        : undefined;
    return { reason, ...(omittedCount === undefined ? {} : { omittedCount }) };
}

/** Merges one source's publication into the Session's work state, keeping every other source's items. */
export function mergeSessionWorkStateSourcePublication(
    current: SessionWorkStateV1 | null,
    publication: SessionWorkStateSourcePublication,
): SessionWorkStateV1 {
    const sourceTruncations = {
        ...((current?.sourceTruncations && typeof current.sourceTruncations === 'object')
            ? current.sourceTruncations as Record<string, SessionWorkStateTruncationV1>
            : {}),
    };
    if (publication.truncation) sourceTruncations[publication.sourceKey] = publication.truncation;
    else delete sourceTruncations[publication.sourceKey];
    const ownedPrefixes = publication.itemKinds.map((kind) => ownedItemPrefix(kind, publication.sourceFamily));
    const items = stampStepBoundaries({
        items: publication.items,
        previous: (current?.items ?? [])
            .filter((item) => ownedPrefixes.some((prefix) => item.id.startsWith(prefix))),
        transcriptSeq: publication.transcriptSeq,
    });
    const aggregate = buildAggregateTruncation(sourceTruncations);
    const nextOwned = {
        v: 1 as const,
        backendId: publication.agentId,
        agentId: publication.agentId,
        updatedAt: publication.observedAtMs,
        items,
        primaryItemId: publication.primaryItemId,
        sourceTruncations,
        ...(aggregate ? { truncated: aggregate } : {}),
    } satisfies SessionWorkStateV1;
    return mergeSessionWorkStateV1({
        existing: current,
        nextOwned,
        ownedItemIdPrefixes: ownedPrefixes,
    }) as SessionWorkStateV1;
}

/** The owner-metadata write of one source publication, used by the runner and by its daemon. */
export function applySessionWorkStateSourcePublication<TMetadata extends Record<string, unknown>>(
    metadata: TMetadata,
    publication: SessionWorkStateSourcePublication,
): TMetadata {
    return writeSessionWorkStateV1ToMetadata(metadata,
        mergeSessionWorkStateSourcePublication(readSessionWorkStateV1FromMetadata(metadata), publication));
}
