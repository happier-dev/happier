import { SessionWorkStateItemV1Schema, readSessionWorkStateV1FromMetadata, writeSessionWorkStateV1ToMetadata } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { buildDeterministicSessionWorkStateItemId } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateItemIds';
import type { SessionWorkStateItemKindV1, SessionWorkStateTruncationV1, SessionWorkStateV1 } from '@happier-dev/protocol';
import { createSessionTaskSnapshotPublisher } from '@happier-dev/plugin-sdk/sessions/work-state';
import type {
    WorkStatePublisher,
    WorkStateService,
    WorkStateItem,
    WorkStateTruncation,
} from '@happier-dev/plugin-sdk/sessions/work-state';

import { settleSessionGoalEditV1, type CommittedSessionGoalEditV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import type { NativeSessionGoalEdit, NativeSessionGoalOptions } from '@happier-dev/agent-session-host/nativeSessionOperationTypes';

import type { ApiSessionClient } from '@/api/session/sessionClient';
import { writeSessionOwnerRuntimeFacts, type PublishSessionOwnerRuntimeFacts } from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';
import type { HostRuntimeLimitMeasurementRecorder } from '@/agent/runtime/state/runtimeLimitMeasurement';
import { deterministicStringify } from '@/utils/deterministicJson';
import { logger } from '@/ui/logger';

import {
    mergeSessionWorkStateSourcePublication,
    readStepSeq,
    type SessionWorkStateSourcePublication,
} from './nativeAgentSessionWorkStateMerge';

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

    if (request.goalControl !== undefined && (!params.declaration.itemKinds.includes('goal')
        || (request.goalControl === 'set' && !items.some(item => item.kind === 'goal'))
        || (request.goalControl === 'clear' && items.some(item => item.kind === 'goal'))
        || (request.goalControl !== 'set' && request.goalControl !== 'clear'))) return null;
    const primaryLocalId = request.primaryLocalId?.trim() || null;
    if (primaryLocalId && !localIds.has(primaryLocalId)) return null;
    const truncation = normalizeTruncation(request.truncation);
    const normalizedForFingerprint = {
        sourceSequence: request.sourceSequence,
        observedAtMs: request.observedAtMs,
        ...(request.goalControl === undefined ? {} : { goalControl: request.goalControl }),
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

function unavailablePublisher(code: string): WorkStatePublisher {
    return Object.freeze({
        async publish() {
            return { status: 'unavailable' as const, diagnostic: diagnostic(code) };
        },
    });
}

export function createNativeAgentSessionWorkStateService(params: Readonly<{
    session: Pick<ApiSessionClient, 'sessionId' | 'updateMetadata'>
        & Partial<Pick<ApiSessionClient, 'getLastObservedMessageSeq' | 'canWriteOwnerMetadata' | 'hasOwnerMetadataAuthority'>>;
    /**
     * A protected runner's route to its daemon, which writes the owner work state. Read at each
     * publication: a host can bind its checklist before the Session's runtime exists.
     */
    readOwnerRuntimeFactsPublisher?: () => PublishSessionOwnerRuntimeFacts | undefined;
    pluginId: string;
    contributionId: string;
    agentId: string;
    occurrenceId: string;
    /** Optional retained-Run scope; keeps source truncation/replacement isolated across Runs. */
    executionRunId?: string;
    declarations: readonly WorkStateSourceDeclaration[];
    nativeGoalSourceId?: string;
    isCurrent: () => boolean;
    recordRuntimeLimitMeasurement?: HostRuntimeLimitMeasurementRecorder;
}>): WorkStateService & Readonly<{
    goalTurnAuthority: Readonly<{
        readSetter: () => string | undefined;
        hasDifferentGoal: (goal: NonNullable<NativeSessionGoalOptions['keepsFinishedGoal']>) => boolean;
        beginWrite: (setter?: NativeSessionGoalOptions['setter']) => () => void;
        beginEdit: (goalEdit: NativeSessionGoalEdit) => () => void;
        beginFinishedClear: () => () => void;
    }>;
}> {
    const declarations = new Map(params.declarations.map((declaration) => [declaration.id, declaration]));
    const publishers = new Map<string, WorkStatePublisher>();
    let revisionOrdinal = 0;
    let nativeGoal: SessionWorkStateV1['items'][number] | null = null;
    let goalSetter: string | undefined;
    let pendingGoalEdit: NativeSessionGoalEdit | undefined;
    let clearsFinishedGoal = false;

    return Object.freeze({
        goalTurnAuthority: {
            beginEdit(goalEdit: NativeSessionGoalEdit) {
                pendingGoalEdit = goalEdit;
                return () => { if (pendingGoalEdit === goalEdit) pendingGoalEdit = undefined; };
            },
            beginFinishedClear() {
                clearsFinishedGoal = true;
                return () => { clearsFinishedGoal = false; };
            },
            readSetter: () => nativeGoal?.status === 'active' && params.isCurrent() ? goalSetter : undefined,
            hasDifferentGoal: (goal: NonNullable<NativeSessionGoalOptions['keepsFinishedGoal']>) => nativeGoal !== null && (
                nativeGoal.id !== goal.id || nativeGoal.title !== goal.title
                || nativeGoal.createdAt !== goal.createdAt || nativeGoal.vendorRef !== goal.vendorRef
            ),
            beginWrite(setter?: NativeSessionGoalOptions['setter']) {
                // A missing actor or an attempted replacement immediately withdraws the old proof.
                const objective = setter?.objective
                    ?? (setter?.accountId === goalSetter ? nativeGoal?.title : undefined);
                goalSetter = undefined;
                return () => {
                    if (setter && objective !== undefined && nativeGoal?.title === objective) {
                        goalSetter = setter.accountId;
                    }
                };
            },
        },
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
                    const goalEdit = declaredSourceId === params.nativeGoalSourceId && request.goalControl === 'set'
                        ? pendingGoalEdit : undefined;
                    // The Agent let go of a Goal a person had finished: the finished Goal stays as saved.
                    const keepsFinishedGoal = declaredSourceId === params.nativeGoalSourceId
                        && request.goalControl === 'clear' && clearsFinishedGoal;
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

                        if (declaredSourceId === params.nativeGoalSourceId) {
                            const goal = normalized.items.find(item => item.kind === 'goal'
                                && item.id === normalized.primaryItemId);
                            if (goal?.title !== nativeGoal?.title) goalSetter = undefined;
                            nativeGoal = goal ?? null;
                        }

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
                        let committedGoalEdit: CommittedSessionGoalEditV1 | undefined;
                        try {
                            const publication: SessionWorkStateSourcePublication = {
                                sourceKey,
                                sourceFamily,
                                itemKinds: [...declaration.itemKinds],
                                agentId: params.agentId,
                                observedAtMs: request.observedAtMs,
                                ...(request.goalControl === undefined ? {} : { goalControl: request.goalControl }),
                                items: normalized.items,
                                primaryItemId: normalized.primaryItemId,
                                ...(normalized.truncation ? { truncation: normalized.truncation } : {}),
                                ...(transcriptSeq === undefined ? {} : { transcriptSeq }),
                            };
                            // A protected runner holds only the Session key; its daemon merges the same publication.
                            if (!keepsFinishedGoal) await writeSessionOwnerRuntimeFacts({
                                session: { canWriteOwnerMetadata: () => params.session.canWriteOwnerMetadata?.() ?? true,
                                    hasOwnerMetadataAuthority: () => params.session.hasOwnerMetadataAuthority?.() ?? true },
                                facts: { workState: publication },
                                publishToDaemon: params.readOwnerRuntimeFactsPublisher?.(),
                                writeLocally: () => params.session.updateMetadata((metadata) => {
                                    if (!params.isCurrent()) {
                                        retiredDuringMerge = true;
                                        return metadata;
                                    }
                                    let merged: SessionWorkStateV1 | null;
                                    let nextMetadata: typeof metadata;
                                    if (goalEdit) {
                                        const settled = settleSessionGoalEditV1(metadata, goalEdit.edit,
                                            (current, accepted) => mergeSessionWorkStateSourcePublication(current, publication, accepted));
                                        committedGoalEdit = settled.result;
                                        nextMetadata = settled.metadata;
                                        merged = readSessionWorkStateV1FromMetadata(nextMetadata);
                                    } else {
                                        merged = mergeSessionWorkStateSourcePublication(readSessionWorkStateV1FromMetadata(metadata), publication);
                                        nextMetadata = writeSessionWorkStateV1ToMetadata(metadata, merged);
                                    }
                                    params.recordRuntimeLimitMeasurement?.({
                                        family: 'native-work-state-aggregate',
                                        decodedBytes: Buffer.byteLength(
                                            JSON.stringify(merged),
                                            'utf8',
                                        ),
                                        itemCount: merged?.items.length ?? 0,
                                    });
                                    return nextMetadata;
                                }),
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
                        if (goalEdit && committedGoalEdit) goalEdit.onCommitted(committedGoalEdit);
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
    'session' | 'agentId' | 'occurrenceId' | 'isCurrent' | 'readOwnerRuntimeFactsPublisher'>) {
    const source = createNativeAgentSessionWorkStateService({
        ...params,
        pluginId: 'happier',
        contributionId: 'session',
        declarations: [{ id: 'tasks', itemKinds: ['task'] }],
    }).publisher('tasks');
    return createSessionTaskSnapshotPublisher(source, { kind: 'task', origin: 'happier' });
}
