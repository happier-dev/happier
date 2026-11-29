import { SessionWorkStateItemV1Schema, readSessionWorkStateV1FromMetadata, writeSessionWorkStateV1ToMetadata } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { buildDeterministicSessionWorkStateItemId } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateItemIds';
import { mergeSessionWorkStateV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import type { SessionWorkStateItemKindV1, SessionWorkStateTruncationV1, SessionWorkStateV1 } from '@happier-dev/protocol';
import { createSessionTaskSnapshotPublisher } from '@happier-dev/plugin-sdk/sessions/work-state';
import type {
    WorkStatePublisher,
    WorkStateService,
    WorkStateItem,
    WorkStateTruncation,
} from '@happier-dev/plugin-sdk/sessions/work-state';

import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { HostRuntimeLimitMeasurementRecorder } from '@/agent/runtime/state/runtimeLimitMeasurement';
import { deterministicStringify } from '@/utils/deterministicJson';
import { logger } from '@/ui/logger';

const SOURCE_PREFIX_MARKER = '__happier_source_prefix__';

type WorkStateSourceDeclaration = Readonly<{
    id: string;
    itemKinds: readonly SessionWorkStateItemKindV1[];
}>;

type PublisherState = {
    sourceSequence: number;
    fingerprint: string | null;
    revision: string;
    queue: Promise<void>;
};

function diagnostic(code: string, message?: string) {
    return {
        code,
        severity: 'error' as const,
        ...(message ? { message } : {}),
    };
}

function qualifiedSourceFamily(params: Readonly<{
    pluginId: string;
    contributionId: string;
    declaredSourceId: string;
}>): string {
    return `plugin-agent/${params.pluginId}/${params.contributionId}/${params.declaredSourceId}`;
}

function qualifiedItemId(params: Readonly<{
    kind: SessionWorkStateItemKindV1;
    sourceFamily: string;
    localId: string;
}>): string {
    return buildDeterministicSessionWorkStateItemId({
        kind: params.kind,
        sourceFamily: params.sourceFamily,
        stableParts: [params.localId],
    });
}

function ownedItemPrefix(kind: SessionWorkStateItemKindV1, sourceFamily: string): string {
    const marked = buildDeterministicSessionWorkStateItemId({
        kind,
        sourceFamily,
        stableParts: [SOURCE_PREFIX_MARKER],
    });
    return marked.slice(0, -SOURCE_PREFIX_MARKER.length);
}

function normalizeTruncation(
    truncation: WorkStateTruncation | undefined,
): SessionWorkStateTruncationV1 | undefined {
    if (!truncation) return undefined;
    if (truncation.reason === 'itemLimit') {
        return { reason: 'item_limit', omittedCount: truncation.omittedCount };
    }
    return {
        reason: 'provider_limit',
        ...(truncation.omittedCount === undefined ? {} : { omittedCount: truncation.omittedCount }),
        // The durable V1 display schema has one provider-limited bucket. Preserve the
        // public source-local reason as passthrough data instead of erasing byte-limit truth.
        sourceReason: truncation.reason,
    };
}

function normalizeItem(params: Readonly<{
    item: WorkStateItem;
    agentId: string;
    sourceFamily: string;
}>): SessionWorkStateV1['items'][number] | null {
    const item = params.item;
    const localId = item.localId.trim();
    if (!localId) return null;
    const parsed = SessionWorkStateItemV1Schema.safeParse({
        id: qualifiedItemId({ kind: item.kind, sourceFamily: params.sourceFamily, localId }),
        kind: item.kind,
        origin: item.origin,
        status: item.status,
        ...(item.statusReason ? { statusReason: item.statusReason } : {}),
        title: item.title,
        ...(item.summary === undefined ? {} : { summary: item.summary }),
        agentId: params.agentId,
        ...(item.providerRef === undefined ? {} : { vendorRef: item.providerRef }),
        ...(item.order === undefined ? {} : { order: item.order }),
        ...(item.parentProviderRef === undefined ? {} : { parentId: item.parentProviderRef }),
        ...(item.priority === undefined ? {} : { priority: item.priority }),
        ...(item.progress === undefined ? {} : { progress: item.progress }),
        ...(item.tokenBudget === undefined ? {} : { tokenBudget: item.tokenBudget }),
        ...(item.tokensUsed === undefined ? {} : { tokensUsed: item.tokensUsed }),
        ...(item.timeUsedSeconds === undefined ? {} : { timeUsedSeconds: item.timeUsedSeconds }),
        ...(item.createdAtMs === undefined ? {} : { createdAt: item.createdAtMs }),
        ...(item.startedAtMs === undefined ? {} : { startedAt: item.startedAtMs }),
        ...(item.completedAtMs === undefined ? {} : { completedAt: item.completedAtMs }),
        updatedAt: item.updatedAtMs,
        ...(item.providerData === undefined ? {} : { providerData: item.providerData }),
    });
    return parsed.success ? parsed.data : null;
}

type WorkStateItemV1 = SessionWorkStateV1['items'][number];

function readStepSeq(value: unknown): number | undefined {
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

function validateAndNormalizePublication(params: Readonly<{
    request: Parameters<WorkStatePublisher['publish']>[0];
    declaration: WorkStateSourceDeclaration;
    agentId: string;
    sourceFamily: string;
}>): Readonly<{
    fingerprint: string;
    items: SessionWorkStateV1['items'];
    primaryItemId: string | null;
    truncation?: SessionWorkStateTruncationV1;
}> | null {
    const { request } = params;
    if (!Number.isSafeInteger(request.sourceSequence) || request.sourceSequence < 0) return null;
    if (!Number.isSafeInteger(request.observedAtMs) || request.observedAtMs < 0) return null;
    if (
        request.truncation?.reason === 'itemLimit'
        && request.truncation.omittedCount <= 0
    ) return null;
    if (
        request.truncation?.omittedCount !== undefined
        && (!Number.isSafeInteger(request.truncation.omittedCount) || request.truncation.omittedCount < 0)
    ) return null;

    const localIds = new Set<string>();
    const items: SessionWorkStateV1['items'][number][] = [];
    for (const item of request.items) {
        const localId = item.localId.trim();
        if (!localId || localIds.has(localId) || !params.declaration.itemKinds.includes(item.kind)) return null;
        localIds.add(localId);
        const normalized = normalizeItem({ item, agentId: params.agentId, sourceFamily: params.sourceFamily });
        if (!normalized) return null;
        items.push(normalized);
    }

    const primaryLocalId = request.primaryLocalId?.trim() || null;
    if (primaryLocalId && !localIds.has(primaryLocalId)) return null;
    const truncation = normalizeTruncation(request.truncation);
    const normalizedForFingerprint = {
        sourceSequence: request.sourceSequence,
        observedAtMs: request.observedAtMs,
        items,
        primaryItemId: primaryLocalId
            ? qualifiedItemId({
                kind: request.items.find((item) => item.localId.trim() === primaryLocalId)!.kind,
                sourceFamily: params.sourceFamily,
                localId: primaryLocalId,
            })
            : null,
        ...(truncation ? { truncation } : {}),
    };
    const fingerprint = deterministicStringify(normalizedForFingerprint);
    return {
        fingerprint,
        items,
        primaryItemId: normalizedForFingerprint.primaryItemId,
        ...(truncation ? { truncation } : {}),
    };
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

function unavailablePublisher(code: string): WorkStatePublisher {
    return Object.freeze({
        async publish() {
            return { status: 'unavailable' as const, diagnostic: diagnostic(code) };
        },
    });
}

export function createNativeAgentSessionWorkStateService(params: Readonly<{
    session: Pick<ApiSessionClient, 'sessionId' | 'updateMetadata'>
        & Partial<Pick<ApiSessionClient, 'getLastObservedMessageSeq'>>;
    pluginId: string;
    contributionId: string;
    agentId: string;
    occurrenceId: string;
    /** Optional retained-Run scope; keeps source truncation/replacement isolated across Runs. */
    executionRunId?: string;
    declarations: readonly WorkStateSourceDeclaration[];
    isCurrent: () => boolean;
    recordRuntimeLimitMeasurement?: HostRuntimeLimitMeasurementRecorder;
}>): WorkStateService {
    const declarations = new Map(params.declarations.map((declaration) => [declaration.id, declaration]));
    const publishers = new Map<string, WorkStatePublisher>();
    let revisionOrdinal = 0;

    return Object.freeze({
        publisher(declaredSourceId: string) {
            const declaration = declarations.get(declaredSourceId);
            if (!declaration) return unavailablePublisher('agent_work_state_source_unavailable');
            const existing = publishers.get(declaredSourceId);
            if (existing) return existing;

            const sourceFamily = qualifiedSourceFamily({
                pluginId: params.pluginId,
                contributionId: params.contributionId,
                declaredSourceId,
            });
            const sourceKey = [
                params.pluginId,
                params.contributionId,
                params.executionRunId?.trim() || 'session',
                declaredSourceId,
            ].join('/');
            const state: PublisherState = {
                sourceSequence: -1,
                fingerprint: null,
                revision: `${params.occurrenceId}:0`,
                queue: Promise.resolve(),
            };
            const publisher: WorkStatePublisher = Object.freeze({
                publish(
                    request: Parameters<WorkStatePublisher['publish']>[0],
                    options?: Parameters<WorkStatePublisher['publish']>[1],
                ) {
                    // Order steps by the transcript position at publication, not by when the queued write lands.
                    const transcriptSeq = readStepSeq(params.session.getLastObservedMessageSeq?.());
                    let resolveResult!: (result: Awaited<ReturnType<WorkStatePublisher['publish']>>) => void;
                    const result = new Promise<Awaited<ReturnType<WorkStatePublisher['publish']>>>((resolve) => {
                        resolveResult = resolve;
                    });
                    state.queue = state.queue.then(async () => {
                        if (options?.signal?.aborted) {
                            resolveResult({
                                status: 'unavailable',
                                diagnostic: diagnostic('agent_work_state_publish_aborted'),
                            });
                            return;
                        }
                        if (!params.isCurrent()) {
                            resolveResult({
                                status: 'unavailable',
                                diagnostic: diagnostic('agent_work_state_generation_retired'),
                            });
                            return;
                        }
                        const normalized = validateAndNormalizePublication({
                            request,
                            declaration,
                            agentId: params.agentId,
                            sourceFamily,
                        });
                        if (!normalized) {
                            resolveResult({
                                status: 'conflict',
                                diagnostic: diagnostic('agent_work_state_invalid_publication'),
                            });
                            return;
                        }
                        if (request.sourceSequence < state.sourceSequence) {
                            resolveResult({
                                status: 'ignoredStale',
                                revision: state.revision,
                                currentSourceSequence: state.sourceSequence,
                            });
                            return;
                        }
                        if (request.sourceSequence === state.sourceSequence) {
                            resolveResult(normalized.fingerprint === state.fingerprint
                                ? { status: 'unchanged', revision: state.revision, sourceSequence: request.sourceSequence }
                                : {
                                    status: 'conflict',
                                    diagnostic: diagnostic('agent_work_state_sequence_conflict'),
                                });
                            return;
                        }
                        params.recordRuntimeLimitMeasurement?.({
                            family: 'native-work-state-source',
                            decodedBytes: Buffer.byteLength(normalized.fingerprint, 'utf8'),
                            itemCount: normalized.items.length,
                        });

                        if (declaration.itemKinds.includes('goal')) {
                            logger.debug('[NativeAgentSession] Goal source projection', {
                                sessionId: params.session.sessionId,
                                sourceKey,
                                occurrenceId: params.occurrenceId,
                                sourceSequence: request.sourceSequence,
                                observedAtMs: request.observedAtMs,
                                goals: normalized.items.filter(item => item.kind === 'goal').map(item => ({
                                    id: item.id, status: item.status,
                                    tokenBudget: item.tokenBudget ?? null, updatedAt: item.updatedAt,
                                })),
                            });
                        }

                        let retiredDuringMerge = false;
                        try {
                            await params.session.updateMetadata((metadata) => {
                                if (!params.isCurrent()) {
                                    retiredDuringMerge = true;
                                    return metadata;
                                }
                                const current = readSessionWorkStateV1FromMetadata(metadata);
                                const sourceTruncations = {
                                    ...((current?.sourceTruncations && typeof current.sourceTruncations === 'object')
                                        ? current.sourceTruncations as Record<string, SessionWorkStateTruncationV1>
                                        : {}),
                                };
                                if (normalized.truncation) sourceTruncations[sourceKey] = normalized.truncation;
                                else delete sourceTruncations[sourceKey];
                                const ownedPrefixes = declaration.itemKinds.map((kind) => ownedItemPrefix(kind, sourceFamily));
                                const items = stampStepBoundaries({
                                    items: normalized.items,
                                    previous: (current?.items ?? [])
                                        .filter((item) => ownedPrefixes.some((prefix) => item.id.startsWith(prefix))),
                                    transcriptSeq,
                                });
                                const nextOwned = {
                                    v: 1 as const,
                                    backendId: params.agentId,
                                    agentId: params.agentId,
                                    updatedAt: request.observedAtMs,
                                    items,
                                    primaryItemId: normalized.primaryItemId,
                                    sourceTruncations,
                                    ...(buildAggregateTruncation(sourceTruncations)
                                        ? { truncated: buildAggregateTruncation(sourceTruncations) }
                                        : {}),
                                } satisfies SessionWorkStateV1;
                                const merged = mergeSessionWorkStateV1({
                                    existing: current,
                                    nextOwned,
                                    ownedItemIdPrefixes: ownedPrefixes,
                                });
                                params.recordRuntimeLimitMeasurement?.({
                                    family: 'native-work-state-aggregate',
                                    decodedBytes: Buffer.byteLength(
                                        JSON.stringify(merged),
                                        'utf8',
                                    ),
                                    itemCount: merged.items.length,
                                });
                                return writeSessionWorkStateV1ToMetadata(metadata, merged as SessionWorkStateV1);
                            });
                        } catch {
                            resolveResult({
                                status: 'unavailable',
                                diagnostic: diagnostic('agent_work_state_host_unavailable'),
                            });
                            return;
                        }
                        if (retiredDuringMerge || !params.isCurrent()) {
                            resolveResult({
                                status: 'unavailable',
                                diagnostic: diagnostic('agent_work_state_generation_retired'),
                            });
                            return;
                        }
                        state.sourceSequence = request.sourceSequence;
                        state.fingerprint = normalized.fingerprint;
                        state.revision = `${params.occurrenceId}:${++revisionOrdinal}`;
                        resolveResult({
                            status: 'applied',
                            revision: state.revision,
                            sourceSequence: request.sourceSequence,
                        });
                    }).catch(() => {
                        resolveResult({
                            status: 'unavailable',
                            diagnostic: diagnostic('agent_work_state_host_unavailable'),
                        });
                    });
                    return result;
                },
            });
            publishers.set(declaredSourceId, publisher);
            return publisher;
        },
    });
}

/** The current Session host owns one checklist publisher across its request-local MCP bridges. */
export function bindHappierSessionTasks(params: Pick<Parameters<typeof createNativeAgentSessionWorkStateService>[0],
    'session' | 'agentId' | 'occurrenceId' | 'isCurrent'>) {
    const source = createNativeAgentSessionWorkStateService({
        ...params,
        pluginId: 'happier',
        contributionId: 'session',
        declarations: [{ id: 'tasks', itemKinds: ['task'] }],
    }).publisher('tasks');
    return createSessionTaskSnapshotPublisher(source, { kind: 'task', origin: 'happier' });
}
