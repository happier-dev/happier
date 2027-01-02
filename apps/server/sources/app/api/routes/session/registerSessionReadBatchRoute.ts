import {
    SESSION_READ_BATCH_OWNER_METADATA_PROJECTION,
    SESSION_READ_BATCH_DECISION_HISTORY_PROJECTION,
    SessionReadBatchRequestV1Schema,
    SessionReadBatchResponseV1Schema,
    SessionReadBatchTurnsV1Schema,
    SessionReadBatchMessagesV1Schema,
    type SessionReadBatchResultV1,
    type SessionReadBatchRequestV1,
    type SessionReadBatchResponseV1,
} from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { z } from 'zod/mini';
import { SessionTurnV1Schema, SessionTurnsProjectionV1Schema, type SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { SessionMessageV1Schema, SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import type { SessionStoredMessageContent } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { packSessionOwnerMetadataBatchV1, SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE } from '@happier-dev/protocol/sessions/read/sessionOwnerMetadataBatchV1';
import { SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION } from '@happier-dev/protocol/sessions/control/contract';

import type { Fastify } from '../../types';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { readAccountStoredContentCompatibilityForHttpRequest } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { projectSessionTurnWaitingCompatibility } from '@/app/clientCompatibility/sessionTurnWaitingCompatibility';
import { readDatabaseErrorCode } from '@/storage/transactionErrors';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { logUnexpectedRequestError } from '@/app/api/utils/logUnexpectedRequestError';
import { readSessionDetails, tryReadSessionBatchPostgresSingleStatement } from './registerSessionListingRoutes';
import { readSessionMessagePages, type SessionTranscriptAccessWitness } from './readSessionMessagePages';
import { readSessionTurnsForRowsInTx, type SessionTurnsReadResponse, type SessionTurnsSeqRange } from './readSessionTurns';
import { inReadSnapshot } from '@/storage/inTx';
import { loadSessionRuleReadBoundariesInTx, projectSessionRuleReadStates } from '@/app/session/personal/readState';
import { readAccountDefaultFollowPreferences, readAccountFollowRuleProjectionRowsInTx, projectAccountFollowRuleReceiverCounts } from '@/app/session/follow/accountFollowRuleService';
import { projectDefaultFollowRelevance } from '@/app/session/personal/projection';
import { parseProjectedSessionBatchDetail } from './sessionRecordResponse';
import { readCommittedQuestionCorrectionInputsInTx } from '@/app/session/messages/readCommittedSessionMessage';
import { registerSessionWorkTimelineRoute } from './registerSessionWorkTimelineRoute';
import { isVerifiedPresentPersonRequest, PRESENT_USER_REQUIRED_ERROR } from '@/app/api/utils/requirePresentUser';
import { readSessionAllowedActionPage } from './readSessionAllowedActionPage';

// The page producer already decodes and admits stored content. Keep canonical
// admission for every other batch field, including the retained row identity.
const admittedMessagesPageResponse = z.safeExtend(SessionMessagesPageV1Schema, {
    messages: z.array(z.safeExtend(SessionMessageV1Schema, {
        content: z.custom<SessionStoredMessageContent>(),
    })),
});

// Only facts parsed by the stored-turn owner bypass their second parse. Retained
// identities and clocks still use the wire codec's normalization and validation.
const storedTurnCodec = SessionTurnV1Schema.def;
const storedTurnOutput = storedTurnCodec.out.def.innerType;
type StoredTurnInput = z.input<typeof storedTurnOutput>;
const admittedTurn = z.codec(storedTurnCodec.in, z.readonly(z.safeExtend(storedTurnOutput, {
    automationLifecycleFacts: z.optional(z.custom<NonNullable<SessionTurnV1['automationLifecycleFacts']>, NonNullable<StoredTurnInput['automationLifecycleFacts']>>()),
    workflowInvocation: z.optional(z.custom<NonNullable<SessionTurnV1['workflowInvocation']>, NonNullable<StoredTurnInput['workflowInvocation']>>()),
    lastRuntimeIssue: z.optional(z.nullable(z.custom<NonNullable<SessionTurnV1['lastRuntimeIssue']>, unknown>())),
    transcriptAnchors: z.optional(z.custom<NonNullable<SessionTurnV1['transcriptAnchors']>, NonNullable<StoredTurnInput['transcriptAnchors']>>()),
})), { decode: storedTurnCodec.transform, encode: value => value });
const admittedTurnsProjection = z.readonly(z.safeExtend(SessionTurnsProjectionV1Schema.def.innerType, {
    turns: z.readonly(z.array(admittedTurn)),
}));

/** Each demanded kind reads one admitted set; projection preserves per-id outcomes. */
export function registerSessionReadBatchRoute(app: Fastify) {
    registerSessionWorkTimelineRoute(app);
    app.post<{ Body: SessionReadBatchRequestV1; Reply: SessionReadBatchResponseV1 | Buffer | { error: string };
        Querystring: { initialTranscript?: unknown; projection?: unknown } }>('/v2/sessions/read-batch', {
        preHandler: app.authenticate,
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, 'session.detail'),
            restrictedCredentialBinding: { scope: 'session_managed_subtree', session: 'body.underSessionId' },
        },
        schema: { body: SessionReadBatchRequestV1Schema, response: { 200: SessionReadBatchResponseV1Schema } },
    }, async (request, reply) => {
        const authentication = readSessionAccessAuthenticationFromRequest(request);
        const { allowedActions } = request.body;
        if (allowedActions !== undefined) {
            reply.header('Cache-Control', 'no-store');
            if (!isVerifiedPresentPersonRequest(request) || request.apiTokenPrincipal || authentication.contentDisclosureSessionId) {
                return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
            }
            try {
                const page = await readSessionAllowedActionPage({
                    accountId: request.userId, authentication, sessionIds: request.body.sessionIds, ...allowedActions,
                });
                return reply.send({ results: [], allowedActions: page });
            } catch (error) {
                // Stored bodies and selection parameters never belong in the error report.
                return reply.code(503).send({ error: readDatabaseErrorCode(error) ?? 'session_read_unavailable' });
            }
        }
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
        const wantsTurns = request.body.includeSnapshot && request.body.includeTurns !== false;
        // Older Homes ignore this representation preference and return the ordinary snapshot.
        const includeInitialTranscript = wantsTurns && request.query.initialTranscript === 'main'
            && !request.body.includeMessages && request.body.underSessionId === undefined
            && authentication.authority === 'present_user' && !authentication.contentDisclosureSessionId
            && !request.apiTokenPrincipal && !request.externalActionExecutionAuthorized;
        const scopedTurns = wantsTurns && (includeInitialTranscript || request.body.turnIds !== undefined);
        const sharedTurnResults = wantsTurns && !scopedTurns
            ? new Map<string, PromiseSettledResult<SessionTurnsReadResponse>>() : undefined;
        const includeQuestionCorrections = request.query.projection === SESSION_READ_BATCH_DECISION_HISTORY_PROJECTION
            && request.body.includeSnapshot && request.body.includeTurns === false
            && !request.body.includeMessages && request.body.underSessionId === undefined
            && authentication.authority === 'present_user' && !authentication.contentDisclosureSessionId
            && !request.apiTokenPrincipal && !request.externalActionExecutionAuthorized;
        const detailInput = {
            userId: request.userId, sessionIds: request.body.sessionIds, authentication,
            accessProjectionVersion: request.body.accessProjectionVersion, storedContentCompatibility,
            underSessionId: request.body.underSessionId,
            runtimeSnapshot: request.query.projection === SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION,
            ownerMetadataOnly,
        };
        const fast = request.body.includeSnapshot && !request.body.includeMessages && !includeInitialTranscript && !includeQuestionCorrections && !scopedTurns
            ? await readComponent(() => tryReadSessionBatchPostgresSingleStatement({
                ...detailInput, includeTurns: sharedTurnResults !== undefined,
            }))
            : null;
        const captured = fast ?? (request.body.sessionIds.length ? await readComponent(() => inReadSnapshot(async tx => {
            const transcriptAccess = request.body.includeSnapshot && (request.body.includeMessages || includeInitialTranscript || includeQuestionCorrections || scopedTurns)
                ? new Map<string, SessionTranscriptAccessWitness>() : undefined;
            const details = request.body.includeSnapshot ? await readComponent(() => readSessionDetails({
                ...detailInput,
                includePrivateRuleProjection: false,
                ...(sharedTurnResults ? { turnResults: sharedTurnResults } : {}),
            }, { tx, transcriptAccess })) : undefined;
            const initialTranscriptIds = includeInitialTranscript && details && !('status' in details)
                ? [...details].flatMap(([id, result]) => result.status === 'fulfilled' && result.value.status === 200
                    && transcriptAccess?.get(id) ? [id] : [])
                : [];
            const messageResults = request.body.includeMessages || initialTranscriptIds.length > 0
                ? await readComponent(() => readSessionMessagePages({
                    userId: request.userId,
                    sessionIds: includeInitialTranscript ? initialTranscriptIds : request.body.sessionIds,
                    authentication,
                    ...(includeInitialTranscript ? { scope: 'main' as const } : { previewRequest: request }),
                    latestMessageOnly: request.body.latestMessageOnly,
                    messageAfterSeqBySessionId: request.body.messageAfterSeqs === undefined ? undefined
                        : new Map(request.body.sessionIds.map((id, index) => [id, request.body.messageAfterSeqs![index]!])),
                }, { tx, transcriptAccess })) : undefined;
            const turnResults = scopedTurns
                ? (details && 'status' in details
                    ? details
                    : await readComponent(async () => {
                        const rows = new Map<string, NonNullable<SessionTranscriptAccessWitness>['row']>();
                        const decisions = new Map<string, NonNullable<SessionTranscriptAccessWitness>['decision']>();
                        if (transcriptAccess) {
                            for (const [id, witness] of transcriptAccess) {
                                if (!witness) continue;
                                rows.set(id, witness.row);
                                decisions.set(id, witness.decision);
                            }
                        }
                        const seqRangeBySessionId = includeInitialTranscript ? new Map<string, SessionTurnsSeqRange>() : undefined;
                        if (seqRangeBySessionId && messageResults && !('status' in messageResults)) {
                            for (const [id, pageResult] of messageResults) {
                                if (pageResult.status !== 'fulfilled' || pageResult.value.status !== 200) continue;
                                const messages = pageResult.value.body.messages;
                                if (messages.length === 0) continue;
                                let minSeq = messages[0]!.seq;
                                let maxSeq = messages[0]!.seq;
                                for (let i = 1; i < messages.length; i++) {
                                    const seq = messages[i]!.seq;
                                    if (seq < minSeq) minSeq = seq;
                                    if (seq > maxSeq) maxSeq = seq;
                                }
                                seqRangeBySessionId.set(id, { minSeq, maxSeq });
                            }
                        }
                        const turnSessionIds = [...new Set(request.body.sessionIds)].filter(id => {
                            if (!details || 'status' in details) return true;
                            const detail = details.get(id);
                            return detail?.status === 'fulfilled' && detail.value.status === 200;
                        });
                        return await readSessionTurnsForRowsInTx(tx, {
                            userId: request.userId,
                            authentication,
                            sessionIds: turnSessionIds,
                            rows,
                            decisions,
                            ...(seqRangeBySessionId ? { seqRangeBySessionId } : { includeActiveLatestTurn: true }),
                            ...(request.body.turnIds ? { turnIds: request.body.turnIds } : {}),
                        });
                    }))
                : (sharedTurnResults && details && 'status' in details ? details : sharedTurnResults);
            // Only admitted Account details yield private Follow rule facts.
            const admittedIds = details && !('status' in details) ? [...details].flatMap(([id, detail]) =>
                detail.status === 'fulfilled' && detail.value.status === 200 && detail.value.body.session.viewer ? [id] : []) : [];
            const ruleProjection = admittedIds.length ? await readComponent(async () => {
                const ruleRows = await readAccountFollowRuleProjectionRowsInTx(tx, { accountId: request.userId, authentication });
                return { receiverCounts: projectAccountFollowRuleReceiverCounts(ruleRows),
                    defaultFollowPreferences: readAccountDefaultFollowPreferences(ruleRows),
                    boundaries: await loadSessionRuleReadBoundariesInTx(tx, { accountId: request.userId, authentication,
                        sessionIds: admittedIds, ruleRows }) };
            }) : undefined;
            const correctionSessions = includeQuestionCorrections && details && !('status' in details)
                ? [...details].flatMap(([id, result]) => {
                    const witness = transcriptAccess?.get(id);
                    return result.status === 'fulfilled' && result.value.status === 200
                        && witness?.decision.status === 'allowed' && witness.decision.access.level === 'owner'
                        ? [witness.row] : [];
                }) : [];
            const corrections = correctionSessions.length
                ? await readComponent(() => readCommittedQuestionCorrectionInputsInTx(tx, correctionSessions)) : undefined;
            return { details, turnResults, messageResults, ruleProjection, corrections };
        })) : undefined);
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
                        const body = projectSessionTurnWaitingCompatibility(turns.body, storedContentCompatibility);
                        if (turns.status === 200 && body === turns.body) {
                            return { status: 200 as const, body: admittedTurnsProjection.parse(turns.body) };
                        }
                        return SessionReadBatchTurnsV1Schema.parse({ ...turns, body });
                    });
                }
            }
            const corrections = components && 'corrections' in components ? components.corrections : undefined;
            if (result.detail?.status === 200 && corrections && !('status' in corrections)) {
                result.questionCorrections = corrections.get(sessionId);
            }
            const messageResults = components && 'messageResults' in components ? components.messageResults : undefined;
            const initialTranscript = includeInitialTranscript && result.detail?.status === 200
                && messageResults && ('status' in messageResults || messageResults.has(sessionId));
            if (request.body.includeMessages || initialTranscript) {
                result.messages = await readComponent(async () => {
                    const messages = componentFor(messageResults ?? snapshotFailure, sessionId);
                    const body = projectSessionTurnWaitingCompatibility(messages.body, storedContentCompatibility);
                    if (messages.status === 200 && body === messages.body) {
                        return { status: 200 as const, body: admittedMessagesPageResponse.parse(messages.body) };
                    }
                    return SessionReadBatchMessagesV1Schema.parse({ ...messages, body });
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
                        ...row.session, viewer: { ...projectDefaultFollowRelevance(row.viewer, 'defaultFollowPreferences' in ruleProjection
                            ? ruleProjection.defaultFollowPreferences : undefined), ...(ruleReadStates.length ? { ruleReadStates } : {}) },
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
