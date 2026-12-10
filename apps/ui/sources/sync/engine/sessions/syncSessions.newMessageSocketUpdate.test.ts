import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { buildTurnChangeSetDiffInput } from '../../../../../cli/src/agent/tools/diff/buildTurnChangeSetDiffInput';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { socketApplyFrame } from '@/sync/engine/sessions/socketApplyFrame';
import { buildSessionMessageObservationFactsV1 } from '@happier-dev/protocol/sessions';
import type { DecryptedMessage, Session } from '@/sync/domains/state/storageTypes';
import { handleNewMessageSocketUpdate } from './sessionSocketUpdate';
import { sessionRuntimeObservations } from '@/sync/domains/session/sessionRuntimeObservation';
import { createRawMessageNormalizationSequenceState, type NormalizedMessage } from "@happier-dev/session-core/raw";
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { createSessionMessageApplyCoalescer } from './sessionMessageApplyCoalescer';
import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';
import { flushRealtimeFanoutTelemetry, resetRealtimeFanoutTelemetry } from '@/sync/runtime/performance/realtimeFanoutTelemetry';

type TestAttentionImpact = {
    affectsUnread: boolean;
    affectsMeaningfulActivity: boolean;
};

const userAttentionImpact = {
    affectsUnread: true,
    affectsMeaningfulActivity: true,
} satisfies TestAttentionImpact;

function buildUpdate(params: {
    sid?: string;
    messageId: string;
    messageSeq: number;
    content?: { t: 'encrypted'; c: string } | { t: 'plain'; v: unknown };
    attentionImpact?: TestAttentionImpact;
    sourceCreatedAt?: number;
    sourceUpdatedAt?: number;
    transcriptObservationProvenance?: {
        kind: 'non_dependent';
        source: 'background' | 'external' | 'sidechain' | 'history';
    };
}): {
    id: string;
    seq: number;
    createdAt: number;
    body: {
        t: 'new-message';
        delivery: 'full';
        sid?: string;
            message: {
                id: string;
                seq: number;
                content: { t: 'encrypted'; c: string } | { t: 'plain'; v: unknown };
                attentionImpact?: TestAttentionImpact;
                sourceCreatedAt?: number;
                sourceUpdatedAt?: number;
                transcriptObservationProvenance?: NonNullable<Parameters<typeof buildUpdate>[0]['transcriptObservationProvenance']>;
            localId: null;
            createdAt: number;
            updatedAt: number;
        };
    };
} {
    return {
        id: 'u1',
        seq: 100,
        createdAt: 1_000,
        body: {
            t: 'new-message',
            delivery: 'full',
            sid: params.sid ?? 's1',
            message: {
                id: params.messageId,
                seq: params.messageSeq,
                content: params.content ?? { t: 'encrypted', c: 'x' },
                ...(params.attentionImpact ? { attentionImpact: params.attentionImpact } : {}),
                ...(params.sourceCreatedAt !== undefined ? { sourceCreatedAt: params.sourceCreatedAt } : {}),
                ...(params.sourceUpdatedAt !== undefined ? { sourceUpdatedAt: params.sourceUpdatedAt } : {}),
                ...(params.transcriptObservationProvenance !== undefined
                    ? { transcriptObservationProvenance: params.transcriptObservationProvenance }
                    : {}),
                localId: null,
                createdAt: 1_000,
                updatedAt: 1_000,
            },
        },
    };
}

function buildSession(sessionId: string, seq = 1): Session {
    return {
        id: sessionId,
        seq,
        createdAt: 1,
        updatedAt: 1,
        active: true,
        activeAt: 1,
        metadata: null,
        metadataVersion: 0,
        agentState: null,
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
    };
}

function createEmptyCanonicalTurnDiffInput() {
    return buildTurnChangeSetDiffInput({
        source: { protocol: 'native', agent: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex },
        rawToolName: 'RepositoryCheckpointDiff',
        turnChangeSet: {
            sessionId: 's1', turnId: 'turn-1', provider: 'codex', files: [],
            status: 'completed', derivedAt: 3,
            seqRange: { startSeqInclusive: 2, endSeqInclusive: 3 },
        },
    });
}

function buildHarness(overrides: Partial<Parameters<typeof handleNewMessageSocketUpdate>[0]> = {}): {
    params: Parameters<typeof handleNewMessageSocketUpdate>[0];
    applyMessages: ReturnType<typeof vi.fn>;
    applySessions: ReturnType<typeof vi.fn>;
    fetchSessions: ReturnType<typeof vi.fn>;
    onMessageGapDetected: ReturnType<typeof vi.fn>;
    markSessionMaterializedMaxSeq: ReturnType<typeof vi.fn>;
} {
    const applyMessages = vi.fn();
    const applySessions = vi.fn();
    const fetchSessions = vi.fn();
    const onMessageGapDetected = vi.fn();
    const markSessionMaterializedMaxSeq = vi.fn();
    const params: Parameters<typeof handleNewMessageSocketUpdate>[0] = {
        updateData: buildUpdate({ sid: 's1', messageId: 'm2', messageSeq: 2 }),
        getSessionEncryption: () => ({
            decryptMessage: async () => ({
                id: 'm2',
                localId: null,
                createdAt: 1_000,
                content: { role: 'user', content: { type: 'text', text: 'hi' } },
            }),
        }),
        getSession: () => buildSession('s1'),
        applySessions,
        fetchSessions,
        applyMessages,
        isMutableToolCall: () => false,
        invalidateScmStatus: () => {},
        isSessionMessagesLoaded: () => true,
        isSessionFullContentConsumerActive: () => true,
        getSessionMaterializedMaxSeq: () => 1,
        markSessionMaterializedMaxSeq,
        onMessageGapDetected,
        ...overrides,
    };
    return { params, applyMessages, applySessions, fetchSessions, onMessageGapDetected, markSessionMaterializedMaxSeq };
}

describe('handleNewMessageSocketUpdate', () => {
    it('keeps a neutral hint from advancing meaningful activity', async () => {
        const update = buildUpdate({ messageId: 'm2', messageSeq: 2,
            attentionImpact: { affectsUnread: false, affectsMeaningfulActivity: false } });
        const facts = buildSessionMessageObservationFactsV1(update.body.message);
        const harness = buildHarness({
            updateData: { ...update, body: { ...update.body, delivery: 'hint', message: facts } },
            isSessionFullContentConsumerActive: () => false,
            getSession: () => ({ ...buildSession('s1'), meaningfulActivityAt: 10 }),
        });
        await handleNewMessageSocketUpdate(harness.params);
        expect(harness.applySessions.mock.calls[0]?.[0]?.[0]).toMatchObject({
            seq: 2, meaningfulActivityAt: 10,
        });
    });
    it('records a late bodyless hint for a current consumer without decrypting or materializing it', async () => {
        const update = buildUpdate({ messageId: 'm2', messageSeq: 2, attentionImpact: userAttentionImpact });
        const facts = buildSessionMessageObservationFactsV1(update.body.message);
        const markSessionKnownRemoteSeq = vi.fn();
        const markSessionTranscriptDeferred = vi.fn();
        const getSessionEncryption = vi.fn(() => null);
        const harness = buildHarness({
            updateData: { ...update, body: { ...update.body, delivery: 'hint', message: facts } },
            isSessionActivelyViewed: () => true,
            isSessionFullContentConsumerActive: () => true,
            getSessionEncryption,
            markSessionKnownRemoteSeq,
            markSessionTranscriptDeferred,
        });
        await handleNewMessageSocketUpdate(harness.params);
        expect(getSessionEncryption).not.toHaveBeenCalled();
        expect(harness.applyMessages).not.toHaveBeenCalled();
        expect(harness.markSessionMaterializedMaxSeq).not.toHaveBeenCalled();
        expect(markSessionKnownRemoteSeq).toHaveBeenCalledWith('s1', 2);
        expect(markSessionTranscriptDeferred).toHaveBeenCalledWith('s1', {
            updateType: 'new-message', seq: 2, messageId: 'm2',
        });
        expect(harness.onMessageGapDetected).toHaveBeenCalledWith('s1', {
            prevMaterializedMaxSeq: 1, messageSeq: 2,
        });
    });
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        socketApplyFrame.flushNow();
        sessionRuntimeObservations.clear();
        vi.useRealTimers();
        resetRealtimeFanoutTelemetry();
        syncPerformanceTelemetry.configure({ enabled: false });
        syncPerformanceTelemetry.reset();
    });

    it.each([false, true])('keeps committed Run input in its sidechain (sequence normalization: %s)', async (sequenceNormalization) => {
        const sidechainId = 'subagent_run_dbbb89d2-redacted';
        const update = buildUpdate({ messageId: 'cmvmloos400c9mc4s7gpiqeqi', messageSeq: 3,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'x'.repeat(111_733) } } } });
        const harness = buildHarness({
            updateData: { ...update, body: { ...update.body, message: { ...update.body.message, sidechainId } } },
            getSession: () => ({ ...buildSession('s1'), encryptionMode: 'plain' }),
            ...(sequenceNormalization ? { rawMessageNormalizationState: createRawMessageNormalizationSequenceState() } : {}),
        });
        await handleNewMessageSocketUpdate(harness.params);
        const normalized: NormalizedMessage | undefined = harness.applyMessages.mock.calls[0]?.[1]?.[0];
        expect(normalized).toMatchObject({ role: 'user', sidechainId, isSidechain: true });
        if (!normalized) throw new Error('Run input was not materialized');
        const state = createReducer();
        expect(reducer(state, [normalized]).messages).toEqual([]);
        expect(state.sidechains.get(sidechainId)).toMatchObject([{ realID: update.body.message.id, role: 'user' }]);
        expect(reducer(state, [normalized]).messages).toEqual([]);
        expect(state.sidechains.get(sidechainId)).toHaveLength(1);
    });

    it('preserves update message seq on normalized messages', async () => {
        const { params, applyMessages } = buildHarness({
            updateData: buildUpdate({ sid: 's1', messageId: 'm2', messageSeq: 2 }),
            isSessionActivelyViewed: () => false,
            isSessionMessagesLoaded: () => true,
        });

        await handleNewMessageSocketUpdate(params);

        const normalized = applyMessages.mock.calls?.[0]?.[1]?.[0] as NormalizedMessage | undefined;
        expect(normalized?.seq).toBe(2);
    });

    it('preserves authenticated transcript-observation metadata on normalized socket messages', async () => {
        const { params, applyMessages } = buildHarness({
            updateData: buildUpdate({
                sid: 's1', messageId: 'm2', messageSeq: 2,
                sourceCreatedAt: 100,
                sourceUpdatedAt: 200,
                transcriptObservationProvenance: { kind: 'non_dependent', source: 'history' },
            }),
        });

        await handleNewMessageSocketUpdate(params);

        expect(applyMessages.mock.calls[0]?.[1]?.[0]).toMatchObject({
            id: 'm2', seq: 2, sourceCreatedAt: 100, sourceUpdatedAt: 200,
            transcriptObservationProvenance: { kind: 'non_dependent', source: 'history' },
        });
    });

    it('materializes recovered lifecycle history without reopening the live turn or activity projection', async () => {
        const onTaskLifecycleEvent = vi.fn();
        const { params, applySessions } = buildHarness({
            updateData: buildUpdate({
                sid: 's1', messageId: 'history-task-started', messageSeq: 2,
                attentionImpact: userAttentionImpact,
                sourceCreatedAt: 100,
                sourceUpdatedAt: 200,
                transcriptObservationProvenance: { kind: 'non_dependent', source: 'history' },
            }),
            getSession: () => ({
                ...buildSession('s1'),
                updatedAt: 500,
                meaningfulActivityAt: 500,
                latestTurnStatus: 'completed',
            }),
            getSessionEncryption: () => ({
                decryptMessage: async () => ({
                    id: 'history-task-started', localId: null, createdAt: 1_000,
                    content: {
                        role: 'agent',
                        content: {
                            type: 'acp', agentId: 'codex',
                            data: { type: 'task_started', id: 'old-task' },
                        },
                    },
                }),
            }),
            onTaskLifecycleEvent,
        });

        await handleNewMessageSocketUpdate(params);

        expect(onTaskLifecycleEvent).not.toHaveBeenCalled();
        expect(applySessions).toHaveBeenCalledWith([
            expect.objectContaining({
                seq: 2,
                updatedAt: 500,
                meaningfulActivityAt: 500,
                thinking: false,
                latestTurnStatus: 'completed',
            }),
        ]);
    });

    it('does not trigger catch-up when message seq is contiguous', async () => {
        const { params, fetchSessions, applyMessages, onMessageGapDetected, markSessionMaterializedMaxSeq } = buildHarness({
            updateData: buildUpdate({ sid: 's1', messageId: 'm2', messageSeq: 2 }),
            getSessionMaterializedMaxSeq: () => 1,
            isSessionMessagesLoaded: () => true,
        });

        await handleNewMessageSocketUpdate(params);

        expect(fetchSessions).not.toHaveBeenCalled();
        expect(applyMessages).toHaveBeenCalledTimes(1);
        expect(markSessionMaterializedMaxSeq).toHaveBeenCalledWith('s1', 2);
        expect(onMessageGapDetected).not.toHaveBeenCalled();
    });

    it('does not materialize empty canonical turn diff call/result pairs from live socket updates', async () => {
        const normalizationState = createRawMessageNormalizationSequenceState();
        const decryptMessage = vi.fn(async (message: { id?: unknown }) => {
            if (message.id === 'turn-diff-call') {
                return {
                    id: 'turn-diff-call',
                    localId: null,
                    createdAt: 1_000,
                    content: {
                        role: 'agent',
                        content: {
                            type: 'codex',
                            provider: 'codex',
                            data: {
                                type: 'tool-call',
                                callId: 'empty-diff-call',
                                id: 'empty-diff-call-row',
                                name: 'Diff',
                                input: createEmptyCanonicalTurnDiffInput(),
                            },
                        },
                    },
                };
            }
            return {
                id: 'turn-diff-result',
                localId: null,
                createdAt: 1_001,
                content: {
                    role: 'agent',
                    content: {
                        type: 'codex',
                        provider: 'codex',
                        data: {
                            type: 'tool-call-result',
                            callId: 'empty-diff-call',
                            id: 'empty-diff-result-row',
                            output: { status: 'completed', files: [] },
                        },
                    },
                },
            };
        });
        const { params, applyMessages } = buildHarness({
            getSessionEncryption: () => ({ decryptMessage }),
            rawMessageNormalizationState: normalizationState,
        } as Partial<Parameters<typeof handleNewMessageSocketUpdate>[0]>);

        await handleNewMessageSocketUpdate({
            ...params,
            updateData: buildUpdate({ sid: 's1', messageId: 'turn-diff-call', messageSeq: 2 }),
        });
        await handleNewMessageSocketUpdate({
            ...params,
            updateData: buildUpdate({ sid: 's1', messageId: 'turn-diff-result', messageSeq: 3 }),
        });

        expect(applyMessages).not.toHaveBeenCalled();
    });

    it('drops replayed new-message updates that are already materialized before decrypting', async () => {
        const decryptMessage = vi.fn(async () => ({
            id: 'm2',
            localId: null,
            createdAt: 1_000,
            content: { role: 'user', content: { type: 'text', text: 'hi' } },
        }));
        const { params, fetchSessions, applyMessages, applySessions, onMessageGapDetected, markSessionMaterializedMaxSeq } = buildHarness({
            updateData: buildUpdate({ sid: 's1', messageId: 'm2', messageSeq: 2 }),
            getSessionEncryption: () => ({ decryptMessage }),
            getSessionMaterializedMaxSeq: () => 2,
            isSessionMessagesLoaded: () => true,
        });

        await handleNewMessageSocketUpdate(params);

        expect(decryptMessage).not.toHaveBeenCalled();
        expect(fetchSessions).not.toHaveBeenCalled();
        expect(applySessions).not.toHaveBeenCalled();
        expect(applyMessages).not.toHaveBeenCalled();
        expect(markSessionMaterializedMaxSeq).not.toHaveBeenCalled();
        expect(onMessageGapDetected).not.toHaveBeenCalled();
    });

    it('applies only an advancing projection for replayed hidden new-message updates', async () => {
        const decryptMessage = vi.fn(async () => ({
            id: 'm2',
            localId: null,
            createdAt: 1_000,
            content: { role: 'user', content: { type: 'text', text: 'hidden' } },
        }));
        const markSessionKnownRemoteSeq = vi.fn();
        const markSessionTranscriptDeferred = vi.fn();
        const { params, applyMessages, applySessions, markSessionMaterializedMaxSeq } = buildHarness({
            updateData: buildUpdate({ sid: 's1', messageId: 'm2', messageSeq: 2 }),
            getSession: () => ({
                ...buildSession('s1'),
                latestTurnStatus: 'in_progress',
                latestTurnStatusObservedAt: 900,
            } as Session),
            getSessionEncryption: () => ({ decryptMessage }),
            getSessionMaterializedMaxSeq: () => 2,
            isSessionActivelyViewed: () => false,
            isSessionFullContentConsumerActive: () => false,
            markSessionKnownRemoteSeq,
            markSessionTranscriptDeferred,
        } as Partial<Parameters<typeof handleNewMessageSocketUpdate>[0]>);

        await handleNewMessageSocketUpdate(params);

        expect(decryptMessage).not.toHaveBeenCalled();
        expect(applyMessages).not.toHaveBeenCalled();
        expect(markSessionMaterializedMaxSeq).not.toHaveBeenCalled();
        expect(markSessionKnownRemoteSeq).not.toHaveBeenCalled();
        expect(markSessionTranscriptDeferred).not.toHaveBeenCalled();
        expect(applySessions).toHaveBeenCalledWith([
            expect.objectContaining({
                id: 's1',
                seq: 2,
                updatedAt: 1_000,
                meaningfulActivityAt: 1_000,
            }),
        ]);
    });

    it('routes hidden complete-projection new-message updates without decrypting transcript content', async () => {
        const decryptMessage = vi.fn(async () => ({
            id: 'm2',
            localId: null,
            createdAt: 1_000,
            content: { role: 'user', content: { type: 'text', text: 'hi' } },
        }));
        const markSessionKnownRemoteSeq = vi.fn();
        const markSessionTranscriptDeferred = vi.fn();
        const { params, applySessions, applyMessages, markSessionMaterializedMaxSeq } = buildHarness({
            updateData: buildUpdate({
                sid: 's1',
                messageId: 'm2',
                messageSeq: 2,
                attentionImpact: userAttentionImpact,
            }),
            getSessionEncryption: () => ({ decryptMessage }),
            getSession: () => ({
                ...buildSession('s1'),
                latestTurnStatus: 'in_progress',
                latestTurnStatusObservedAt: 900,
            } as Session),
            isSessionActivelyViewed: () => false,
            isSessionFullContentConsumerActive: () => false,
            markSessionKnownRemoteSeq,
            markSessionTranscriptDeferred,
        } as Partial<Parameters<typeof handleNewMessageSocketUpdate>[0]>);

        await handleNewMessageSocketUpdate(params);

        expect(decryptMessage).not.toHaveBeenCalled();
        expect(applyMessages).not.toHaveBeenCalled();
        expect(markSessionMaterializedMaxSeq).not.toHaveBeenCalled();
        expect(applySessions).toHaveBeenCalledWith([
            expect.objectContaining({
                id: 's1',
                seq: 2,
                updatedAt: 1_000,
                meaningfulActivityAt: 1_000,
            }),
        ]);
        expect(markSessionKnownRemoteSeq).toHaveBeenCalledWith('s1', 2);
        expect(markSessionTranscriptDeferred).toHaveBeenCalledWith('s1', {
            updateType: 'new-message',
            seq: 2,
            messageId: 'm2',
        });
    });

    it('routes hidden partial-projection sessions without decrypting or materializing transcript content', async () => {
        const decryptMessage = vi.fn(async () => ({
            id: 'm2',
            localId: null,
            createdAt: 1_000,
            content: { role: 'user', content: { type: 'text', text: 'legacy' } },
        }));
        const markSessionKnownRemoteSeq = vi.fn();
        const markSessionTranscriptDeferred = vi.fn();
        const { params, applyMessages, applySessions, markSessionMaterializedMaxSeq } = buildHarness({
            updateData: buildUpdate({
                sid: 's1',
                messageId: 'm2',
                messageSeq: 2,
                attentionImpact: userAttentionImpact,
            }),
            getSession: () => buildSession('s1'),
            getSessionEncryption: () => ({ decryptMessage }),
            isSessionActivelyViewed: () => false,
            isSessionFullContentConsumerActive: () => false,
            markSessionKnownRemoteSeq,
            markSessionTranscriptDeferred,
        });

        await handleNewMessageSocketUpdate(params);

        expect(decryptMessage).not.toHaveBeenCalled();
        expect(applyMessages).not.toHaveBeenCalled();
        expect(markSessionMaterializedMaxSeq).not.toHaveBeenCalled();
        expect(applySessions.mock.calls[0]?.[0]?.[0]).toEqual(expect.objectContaining({
            id: 's1',
            seq: 2,
            updatedAt: 1_000,
            meaningfulActivityAt: 1_000,
        }));
        expect(markSessionKnownRemoteSeq).toHaveBeenCalledWith('s1', 2);
        expect(markSessionTranscriptDeferred).toHaveBeenCalledWith('s1', expect.objectContaining({
            updateType: 'new-message',
            seq: 2,
        }));
    });

    it('routes hidden cache-only complete-projection new messages without forcing a sessions refresh', async () => {
        const decryptMessage = vi.fn(async () => ({
            id: 'm2',
            localId: null,
            createdAt: 1_000,
            content: { role: 'user', content: { type: 'text', text: 'hi' } },
        }));
        const applyCacheOnlySessionProjectionPatch = vi.fn(() => true);
        const markSessionKnownRemoteSeq = vi.fn();
        const markSessionTranscriptDeferred = vi.fn();
        const { params, applyMessages, fetchSessions, markSessionMaterializedMaxSeq } = buildHarness({
            updateData: buildUpdate({
                sid: 's1',
                messageId: 'm2',
                messageSeq: 2,
                attentionImpact: userAttentionImpact,
            }),
            getSessionEncryption: () => ({ decryptMessage }),
            getSession: () => undefined,
            getSessionProjection: () => ({
                latestTurnStatus: 'in_progress',
                latestTurnStatusObservedAt: 900,
            }),
            isSessionActivelyViewed: () => false,
            isSessionFullContentConsumerActive: () => false,
            applyCacheOnlySessionProjectionPatch,
            markSessionKnownRemoteSeq,
            markSessionTranscriptDeferred,
        } as unknown as Partial<Parameters<typeof handleNewMessageSocketUpdate>[0]>);

        await handleNewMessageSocketUpdate(params);

        expect(decryptMessage).not.toHaveBeenCalled();
        expect(applyMessages).not.toHaveBeenCalled();
        expect(markSessionMaterializedMaxSeq).not.toHaveBeenCalled();
        expect(fetchSessions).not.toHaveBeenCalled();
        expect(applyCacheOnlySessionProjectionPatch).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 's1',
            messageSeq: 2,
            updateType: 'new-message',
        }));
        expect(markSessionKnownRemoteSeq).toHaveBeenCalledWith('s1', 2);
        expect(markSessionTranscriptDeferred).toHaveBeenCalledWith('s1', {
            updateType: 'new-message',
            seq: 2,
            messageId: 'm2',
        });
    });

    it('records projection routing and preserves hidden durable-only side channels', async () => {
        syncPerformanceTelemetry.configure({
            enabled: true,
            slowThresholdMs: 1_000_000,
            flushIntervalMs: 60_000,
        });
        syncPerformanceTelemetry.reset();
        const decryptMessage = vi.fn(async () => ({
            id: 'm2',
            localId: null,
            createdAt: 1_000,
            content: { role: 'user', content: { type: 'text', text: 'hi' } },
        }));
        const { params, applyMessages } = buildHarness({
            getSessionEncryption: () => ({ decryptMessage }),
            getSession: () => ({
                ...buildSession('s1'),
                latestTurnStatus: 'in_progress',
                latestTurnStatusObservedAt: 900,
            } as Session),
            isSessionActivelyViewed: () => false,
            isSessionFullContentConsumerActive: () => false,
            onTranscriptSkippedDurableMessage: ({ rawMessage }) => {
                expect(rawMessage).toHaveProperty('content');
            },
        } as Partial<Parameters<typeof handleNewMessageSocketUpdate>[0]>);

        await handleNewMessageSocketUpdate(params);

        expect(decryptMessage).not.toHaveBeenCalled();
        expect(applyMessages).not.toHaveBeenCalled();
        const routeEvent = syncPerformanceTelemetry.snapshot().events.find((event) =>
            event.name === 'sync.sessions.socket.message.routeDecision',
        );
        expect(routeEvent?.fields.projectionOnly).toBe(1);
    });

    it('applies plaintext realtime messages when the session is plain and session encryption is unavailable', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const getSessionEncryption = vi.fn(() => null);
            const { params, fetchSessions, applyMessages, applySessions, markSessionMaterializedMaxSeq } = buildHarness({
                updateData: buildUpdate({
                    sid: 's1',
                    messageId: 'm2',
                    messageSeq: 2,
                    content: {
                        t: 'plain',
                        v: { role: 'user', content: { type: 'text', text: 'hello from plain realtime' } },
                    },
                }),
                getSessionEncryption,
                getSession: () => ({ ...buildSession('s1'), encryptionMode: 'plain' } as Session),
            });

            await handleNewMessageSocketUpdate(params);

            expect(fetchSessions).not.toHaveBeenCalled();
            expect(consoleError).not.toHaveBeenCalled();
            expect(applyMessages).toHaveBeenCalledTimes(1);
            expect(markSessionMaterializedMaxSeq).toHaveBeenCalledWith('s1', 2);
            expect(applyMessages.mock.calls[0]?.[1]?.[0]).toMatchObject({
                id: 'm2',
                seq: 2,
                role: 'user',
            });
            expect(applySessions).toHaveBeenCalledTimes(1);
            expect(getSessionEncryption).not.toHaveBeenCalled();
        } finally {
            consoleError.mockRestore();
        }
    });

    it('projects task_started lifecycle messages as an in-progress primary turn', async () => {
        const { params, applySessions } = buildHarness({
            updateData: buildUpdate({
                sid: 's1',
                messageId: 'm2',
                messageSeq: 2,
                content: {
                    t: 'plain',
                    v: {
                        role: 'agent',
                        content: {
                            type: 'acp',
                            agentId: 'test-provider',
                            data: { type: 'task_started', id: 'turn-1' },
                        },
                    },
                },
            }),
            getSession: () => ({
                ...buildSession('s1'),
                encryptionMode: 'plain',
                latestTurnStatus: 'failed',
                lastRuntimeIssue: {
                    v: 1,
                    scope: 'primary_session',
                    status: 'failed',
                    code: 'agent_status_error',
                    source: 'agent_status_error',
                    occurredAt: 100,
                    sanitizedPreview: 'Provider reported an error',
                },
            } as Session),
        });

        await handleNewMessageSocketUpdate(params);

        expect(applySessions.mock.calls[0]?.[0]?.[0]).toMatchObject({
            id: 's1',
            latestTurnStatus: 'in_progress',
            lastRuntimeIssue: expect.objectContaining({ source: 'agent_status_error' }),
            thinking: true,
        });
    });

    it.each([1_000, 3_000])('orders lifecycle replay against the full-publication witness (%s)', async createdAt => {
        const session = { ...buildSession('s1'), serverId: 'lifecycle-witness-home', encryptionMode: 'plain' as const,
            updatedAt: 100, latestTurnStatus: 'completed' as const };
        const address = { serverId: session.serverId, sessionId: session.id };
        sessionRuntimeObservations.observe(address, { active: true, activeAt: 100 });
        sessionRuntimeObservations.recordFullPublication(address, 2_000);
        const update = buildUpdate({ sid: session.id, messageId: 'witness-lifecycle', messageSeq: 2,
            content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'test-provider',
                data: { type: 'task_started', id: 'turn-1' } } } } });
        update.body.message.createdAt = createdAt;
        const { params, applySessions } = buildHarness({ updateData: update, getSession: () => session });

        await handleNewMessageSocketUpdate(params);

        expect(applySessions.mock.calls[0]?.[0]?.[0]).toMatchObject({
            latestTurnStatus: createdAt > 2_000 ? 'in_progress' : 'completed',
            thinking: createdAt > 2_000,
        });
    });

    it.each(['completed', 'waiting'] as const)('keeps an ended %s turn projection when a stale task_started message replays', async status => {
        const { params, applySessions } = buildHarness({
            updateData: buildUpdate({
                sid: 's1',
                messageId: 'm2',
                messageSeq: 2,
                content: {
                    t: 'plain',
                    v: {
                        role: 'agent',
                        content: {
                            type: 'acp',
                            agentId: 'test-provider',
                            data: { type: 'task_started', id: 'turn-1' },
                        },
                    },
                },
            }),
            getSession: () => ({
                ...buildSession('s1'),
                encryptionMode: 'plain',
                updatedAt: 2_000,
                thinking: false,
                latestTurnStatus: status,
            } as Session),
        });

        await handleNewMessageSocketUpdate(params);

        expect(applySessions.mock.calls[0]?.[0]?.[0]).toMatchObject({
            id: 's1',
            latestTurnStatus: status,
            thinking: false,
        });
    });

    it.each([
        ['turn_failed', 'failed'],
        ['turn_cancelled', 'cancelled'],
    ] as const)('projects %s lifecycle messages to latest turn status %s', async (type, latestTurnStatus) => {
        const { params, applySessions } = buildHarness({
            updateData: buildUpdate({
                sid: 's1',
                messageId: 'm2',
                messageSeq: 2,
                content: {
                    t: 'plain',
                    v: {
                        role: 'agent',
                        content: {
                            type: 'acp',
                            agentId: 'test-provider',
                            data: { type, id: 'turn-1' },
                        },
                    },
                },
            }),
            getSession: () => ({ ...buildSession('s1'), encryptionMode: 'plain', thinking: true } as Session),
        });

        await handleNewMessageSocketUpdate(params);

        expect(applySessions.mock.calls[0]?.[0]?.[0]).toMatchObject({
            id: 's1',
            latestTurnStatus,
            thinking: false,
        });
    });

    it.each([
        { marker: 'turn_cancelled', status: 'cancelled', thinking: false, markerTurnId: 'turn-1', turnId: 'turn-1' },
        { marker: 'turn_cancelled', status: 'in_progress', thinking: true, markerTurnId: 'old-turn', turnId: 'new-turn' },
        { marker: 'task_started', status: 'completed', thinking: false, markerTurnId: 'turn-1', turnId: 'turn-1' },
    ] as const)('keeps canonical $status Turn authority when transcript $marker arrives', async ({ marker, status, thinking, markerTurnId, turnId }) => {
        const onTaskLifecycleEvent = vi.fn();
        const { params, applySessions } = buildHarness({
            onTaskLifecycleEvent,
            updateData: buildUpdate({
                sid: 's1',
                messageId: 'late-lifecycle-marker',
                messageSeq: 2,
                sourceCreatedAt: 100,
                content: {
                    t: 'plain',
                    v: {
                        role: 'agent',
                        content: {
                            type: 'acp',
                            agentId: 'test-provider',
                            data: { type: marker, id: markerTurnId },
                        },
                    },
                },
            }),
            getSession: () => ({
                ...buildSession('s1'),
                encryptionMode: 'plain',
                latestTurnId: turnId,
                latestTurnStatus: status,
                latestTurnStatusObservedAt: 100,
                thinking,
            }),
        });

        await handleNewMessageSocketUpdate(params);

        expect(applySessions.mock.calls[0]?.[0]?.[0]).toMatchObject({
            latestTurnId: turnId,
            latestTurnStatus: status,
            latestTurnStatusObservedAt: 100,
            thinking,
        });
        // Lifecycle-only records are observed but intentionally normalize to no
        // transcript row. Preserve their callback without giving it Turn authority.
        expect(onTaskLifecycleEvent).toHaveBeenCalledWith('s1', {
            type: marker, id: markerTurnId, createdAt: 1000,
        });
    });

    it('triggers catch-up when a gap is detected for a loaded transcript', async () => {
        const { params, fetchSessions, applyMessages, onMessageGapDetected, markSessionMaterializedMaxSeq } = buildHarness({
            updateData: buildUpdate({ sid: 's1', messageId: 'm5', messageSeq: 5 }),
            getSessionMaterializedMaxSeq: () => 1,
            isSessionMessagesLoaded: () => true,
        });

        await handleNewMessageSocketUpdate(params);

        expect(fetchSessions).not.toHaveBeenCalled();
        expect(applyMessages).toHaveBeenCalledTimes(1);
        expect(markSessionMaterializedMaxSeq).toHaveBeenCalledWith('s1', 5);
        expect(onMessageGapDetected).toHaveBeenCalledWith('s1', { prevMaterializedMaxSeq: 1, messageSeq: 5 });
    });

    it('does not trigger catch-up when transcript is not loaded (even if a gap exists)', async () => {
        const { params, onMessageGapDetected } = buildHarness({
            updateData: buildUpdate({ sid: 's1', messageId: 'm5', messageSeq: 5 }),
            getSessionMaterializedMaxSeq: () => 1,
            isSessionMessagesLoaded: () => false,
        });

        await handleNewMessageSocketUpdate(params);

        expect(onMessageGapDetected).not.toHaveBeenCalled();
    });

    it('triggers catch-up from zero when an already-loaded empty transcript receives a later row', async () => {
        const { params, onMessageGapDetected } = buildHarness({
            updateData: buildUpdate({ sid: 's1', messageId: 'm5', messageSeq: 5 }),
            getSessionMaterializedMaxSeq: () => 0,
            isSessionMessagesLoaded: () => true,
        });

        await handleNewMessageSocketUpdate(params);

        expect(onMessageGapDetected).toHaveBeenCalledWith('s1', { prevMaterializedMaxSeq: 0, messageSeq: 5 });
    });

    it('falls back to invalidate messages when decryption fails for a loaded transcript', async () => {
        const { params, fetchSessions, onMessageGapDetected } = buildHarness({
            getSessionEncryption: () => ({
                decryptMessage: async () => null,
            }),
            isSessionMessagesLoaded: () => true,
        });

        await handleNewMessageSocketUpdate(params);

        expect(onMessageGapDetected).toHaveBeenCalledWith('s1', { prevMaterializedMaxSeq: 1, messageSeq: 2 });
        expect(fetchSessions).not.toHaveBeenCalled();
    });

    it.each([true, false])('recovers decryption failure for an unloaded transcript (exact shell available: %s)', async (exact) => {
        const requestSessionShellRefresh = vi.fn();
        const { params, fetchSessions, onMessageGapDetected } = buildHarness({
            getSessionEncryption: () => ({
                decryptMessage: async () => null,
            }),
            isSessionMessagesLoaded: () => false,
            ...(exact ? { requestSessionShellRefresh } : {}),
        });

        await handleNewMessageSocketUpdate(params);

        expect(fetchSessions).toHaveBeenCalledTimes(exact ? 0 : 1);
        expect(requestSessionShellRefresh.mock.calls).toEqual(exact ? [['s1']] : []);
        expect(onMessageGapDetected).not.toHaveBeenCalled();
    });

    it('does not materialize a new-message without a shell when a realtime transcript consumer remains mounted', async () => {
        const requestSessionShellRefresh = vi.fn();
        const { params, applyMessages, fetchSessions, markSessionMaterializedMaxSeq, applySessions } = buildHarness({
            getSession: () => undefined,
            isSessionFullContentConsumerActive: () => true,
            requestSessionShellRefresh,
        });

        await handleNewMessageSocketUpdate(params);

        expect(requestSessionShellRefresh).toHaveBeenCalledWith('s1');
        expect(fetchSessions).not.toHaveBeenCalled();
        expect(applyMessages).not.toHaveBeenCalled();
        expect(markSessionMaterializedMaxSeq).not.toHaveBeenCalled();
        expect(applySessions).not.toHaveBeenCalled();
    });

    it('routes hidden unhydrated sessions without decrypting when projection routing is enabled', async () => {
        const decryptMessage = vi.fn(async () => ({
            id: 'm2',
            localId: null,
            createdAt: 1_000,
            content: { role: 'user', content: { type: 'text', text: 'hidden unknown' } },
        }));
        const markSessionKnownRemoteSeq = vi.fn();
        const markSessionTranscriptDeferred = vi.fn();
        const { params, applyMessages, fetchSessions, markSessionMaterializedMaxSeq, applySessions } = buildHarness({
            getSession: () => undefined,
            getSessionProjection: () => undefined,
            getSessionEncryption: () => ({ decryptMessage }),
            isSessionActivelyViewed: () => false,
            isSessionFullContentConsumerActive: () => false,
            markSessionKnownRemoteSeq,
            markSessionTranscriptDeferred,
        });

        await handleNewMessageSocketUpdate(params);

        expect(decryptMessage).not.toHaveBeenCalled();
        expect(fetchSessions).toHaveBeenCalledTimes(1);
        expect(applyMessages).not.toHaveBeenCalled();
        expect(applySessions).not.toHaveBeenCalled();
        expect(markSessionMaterializedMaxSeq).not.toHaveBeenCalled();
        expect(markSessionKnownRemoteSeq).toHaveBeenCalledWith('s1', 2);
        expect(markSessionTranscriptDeferred).toHaveBeenCalledWith('s1', expect.objectContaining({
            updateType: 'new-message',
            seq: 2,
        }));
    });

    it('drops in-flight message work when a known session is deleted before decrypt resolves', async () => {
        let session: Session | undefined = buildSession('s1');
        let resolveDecrypt!: (message: DecryptedMessage) => void;
        const decryptedMessage = new Promise<DecryptedMessage>((resolve) => {
            resolveDecrypt = resolve;
        });
        const decryptStarted = vi.fn();
        const enqueueMessages = vi.fn();
        const onNormalizedMessagesApplied = vi.fn();
        const { params, applyMessages, applySessions, fetchSessions, markSessionMaterializedMaxSeq, onMessageGapDetected } = buildHarness({
            getSession: () => session,
            getSessionEncryption: () => ({
                decryptMessage: async () => {
                    decryptStarted();
                    return await decryptedMessage;
                },
            }),
            enqueueMessages,
            onNormalizedMessagesApplied,
        } as Partial<Parameters<typeof handleNewMessageSocketUpdate>[0]>);

        const pending = handleNewMessageSocketUpdate(params);
        expect(decryptStarted).toHaveBeenCalledTimes(1);

        session = undefined;
        resolveDecrypt({
            id: 'm2',
            seq: 2,
            localId: null,
            createdAt: 1_000,
            content: { role: 'user', content: { type: 'text', text: 'deleted while decrypting' } },
        });
        await pending;

        expect(fetchSessions).not.toHaveBeenCalled();
        expect(applySessions).not.toHaveBeenCalled();
        expect(enqueueMessages).not.toHaveBeenCalled();
        expect(applyMessages).not.toHaveBeenCalled();
        expect(onNormalizedMessagesApplied).not.toHaveBeenCalled();
        expect(markSessionMaterializedMaxSeq).not.toHaveBeenCalled();
        expect(onMessageGapDetected).not.toHaveBeenCalled();
    });

    it('does not log an error when session encryption is missing for an unknown session (fetches sessions)', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const { params, fetchSessions } = buildHarness({
                getSessionEncryption: () => null as any,
                getSession: () => undefined,
            });

            await handleNewMessageSocketUpdate(params);

            expect(fetchSessions).toHaveBeenCalledTimes(1);
            expect(consoleError).not.toHaveBeenCalled();
        } finally {
            consoleError.mockRestore();
        }
    });

    it('returns early for invalid update payloads without side effects', async () => {
        const { params, fetchSessions, applyMessages } = buildHarness({
            updateData: buildUpdate({ sid: '', messageId: 'm1', messageSeq: 1 }),
        });

        await handleNewMessageSocketUpdate(params);

        expect(fetchSessions).not.toHaveBeenCalled();
        expect(applyMessages).not.toHaveBeenCalled();
    });

    it('emits lifecycle callback for turn_aborted socket messages', async () => {
        const onTaskLifecycleEvent = vi.fn();
        const { params } = buildHarness({
            getSessionEncryption: () => ({
                decryptMessage: async () => ({
                    id: 'm2',
                    localId: null,
                    createdAt: 1_000,
                    content: {
                        role: 'agent',
                        content: {
                            type: 'acp',
                            agentId: 'kimi',
                            data: { type: 'turn_aborted', id: 'task_1' },
                        },
                    },
                }),
            }),
            onTaskLifecycleEvent,
        });

        await handleNewMessageSocketUpdate(params);

        expect(onTaskLifecycleEvent).toHaveBeenCalledWith('s1', {
            type: 'turn_aborted',
            id: 'task_1',
            createdAt: 1_000,
        });
    });

    it('notifies onNormalizedMessagesApplied after applying a decrypted message', async () => {
        const onNormalizedMessagesApplied = vi.fn();
        const { params } = buildHarness({
            onNormalizedMessagesApplied,
            getSessionEncryption: () => ({
                decryptMessage: async () => ({
                    id: 'm2',
                    localId: null,
                    createdAt: 1_000,
                    content: { role: 'user', content: { type: 'text', text: 'hi' } },
                }),
            }),
        } as any);

        await handleNewMessageSocketUpdate(params);

        expect(onNormalizedMessagesApplied).toHaveBeenCalledTimes(1);
        expect(onNormalizedMessagesApplied.mock.calls[0]?.[0]).toBe('s1');
        expect(Array.isArray(onNormalizedMessagesApplied.mock.calls[0]?.[1])).toBe(true);
        expect(onNormalizedMessagesApplied.mock.calls[0]?.[1]?.[0]?.id).toBe('m2');
    });

    it('records read normalize and apply telemetry for realtime messages', async () => {
        syncPerformanceTelemetry.configure({
            enabled: true,
            slowThresholdMs: 1_000_000,
            flushIntervalMs: 60_000,
        });
        syncPerformanceTelemetry.reset();

        const { params, applyMessages } = buildHarness({
            updateData: buildUpdate({ sid: 's1', messageId: 'm2', messageSeq: 2 }),
        });

        await handleNewMessageSocketUpdate(params);

        expect(applyMessages).toHaveBeenCalledTimes(1);
        const events = syncPerformanceTelemetry.snapshot().events;
        const readEvent = events.find((event) => event.name === 'sync.sessions.socket.message.readMessage');
        expect(readEvent?.fields.encrypted).toBe(1);
        expect(readEvent?.fields.plain).toBe(0);
        expect(readEvent?.fields.activeViewingSession).toBe(0);
        expect(readEvent?.fields.messagesLoaded).toBe(1);
        const normalizeEvent = events.find((event) => event.name === 'sync.sessions.socket.message.normalize');
        expect(normalizeEvent?.fields.encrypted).toBe(1);
        expect(normalizeEvent?.fields.activeViewingSession).toBe(0);
        const applyEvent = events.find((event) => event.name === 'sync.sessions.socket.message.apply');
        expect(applyEvent?.fields.normalized).toBe(1);
        expect(applyEvent?.fields.queued).toBe(0);
    });

    it('enqueues messages when enqueueMessages is provided (instead of applying immediately)', async () => {
        const enqueueMessages = vi.fn();
        const onNormalizedMessagesApplied = vi.fn();
        const { params, applyMessages } = buildHarness({
            enqueueMessages,
            onNormalizedMessagesApplied,
        } as any);

        await handleNewMessageSocketUpdate(params);

        expect(enqueueMessages).toHaveBeenCalledTimes(1);
        expect(applyMessages).not.toHaveBeenCalled();
        expect(onNormalizedMessagesApplied).not.toHaveBeenCalled();
    });

    it('summarizes distinct realtime sessions and routing outcomes for concurrent stream profiling', async () => {
        syncPerformanceTelemetry.configure({
            enabled: true,
            slowThresholdMs: 1_000_000,
            flushIntervalMs: 60_000,
        });
        syncPerformanceTelemetry.reset();
        resetRealtimeFanoutTelemetry();

        const sessions = new Map<string, Session>([
            ['s1', {
                ...buildSession('s1'),
                latestTurnStatus: 'in_progress',
                latestTurnStatusObservedAt: 900,
            }],
            ['s2', {
                ...buildSession('s2'),
                latestTurnStatus: 'in_progress',
                latestTurnStatusObservedAt: 900,
            }],
        ]);
        const decryptMessage = vi.fn(async (encrypted: { id?: unknown }) => {
            const id = typeof encrypted.id === 'string' ? encrypted.id : 'message';
            return {
                id,
                localId: null,
                createdAt: 1_000,
                content: { role: 'user', content: { type: 'text', text: id } },
            };
        });
        const markSessionTranscriptDeferred = vi.fn();
        const { params } = buildHarness({
            getSession: (sessionId: string) => sessions.get(sessionId),
            getSessionEncryption: () => ({ decryptMessage }),
            isSessionActivelyViewed: (sessionId: string) => sessionId === 's2',
            isSessionFullContentConsumerActive: () => false,
            markSessionTranscriptDeferred,
        });

        await handleNewMessageSocketUpdate({
            ...params,
            updateData: buildUpdate({ sid: 's1', messageId: 'm-hidden', messageSeq: 2 }),
        });
        await handleNewMessageSocketUpdate({
            ...params,
            updateData: buildUpdate({ sid: 's2', messageId: 'm-visible', messageSeq: 3 }),
        });
        flushRealtimeFanoutTelemetry();

        expect(markSessionTranscriptDeferred).toHaveBeenCalledTimes(1);
        expect(decryptMessage).toHaveBeenCalledTimes(1);
        expect(syncPerformanceTelemetry.snapshot().events).toContainEqual(expect.objectContaining({
            name: 'sync.sessions.realtime.fanout.window',
            fields: expect.objectContaining({
                routeDecisions: 2,
                distinctSessions: 2,
                projectionOnly: 1,
                fullTranscriptApply: 1,
                visibleSessionMessages: 1,
                backgroundSessionMessages: 1,
            }),
        }));
    });

    it('can coalesce socket message applies by passing a coalescer enqueue function', async () => {
        const applied: Array<{ sessionId: string; ids: string[] }> = [];
        const applyMessages = vi.fn((sessionId: string, messages: NormalizedMessage[]) => {
            applied.push({ sessionId, ids: messages.map((m) => m.id) });
        });
        const onNormalizedMessagesApplied = vi.fn();

        const coalescer = createSessionMessageApplyCoalescer({
            getConfig: () => ({ enabled: true, windowMs: 16, maxBatchSize: 200 }),
            applyBatch: applyMessages,
            onBatchApplied: onNormalizedMessagesApplied,
        });

        const baseParams = buildHarness({
            applyMessages,
            enqueueMessages: (sessionId: string, messages: NormalizedMessage[]) => coalescer.enqueue(sessionId, messages),
            onNormalizedMessagesApplied,
            getSessionEncryption: () => ({
                decryptMessage: async (encrypted: any) => ({
                    id: encrypted.id,
                    localId: null,
                    createdAt: 1_000,
                    content: { role: 'user', content: { type: 'text', text: 'hi' } },
                }),
            }),
            getSessionMaterializedMaxSeq: () => 1,
        } as any).params;

        await handleNewMessageSocketUpdate({
            ...baseParams,
            updateData: buildUpdate({ sid: 's1', messageId: 'm2', messageSeq: 2 }),
        });
        await handleNewMessageSocketUpdate({
            ...baseParams,
            updateData: buildUpdate({ sid: 's1', messageId: 'm3', messageSeq: 3 }),
        });

        // The idle leading arrival applies immediately; the trailing arrival coalesces until the frame.
        expect(applied).toEqual([{ sessionId: 's1', ids: ['m2'] }]);
        expect(onNormalizedMessagesApplied).toHaveBeenCalledTimes(1);

        await vi.runAllTimersAsync();

        expect(applied).toEqual([
            { sessionId: 's1', ids: ['m2'] },
            { sessionId: 's1', ids: ['m3'] },
        ]);
        expect(onNormalizedMessagesApplied).toHaveBeenCalledTimes(2);
    });
});
