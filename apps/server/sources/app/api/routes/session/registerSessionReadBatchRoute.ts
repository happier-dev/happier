import {
    SESSION_READ_BATCH_OWNER_METADATA_PROJECTION,
    SessionReadBatchRequestV1Schema,
    SessionReadBatchResponseV1Schema,
    SessionReadBatchTurnsV1Schema,
    SessionReadBatchMessagesV1Schema,
    type SessionReadBatchResultV1,
    type SessionReadBatchRequestV1,
    type SessionReadBatchResponseV1,
} from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { packSessionOwnerMetadataBatchV1, SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE } from '@happier-dev/protocol/sessions/read/sessionOwnerMetadataBatchV1';
import { SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION } from '@happier-dev/protocol/sessions/control/contract';

import type { Fastify } from '../../types';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { readAccountStoredContentCompatibilityForHttpRequest } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { projectSessionTurnWaitingCompatibility } from '@/app/clientCompatibility/sessionTurnWaitingCompatibility';
import { readDatabaseErrorCode } from '@/storage/transactionErrors';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { logUnexpectedRequestError } from '@/app/api/utils/logUnexpectedRequestError';
import { readSessionDetails } from './registerSessionListingRoutes';
import { readSessionMessagePages, type SessionTranscriptAccessWitness } from './readSessionMessagePages';
import type { readSessionTurnsBatch } from './readSessionTurns';
import { inReadSnapshot } from '@/storage/inTx';
import { loadSessionRuleReadBoundariesInTx, projectSessionRuleReadStates } from '@/app/session/personal/readState';
import { readAccountFollowRuleProjectionRowsInTx, projectAccountFollowRuleReceiverCounts } from '@/app/session/follow/accountFollowRuleService';
import { parseProjectedSessionBatchDetail } from './sessionRecordResponse';
import type { readSessionMessagePage } from './readSessionMessagePage';

type SessionTurnsResult = Awaited<ReturnType<typeof readSessionTurnsBatch>> extends ReadonlyMap<string, PromiseSettledResult<infer V>> ? V : never;

/** Each demanded kind reads one admitted set; projection preserves per-id outcomes. */
export function registerSessionReadBatchRoute(app: Fastify) {
    app.post<{ Body: SessionReadBatchRequestV1; Reply: SessionReadBatchResponseV1 | Buffer;
        Querystring: { initialTranscript?: unknown; projection?: unknown } }>('/v2/sessions/read-batch', {
        preHandler: app.authenticate,
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, 'session.detail'),
            restrictedCredentialBinding: { scope: 'session_managed_subtree', session: 'body.underSessionId' },
        },
        schema: { body: SessionReadBatchRequestV1Schema, response: { 200: SessionReadBatchResponseV1Schema } },
    }, async (request, reply) => {
        const authentication = readSessionAccessAuthenticationFromRequest(request);
        const storedContentCompatibility = readAccountStoredContentCompatibilityForHttpRequest(request);
        const ownerMetadataOnly = request.query.projection === SESSION_READ_BATCH_OWNER_METADATA_PROJECTION
            && request.body.includeTurns === false && !request.body.includeMessages && request.body.underSessionId === undefined;
        const readComponent = async <T>(read: () => Promise<T>) => {
            try {
                return await read();
            } catch (error) {
                const databaseError = readDatabaseErrorCode(error);
                if (!databaseError) logUnexpectedRequestError(error, { module: 'fastify-error', httpRequestId: request.id });
                return { status: 503 as const, body: { error: databaseError ?? 'session_read_unavailable' } };
            }
        };
        // Detail and turns share one read of the Session rows; each decides its own permission.
        const sharedTurnResults = request.body.includeSnapshot && request.body.includeTurns !== false
            ? new Map<string, PromiseSettledResult<SessionTurnsResult>>() : undefined;
        // Older Homes ignore this representation preference and return the ordinary snapshot.
        const initialTranscriptResults = sharedTurnResults && request.query.initialTranscript === 'main'
            && !request.body.includeMessages && request.body.underSessionId === undefined
            && authentication.authority === 'present_user' && !authentication.contentDisclosureSessionId
            && !request.apiTokenPrincipal && !request.externalActionExecutionAuthorized
            ? new Map<string, PromiseSettledResult<Awaited<ReturnType<typeof readSessionMessagePage>>>>()
            : undefined;
        const captured = request.body.sessionIds.length ? await readComponent(() => inReadSnapshot(async tx => {
            const transcriptAccess = request.body.includeSnapshot && request.body.includeMessages
                ? new Map<string, SessionTranscriptAccessWitness>() : undefined;
            const details = request.body.includeSnapshot ? await readComponent(() => readSessionDetails({
                userId: request.userId, sessionIds: request.body.sessionIds, authentication,
                accessProjectionVersion: request.body.accessProjectionVersion, storedContentCompatibility,
                underSessionId: request.body.underSessionId,
                includePrivateRuleProjection: false,
                runtimeSnapshot: request.query.projection === SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION,
                ownerMetadataOnly,
                ...(sharedTurnResults ? { turnResults: sharedTurnResults } : {}),
                ...(initialTranscriptResults ? { initialTranscriptResults } : {}),
            }, { tx, transcriptAccess })) : undefined;
            const turnResults = sharedTurnResults && details && 'status' in details ? details : sharedTurnResults;
            const messageResults = request.body.includeMessages ? await readComponent(() => readSessionMessagePages({
                userId: request.userId, sessionIds: request.body.sessionIds, authentication, previewRequest: request,
                latestMessageOnly: request.body.latestMessageOnly,
                messageAfterSeqBySessionId: request.body.messageAfterSeqs === undefined ? undefined
                    : new Map(request.body.sessionIds.map((id, index) => [id, request.body.messageAfterSeqs![index]!])),
            }, { tx, transcriptAccess })) : undefined;
            // Only admitted Account details yield private Follow rule facts.
            const admittedIds = details && !('status' in details) ? [...details].flatMap(([id, detail]) =>
                detail.status === 'fulfilled' && detail.value.status === 200 && detail.value.body.session.viewer ? [id] : []) : [];
            const ruleProjection = admittedIds.length ? await readComponent(async () => {
                const ruleRows = await readAccountFollowRuleProjectionRowsInTx(tx, { accountId: request.userId, authentication });
                return { receiverCounts: projectAccountFollowRuleReceiverCounts(ruleRows),
                    boundaries: await loadSessionRuleReadBoundariesInTx(tx, { accountId: request.userId, authentication,
                        sessionIds: admittedIds, ruleRows }) };
            }) : undefined;
            return { details, turnResults, messageResults, ruleProjection };
        })) : undefined;
        const snapshotFailure = captured && 'status' in captured ? captured : undefined;
        const components = captured && !('status' in captured) ? captured : undefined;
        const componentFor = <T>(batch: ReadonlyMap<string, PromiseSettledResult<T>> | { status: 503; body: { error: string } } | undefined, id: string): T | { status: 503; body: { error: string } } => {
            if (!batch) throw new Error('Session component batch missing');
            if ('status' in batch) return batch;
            const result = batch.get(id);
            if (!result) throw new Error('Session component result missing');
            if (result.status === 'rejected') throw result.reason;
            return result.value;
        };
        const readSession = async (sessionId: string) => {
            const result: SessionReadBatchResultV1 = { sessionId };
            if (request.body.includeSnapshot) {
                const details = components?.details ?? snapshotFailure;
                result.detail = await readComponent(async () => {
                    if (!details) throw new Error('Session detail batch missing');
                    if ('status' in details) return details;
                    const result = details.get(sessionId);
                    if (!result) throw new Error('Session detail result missing');
                    if (result.status === 'rejected') throw result.reason;
                    const detail = result.value;
                    return parseProjectedSessionBatchDetail({ ...detail,
                        body: projectSessionTurnWaitingCompatibility(detail.body, storedContentCompatibility) });
                });
                if (result.detail.status === 200 && request.body.includeTurns !== false) {
                    result.turns = await readComponent(async () => {
                        const turns = componentFor(components?.turnResults, sessionId);
                        return SessionReadBatchTurnsV1Schema.parse({ ...turns,
                            body: projectSessionTurnWaitingCompatibility(turns.body, storedContentCompatibility) });
                    });
                }
            }
            const initialTranscript = result.detail?.status === 200 && initialTranscriptResults?.has(sessionId);
            if (request.body.includeMessages || initialTranscript) {
                result.messages = await readComponent(async () => {
                    const messages = componentFor(initialTranscript ? initialTranscriptResults : components?.messageResults ?? snapshotFailure, sessionId);
                    return SessionReadBatchMessagesV1Schema.parse({ ...messages,
                        body: projectSessionTurnWaitingCompatibility(messages.body, storedContentCompatibility) });
                });
            }
            return result;
        };
        const results: SessionReadBatchResultV1[] = [];
        for (const sessionId of request.body.sessionIds) results.push(await readSession(sessionId));
        const ruleProjection = components?.ruleProjection;
        if (ruleProjection) {
            const projectedDetails = results.flatMap(result => result.detail?.status === 200 && result.detail.body.session.viewer
                ? [{ result, detail: result.detail, session: result.detail.body.session, viewer: result.detail.body.session.viewer }] : []);
            for (const row of projectedDetails) {
                if ('status' in ruleProjection) row.result.detail = ruleProjection;
                else {
                    const ruleReadStates = projectSessionRuleReadStates({ visibleSessionSeq: row.session.seq, readState: row.viewer.readState,
                        boundaries: ruleProjection.boundaries.get(row.session.id) ?? [] });
                    // Adds server-computed rule facts to an already admitted detail; it does not re-validate the record.
                    row.result.detail = { ...row.detail, body: { ...row.detail.body, session: {
                        ...row.session, viewer: { ...row.viewer, ...(ruleReadStates.length ? { ruleReadStates } : {}) },
                        ...(row.session.ownerAccountId === request.userId && ruleProjection.receiverCounts
                            ? { receivedRuleCount: ruleProjection.receiverCounts.get(row.session.id) ?? 0 } : {}),
                    } } };
                }
            }
        }
        if (reply.raw.destroyed) { reply.hijack(); return; }
        reply.header('Cache-Control', 'no-store');
        if (ownerMetadataOnly && request.headers.accept === SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE) {
            const packed = packSessionOwnerMetadataBatchV1({ results }, request.body.sessionIds);
            if (packed) return reply.type(SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE).send(Buffer.from(packed.buffer, packed.byteOffset, packed.byteLength));
        }
        // Every component was admitted above; the detail route serializes the same way.
        return reply.type('application/json; charset=utf-8').serializer(JSON.stringify).send({ results });
    });
}
