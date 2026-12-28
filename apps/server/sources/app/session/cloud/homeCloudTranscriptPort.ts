import { loadCommittedTranscriptLocalIdBaseline } from '@happier-dev/agent-session-host/committedTranscriptLocalIdBaseline';
import type { RuntimeTranscriptProjectionSession, TranscriptMessageCommitResult } from '@happier-dev/agent-session-host/runtimeTranscriptCommit';
import {
    assertCommittedTranscriptAdmission,
    buildAcpTranscriptAgentEnvelope,
    buildUserTextTranscriptEnvelope,
    resolveCommittedAcpTranscriptTimestamps,
    resolveCommittedUserTranscriptTimestamps,
    type CommittedTranscriptMessageOptions,
} from '@happier-dev/agent-session-host/transcriptPort';
import { SESSION_STREAM_APPEND_BINDING_META_KEY } from '@happier-dev/protocol/sessions/messages/sessionMessageMeta';
import { resolveTranscriptBodySessionMessageRole } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import {
    SessionTranscriptObservationV1Schema, type SessionTranscriptObservationV1,
} from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { projectUsageSessionMessageTimingV1 } from '@happier-dev/protocol/usage/usageWorkEvidence';
import { PluginError } from '@happier-dev/plugin-sdk';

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
    sessionId: string;
    write(observation: SessionTranscriptObservationV1): Promise<CreateSessionMessageResult>;
    protectProviderContent(content: unknown): unknown;
}>): RuntimeTranscriptProjectionSession & Readonly<{ commitReady(completedTurnId: string): Promise<void> }> {
    const { sessionId } = params;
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

    const plain = (value: unknown) => ({ t: 'plain' as const, v: params.protectProviderContent(value) });
    const usageTiming = (content: unknown, opts: CommittedTranscriptMessageOptions, timestamps: TimestampFields) =>
        projectUsageSessionMessageTimingV1({
            sessionId, message: { id: opts.localId, localId: opts.localId, content, createdAt: timestamps.createdAt },
        });
    return {
        sessionId,
        async readCommittedCloudReplySequence(localId) {
            const row = await db.sessionMessage.findUnique({
                where: { sessionId_localId: { sessionId, localId } },
                select: { seq: true, messageRole: true, sidechainId: true },
            });
            return row?.messageRole === 'agent' && row.sidechainId === null ? row.seq : undefined;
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
            const append = opts.append;
            return await commit({
                ...timestamps,
                content: plain(record),
                sidechainId: sidechain.sidechainId,
                messageRole: resolveTranscriptBodySessionMessageRole({ protocol: 'acp', body }),
                usageTimingV1: usageTiming(record, opts, timestamps),
                ...(append ? { append: {
                    content: plain(buildAcpTranscriptAgentEnvelope({
                        provider, body: append.body,
                        meta: {
                            ...meta,
                            [SESSION_STREAM_APPEND_BINDING_META_KEY]: {
                                v: 1, localId: opts.localId, baseLength: append.baseLength, length: append.length,
                            },
                        },
                    })),
                    baseLength: append.baseLength,
                    baseUpdatedAt: append.baseUpdatedAt,
                } } : {}),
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
