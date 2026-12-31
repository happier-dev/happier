import { loadCommittedTranscriptLocalIdBaseline } from '@happier-dev/agent-session-host/committedTranscriptLocalIdBaseline';
import { readStoredStreamedTranscriptRow } from '@happier-dev/agent-session-host/streamedTranscriptSourceMessageId';
import type { RuntimeTranscriptProjectionSession, TranscriptMessageCommitResult } from '@happier-dev/agent-session-host/runtimeTranscriptCommit';
import {
    assertCommittedTranscriptAdmission,
    buildAcpTranscriptAgentEnvelope,
    buildUserTextTranscriptEnvelope,
    resolveCommittedAcpTranscriptTimestamps,
    resolveCommittedUserTranscriptTimestamps,
    type CommittedTranscriptMessageOptions,
    type TranscriptSessionPort,
} from '@happier-dev/agent-session-host/transcriptPort';
import { resolveTranscriptBodySemanticEvent, resolveTranscriptBodySessionMessageRole } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import {
    SessionTranscriptObservationV1Schema, type SessionTranscriptObservationV1,
} from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { projectUsageSessionMessageTimingV1 } from '@happier-dev/protocol/usage/usageWorkEvidence';
import { isRecord, PluginError } from '@happier-dev/plugin-sdk';

import { readStreamSegmentMetaV1 } from '@happier-dev/session-core/reducer';

import { createHomeSessionPublicationAudience } from '@/app/api/socket/sessionConsumption';
import type { EphemeralEvent } from '@/app/events/eventPayloadTypes';
import { eventRouter } from '@/app/events/eventRouter';
import { readCurrentSessionPublicationAudienceInTx } from '@/app/session/access/sessionRecipients';
import { projectSessionTranscriptPublicationUnanchoredProjection } from '@/app/session/sessionTranscriptPublicationPolicy';
import { publishRuntimeTranscriptObservation } from '@/app/session/messages/runtimeTranscriptObservation';
import { parseSessionMessageSidechainId } from '@/app/session/parseSessionMessageSidechainId';
import {
    hasExactCurrentPublisherAuthorityInTx, type HomeSessionPublisherAuthority,
} from '@/app/session/pending/hasExactCurrentPublisherAuthorityInTx';
import { publishSessionAfterCommit } from '@/app/session/publishSessionAfterCommit';
import { publishSessionReadyProjectionUpdate } from '@/app/session/ready/publishSessionReadyProjectionUpdate';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { decodeSessionMessageContentFromStorage } from '@/storage/sessionMessageContent';
import type { CreateSessionMessageResult } from '@/app/session/sessionWriteService';

type TimestampFields = Pick<SessionTranscriptObservationV1, 'createdAt' | 'updatedAt'>;

/** Project the shared Session lifecycle's committed messages onto Home's ordinary transcript writer. */
export function createHomeCloudTranscriptPort(params: Readonly<{
    publisher: HomeSessionPublisherAuthority;
    signal: AbortSignal;
    write(observation: SessionTranscriptObservationV1): Promise<CreateSessionMessageResult>;
    protectProviderContent(content: unknown, omitUnfinishedTail?: boolean): unknown;
}>): RuntimeTranscriptProjectionSession & TranscriptSessionPort & Readonly<{
    readCommittedTurnResult(turnId: string): Promise<{ assistantSequence?: number } | undefined>;
    commitReady(completedTurnId: string): Promise<void>;
    dispose(): void;
}> {
    const { publisher, signal } = params;
    const { sessionId } = publisher;
    const audience = createHomeSessionPublicationAudience(sessionId);
    signal.addEventListener('abort', audience.retire, { once: true });
    const commit = async (
        observation: Omit<SessionTranscriptObservationV1, 'v' | 'sessionId' | 'provenance' | 'localId'>,
        options: CommittedTranscriptMessageOptions,
    ): Promise<TranscriptMessageCommitResult> => {
        assertCommittedTranscriptAdmission(options.admission);
        const parsed = SessionTranscriptObservationV1Schema.parse({
            ...observation, v: 1, sessionId, localId: options.localId, provenance: options.provenance,
        });
        const result = await params.write(parsed);
        if (!result.ok) {
            throw new PluginError({ code: 'code' in result && result.code ? result.code : result.error, effectAttempted: false });
        }
        if (result.didWrite || result.didUpdate) {
            void publishSessionAfterCommit(sessionId, 'Runtime transcript', async () => {
                await publishRuntimeTranscriptObservation(parsed, result);
                if (result.didWrite) await publishSessionReadyProjectionUpdate({ sessionId, readyProjection: result.readyProjection });
            });
        }
        return { persisted: true, delivered: true, committedSequence: result.message.seq };
    };

    // Home runtime admission already requires this Session to use plain storage.
    const plain = (value: unknown, omitUnfinishedTail?: boolean) => ({
        t: 'plain' as const, v: params.protectProviderContent(value, omitUnfinishedTail),
    });
    const protectAcp = (record: unknown, meta: unknown) => {
        const state = readStreamSegmentMetaV1(meta)?.segmentState;
        return plain(record, state === 'streaming' || state === 'interrupted');
    };
    const publishLive = async (payload: Extract<EphemeralEvent, { type: 'transcript-stream-segment' }>) => {
        const stopped = { accepted: false, epoch: 0, reason: 'transport_unavailable' } as const;
        if (signal.aborted) return stopped;
        const { publication, recipientAccountIds } = await audience.read(
            (payload.message.tick ?? 1) === 1,
            () => inReadSnapshot(async tx => {
                if (!await hasExactCurrentPublisherAuthorityInTx(tx, publisher, publisher.accountId, sessionId,
                    undefined, { admittedWork: true })) {
                    return { publication: {}, recipientAccountIds: [] };
                }
                return readCurrentSessionPublicationAudienceInTx(tx, { sessionId });
            }),
        );
        if (signal.aborted || recipientAccountIds.length === 0) return stopped;
        await Promise.all(recipientAccountIds.map(userId => {
            const recipient = projectSessionTranscriptPublicationUnanchoredProjection(payload, publication, userId);
            if (recipient.kind === 'suppress') return;
            return eventRouter.emitEphemeral({
                userId, payload: recipient.value,
                recipientFilter: { type: 'all-interested-in-session', sessionId },
            });
        }));
        return { accepted: true, epoch: 0 } as const;
    };
    const usageTiming = (content: unknown, opts: CommittedTranscriptMessageOptions, timestamps: TimestampFields) =>
        projectUsageSessionMessageTimingV1({
            sessionId, message: { id: opts.localId, localId: opts.localId, content, createdAt: timestamps.createdAt },
        });
    return {
        sessionId,
        dispose() {
            signal.removeEventListener('abort', audience.retire);
            audience.retire();
        },
        sendAgentMessageEphemeral(provider, body, { localId, meta = {}, tick, createdAt, updatedAt }: Parameters<NonNullable<TranscriptSessionPort['sendAgentMessageEphemeral']>>[2]) {
            const content = protectAcp(buildAcpTranscriptAgentEnvelope({ provider, body, meta }), meta);
            return publishLive({ type: 'transcript-stream-segment', sessionId, message: {
                localId, content, sidechainId: body.sidechainId, tick, createdAt, updatedAt: updatedAt ?? createdAt,
            } });
        },
        async readCommittedCloudReplySequence(localId) {
            const row = await db.sessionMessage.findUnique({
                where: { sessionId_localId: { sessionId, localId } },
                select: { seq: true, messageRole: true, sidechainId: true },
            });
            return row?.messageRole === 'agent' && row.sidechainId === null ? row.seq : undefined;
        },
        async readCommittedTurnResult(turnId) {
            // Provider timestamps can precede Home's begin. Bound the lookup by the accepted prompt where available.
            const prompt = await db.sessionMessage.findFirst({
                where: { sessionId, acceptedTurnId: turnId, messageRole: 'user', sidechainId: null, targetExecutionRunId: null },
                orderBy: { seq: 'asc' }, select: { seq: true },
            });
            let hasFile = false;
            let beforeSeq: number | undefined;
            for (;;) {
                const rows = await db.sessionMessage.findMany({
                    where: {
                        sessionId, sidechainId: null, messageRole: { in: ['agent', 'event'] },
                        seq: { gt: prompt?.seq, lt: beforeSeq },
                    },
                    select: { seq: true, content: true, contentBytes: true },
                    orderBy: { seq: 'desc' }, take: 100,
                });
                for (const row of rows) {
                    const content = decodeSessionMessageContentFromStorage(row);
                    if (content.t !== 'plain' || !isRecord(content.v) || !isRecord(content.v.meta)) continue;
                    const { meta, content: body } = content.v;
                    if (meta.runtimeTurnId !== turnId || meta.phase === 'commentary') continue;
                    const event = resolveTranscriptBodySemanticEvent({ protocol: 'acp', body });
                    if (!event || !isRecord(event.body)) continue;
                    if (event.body.type === 'file-edit') hasFile = true;
                    if (event.role === 'agent' && event.body.type === 'message' && !event.body.peer
                        && typeof event.body.message === 'string' && event.body.message.trim()) return { assistantSequence: row.seq };
                }
                if (rows.length < 100) break;
                beforeSeq = rows.at(-1)?.seq;
            }
            return hasFile ? {} : undefined;
        },
        /** No computer sends this Session's notices, so the committed event leaves them to Home. It holds nothing from the vendor. */
        async commitReady(completedTurnId) {
            const now = Date.now();
            await commit({
                createdAt: now, updatedAt: now,
                content: { t: 'plain', v: { role: 'agent', content: { id: completedTurnId, type: 'event', data: { type: 'ready', completedTurnId } } } },
                messageRole: 'event',
                sessionEventType: 'ready',
            }, { localId: `ready:${completedTurnId}`, provenance: { kind: 'non_dependent', source: 'external' } });
        },
        async enqueueAgentMessageCommitted(provider, body, opts) {
            const sidechain = parseSessionMessageSidechainId(body.sidechainId, { emptyString: 'null' });
            if (!sidechain.ok) throw new PluginError({ code: 'invalid-params', effectAttempted: false });
            const meta = { source: 'runtime', ...opts.meta };
            const record = buildAcpTranscriptAgentEnvelope({ provider, body, meta });
            const timestamps = resolveCommittedAcpTranscriptTimestamps(opts);
            return await commit({
                ...timestamps,
                content: plain(record),
                sidechainId: sidechain.sidechainId,
                messageRole: resolveTranscriptBodySessionMessageRole({ protocol: 'acp', body }),
                usageTimingV1: usageTiming(record, opts, timestamps),
            }, opts);
        },
        async enqueueUserTextMessageCommitted(text, opts) {
            const record = buildUserTextTranscriptEnvelope(text, { source: 'runtime', ...opts.meta });
            const timestamps = resolveCommittedUserTranscriptTimestamps(opts);
            return await commit({
                ...timestamps,
                content: plain(record),
                messageRole: 'user',
                usageTimingV1: usageTiming(record, opts, timestamps),
            }, opts);
        },
    };
}

/** Recover writer rows and committed tools from the exact retained turn. */
export async function readHomeCloudTranscriptCheckpoints(
    publisher: HomeSessionPublisherAuthority,
    turnId: string,
    signal: AbortSignal,
) {
    const { sessionId, accountId } = publisher;
    return await inReadSnapshot(async tx => {
        if (!await hasExactCurrentPublisherAuthorityInTx(tx, publisher, accountId, sessionId,
            undefined, { admittedWork: true })) {
            throw new PluginError({ code: 'session_publisher_authority_lost', effectAttempted: false });
        }
        const turn = await tx.sessionTurn.findUnique({
            where: { sessionId_turnId: { sessionId, turnId } },
            select: { startedAt: true },
        });
        const open: Partial<Record<'assistant' | 'thinking', Omit<NonNullable<ReturnType<typeof readStoredStreamedTranscriptRow>>, 'segmentState'>>> = {};
        const closed = { assistant: [] as string[], thinking: [] as string[] };
        const tools = new Map<string, { status: 'completed' } | {
            status: 'running'; toolName: string; createdAtMs: number;
        }>();
        if (!turn) return { open, closed, tools };
        const rows = await tx.sessionMessage.findMany({
            where: { sessionId, sidechainId: null, messageRole: { in: ['agent', 'event'] }, sourceCreatedAt: { gte: new Date(Number(turn.startedAt)) } },
            select: { localId: true, sourceCreatedAt: true, content: true, contentBytes: true },
            orderBy: { seq: 'asc' },
        });
        for (const row of rows) {
            const content = decodeSessionMessageContentFromStorage(row);
            if (content.t !== 'plain' || !isRecord(content.v) || !isRecord(content.v.meta) || content.v.meta.runtimeTurnId !== turnId) continue;
            const stored = readStoredStreamedTranscriptRow(content.v, { ...row, sourceCreatedAt: row.sourceCreatedAt?.getTime() });
            if (stored) {
                const { segmentState, ...checkpoint } = stored;
                if (segmentState === 'streaming') open[checkpoint.kind] = checkpoint;
                if (segmentState === 'complete') closed[checkpoint.kind].push(checkpoint.text);
                continue;
            }
            const { content: envelope, meta } = content.v;
            if (!isRecord(envelope) || envelope.type !== 'acp' || !isRecord(envelope.data)) continue;
            const { type, callId, name } = envelope.data;
            if (type !== meta.runtimeEventKind || typeof callId !== 'string') continue;
            if (type === 'tool-result') tools.set(callId, { status: 'completed' });
            if (type === 'tool-call' && !tools.has(callId) && typeof name === 'string' && row.sourceCreatedAt) {
                tools.set(callId, { status: 'running', toolName: name, createdAtMs: row.sourceCreatedAt.getTime() });
            }
        }
        return { open, closed, tools };
    }, { signal, transactionClass: 'home-cloud-transcript-checkpoints' });
}

/** Load committed replay identities through the existing publisher fence and stored content codec. */
export async function readHomeCloudCommittedTranscriptLocalIds(
    publisher: HomeSessionPublisherAuthority,
    { signal }: Readonly<{ signal: AbortSignal }>,
) {
    const { sessionId, accountId } = publisher;
    return await inReadSnapshot(async tx => {
        if (!await hasExactCurrentPublisherAuthorityInTx(tx, publisher, accountId, sessionId,
            undefined, { admittedWork: true })) {
            throw new PluginError({ code: 'session_publisher_authority_lost', effectAttempted: false });
        }
        return await loadCommittedTranscriptLocalIdBaseline({
            signal,
            // Consumed-source markers share the transcript identity namespace with visible rows.
            async fetchPage({ limit, beforeSeq }) {
                const rows = await tx.sessionMessage.findMany({
                    where: { sessionId, ...(beforeSeq === undefined ? {} : { seq: { lt: beforeSeq } }) },
                    orderBy: { seq: 'desc' },
                    take: limit + 1,
                    select: { seq: true, localId: true, content: true, contentBytes: true },
                });
                const hasMore = rows.length > limit;
                const messages = rows.slice(0, limit).map(row => {
                    const content = decodeSessionMessageContentFromStorage(row);
                    if (content.t !== 'plain' || !content.v || typeof content.v !== 'object' || Array.isArray(content.v)) {
                        throw new PluginError({ code: 'encryption_material_unavailable', effectAttempted: false });
                    }
                    return { localId: row.localId, seq: row.seq, meta: Reflect.get(content.v, 'meta') };
                });
                return { messages, hasMore, nextBeforeSeq: hasMore ? messages.at(-1)?.seq ?? null : null };
            },
        });
    }, { signal, transactionClass: 'home-cloud-transcript-baseline' });
}
