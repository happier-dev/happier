import type { Prisma } from '@prisma/client';
import { deriveSessionFollowOriginalOccurrenceKeyV1, isRunFollowOriginalV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { deriveSessionMessageReplyReturnLocalIdV1, SessionMessageReplyProgressV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import type { SessionWorkTimelinePageV1 } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { readSessionTranscriptRowsInTx, sessionTranscriptReadDenial } from '@/app/session/access/readSessionTranscriptRows';
import { readStoredSessionInputAdmissionReceipt } from '@/app/session/messages/storedSessionInputAdmissionReceipt';
import { buildSessionMessagesPublicationWhere, resolveSessionTranscriptPublicationCeiling } from '@/app/session/sessionTranscriptPublicationPolicy';
import { readWorkflowRunTimelineReturns } from '@/app/workflows/readWorkflowRunTimelineReturns';
import { TEAM_CREDENTIAL_ONLY_USAGE_SOURCES } from '@/app/usage/usageSourceClassifier';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readSessionTurnsForRowsInTx } from './readSessionTurns';

const memberSelect = { id: true, originSessionId: true, createdAt: true, archivedAt: true } as const;
const messageSelect = {
    id: true, sessionId: true, seq: true, createdAt: true, inputAdmissionReceipt: true,
    acceptedFollowOriginalKey: true, localId: true, autonomousExchangeCause: true,
} as const;
const replySelect = { ...messageSelect, replyProgress: true } as const;
const sessionTranscript = { targetExecutionRunId: null, sidechainId: null } as const;

/** Group siblings by birth parent at each depth. Current managers never participate. */
async function readBirthNeighborhood(tx: Tx, leadId: string) {
    const lead = await tx.session.findUniqueOrThrow({ where: { id: leadId }, select: memberSelect });
    const members = new Map([[leadId, lead]]);
    let parents = [leadId];
    while (parents.length > 0) {
        const children: string[] = [];
        for (const chunk of portableQueryChunks({ values: parents, bindingsPerValue: 1, fixedBindings: 0 })) {
            const rows = await tx.session.findMany({ where: { originSessionId: { in: [...chunk] } }, select: memberSelect });
            for (const row of rows) {
                if (members.has(row.id)) continue;
                members.set(row.id, row);
                children.push(row.id);
            }
        }
        parents = children;
    }
    return members;
}

function messageLocator(message: { id: string; sessionId: string; seq: number }) {
    return { sessionId: message.sessionId, messageId: message.id, seq: message.seq };
}

type TimelineInput = Readonly<{
    accountId: string;
    authentication: SessionAccessAuthentication;
    leadId: string;
    limit: number;
    after?: string;
}>;

async function readTimelineTurns(tx: Tx, input: Parameters<typeof readSessionTurnsForRowsInTx>[1]) {
    const turns = new Map<string, readonly SessionTurnV1[]>();
    for (const [id, result] of await readSessionTurnsForRowsInTx(tx, { ...input, includeTurnNumbers: false })) {
        if (result.status === 'rejected') throw result.reason;
        if (result.value.status === 200) turns.set(id, result.value.body.turns);
    }
    return turns;
}

function timelineTurn(turn: SessionTurnV1): SessionWorkTimelinePageV1['members'][number]['turns'][number] {
    const issue = turn.lastRuntimeIssue;
    return {
        turnId: turn.turnId, agentId: turn.agentId ?? null, initiator: turn.initiator ?? null,
        status: turn.status, startedAt: turn.startedAt, endedAt: turn.terminalAt ?? null,
        ...(issue ? { lastRuntimeIssue: {
            source: issue.source, occurredAt: issue.occurredAt,
            ...(issue.code === 'usage_limit' || issue.code === SESSION_HOST_LOST_TURN_ISSUE_CODE ? { code: issue.code } : {}),
        } } : {}),
    };
}

export async function readSessionWorkTimeline(input: TimelineInput) {
    return inReadSnapshot(async tx => {
        const lead = await readSessionTranscriptRowsInTx(tx, { ...input, sessionIds: [input.leadId] });
        const leadDecision = lead.decisions.get(input.leadId);
        if (leadDecision?.status !== 'allowed') return sessionTranscriptReadDenial(leadDecision);

        const birth = await readBirthNeighborhood(tx, input.leadId);
        const access = await readSessionTranscriptRowsInTx(tx, {
            ...input, sessionIds: [...birth.keys()].filter(id => id !== input.leadId),
        });
        for (const [id, row] of lead.rows) access.rows.set(id, row);
        const decisions = new Map([...access.decisions, ...lead.decisions]);
        const allowed = (id: string) => decisions.get(id)?.status === 'allowed';
        const birthIds = [...birth.keys()].filter(allowed);
        const after = input.after;
        const isAfter = (id: string) => after === undefined || id > after;
        // Outside participants can move an otherwise eligible birth member to a later page.
        const possibleBirthPage = new Set(birthIds.filter(isAfter).sort().slice(0, input.limit));
        const incoming = [];
        const replies = new Map<string, Prisma.SessionMessageGetPayload<{ select: typeof replySelect }>>();
        for (const chunk of portableQueryChunks({ values: birthIds, bindingsPerValue: 2, fixedBindings: 1 })) {
            const publicationRows = chunk.map(id => access.rows.get(id)!);
            incoming.push(...await tx.sessionMessage.findMany({
                where: { ...sessionTranscript, ...buildSessionMessagesPublicationWhere(publicationRows), acceptedFollowOriginalKey: { not: null } },
                select: messageSelect,
            }));
        }
        for (const chunk of portableQueryChunks({ values: birthIds, bindingsPerValue: 2, fixedBindings: 1 })) {
            const rows = await tx.sessionMessage.findMany({
                where: { ...sessionTranscript, replyDisposition: 'returned', OR: [
                    { sessionId: { in: [...chunk] } },
                    { replySourceSessionId: { in: [...chunk] } },
                ] },
                select: replySelect,
            });
            for (const row of rows) replies.set(row.id, row);
        }
        const arrivals = incoming.flatMap(message => {
            const follow = readStoredSessionInputAdmissionReceipt(message.inputAdmissionReceipt)?.followDeliveryV1;
            // That a person wrote to a helper isn't something the helper told: `personInputs` says it.
            const kind = follow && 'event' in follow ? follow.event.kind : undefined;
            if (!follow || kind === 'person_wrote' || isRunFollowOriginalV1(follow.original)
                || deriveSessionFollowOriginalOccurrenceKeyV1(follow.original) !== message.acceptedFollowOriginalKey) return [];
            const notice = kind === 'helper_quiet' || kind === 'failed_or_stopped' ? kind : undefined;
            const messageKind = kind === 'update_posted' ? 'report' as const
                : 'requestEvents' in follow && follow.requestEvents.some(({ event }) => event.type === 'decision') ? 'ask' as const
                    : undefined;
            return [{ message, original: follow.original, notice, messageKind }];
        });
        const returns = [...replies.values()].flatMap(message => {
            const progress = SessionMessageReplyProgressV1Schema.safeParse(message.replyProgress);
            if (!message.localId || !progress.success || progress.data.disposition !== 'returned' || progress.data.discussion
                || !progress.data.outcome || !('result' in progress.data.outcome)) return [];
            const { acceptedTurnId, humanOrigin, sourceSession, returnedInputLocalId, outcome } = progress.data;
            const destination = humanOrigin?.sessionId ?? sourceSession?.sourceSessionId;
            if (!destination || outcome.result.sessionId !== message.sessionId
                || !returnedInputLocalId || returnedInputLocalId !== deriveSessionMessageReplyReturnLocalIdV1({
                    sessionId: message.sessionId, localId: message.localId, acceptedTurnId,
                })) return [];
            return [{ original: message, destination, localId: returnedInputLocalId, resultId: outcome.result.messageId,
                ...(outcome.kind === 'answer' ? { messageKind: 'answer' as const } : {}) }];
        });
        const workflowReturns = await readWorkflowRunTimelineReturns(tx, input.accountId, [...possibleBirthPage]);
        const observedIds = [...new Set([
            ...arrivals.map(arrival => arrival.original.sourceSessionId),
            ...returns.flatMap(row => [row.original.sessionId, row.destination]),
            ...workflowReturns.map(row => row.recipient_id),
        ])].filter(id => !birth.has(id));
        if (observedIds.length) {
            const observed = await readSessionTranscriptRowsInTx(tx, { ...input, sessionIds: observedIds });
            for (const [id, row] of observed.rows) access.rows.set(id, row);
            for (const [id, decision] of observed.decisions) decisions.set(id, decision);
        }

        const turnAccess = { userId: input.accountId, authentication: input.authentication, rows: access.rows, decisions };
        // An exchange within the birth neighborhood cannot add membership. An exchange
        // with an outside participant can, even when its delivery falls on another page.
        const pageOrMembershipArrivals = arrivals.filter(({ message, original }) =>
            possibleBirthPage.has(message.sessionId) || !birth.has(original.sourceSessionId));
        const exactTurns = pageOrMembershipArrivals.flatMap(({ original }) => 'sourceTurn' in original && allowed(original.sourceSessionId)
            ? [{ sessionId: original.sourceSessionId, turnId: original.sourceTurn.id }] : []);
        const sourceTurns = await readTimelineTurns(tx, {
            ...turnAccess, sessionIds: [...new Set(exactTurns.map(turn => turn.sessionId))], exactTurns,
        });
        const exchangesByRecipient = new Map<string, SessionWorkTimelinePageV1['exchanges']>();
        const observed = new Set<string>();
        for (const { message, original, notice, messageKind } of pageOrMembershipArrivals.sort((left, right) =>
            left.message.createdAt.getTime() - right.message.createdAt.getTime() || left.message.seq - right.message.seq)) {
            const sourceId = original.sourceSessionId;
            const exchange: SessionWorkTimelinePageV1['exchanges'][number] = {
                kind: 'delivered', senderSessionId: sourceId, recipient: messageLocator(message),
                observedAt: message.createdAt.getTime(), returned: false,
                ...(notice ? { notice } : {}),
                ...(messageKind ? { messageKind } : {}),
            };
            const source = access.rows.get(sourceId);
            if (source && allowed(sourceId)) {
                const ceiling = resolveSessionTranscriptPublicationCeiling(source);
                const visible = 'sourceTurn' in original
                    ? sourceTurns.get(sourceId)?.some(turn => turn.turnId === original.sourceTurn.id)
                    : 'sourceMessage' in original ? ceiling === null || original.sourceMessage.seq <= ceiling
                        : ceiling === null;
                if (!visible) continue;
                observed.add(sourceId);
            }
            const group = exchangesByRecipient.get(message.sessionId) ?? [];
            group.push(allowed(sourceId) ? exchange : { kind: 'withheld', sessionId: message.sessionId });
            exchangesByRecipient.set(message.sessionId, group);
        }
        const byDestination = new Map<string, typeof returns[number]>();
        const pairKey = (sessionId: string, localId: string) => JSON.stringify([sessionId, localId]);
        const projectedReturns: { anchor: string; event: SessionWorkTimelinePageV1['exchanges'][number] }[] = [];
        for (const row of returns) {
            byDestination.set(pairKey(row.destination, row.localId), row);
        }
        const pageOrMembershipReturns = returns.filter(({ original, destination }) =>
            possibleBirthPage.has(destination) || !birth.has(destination) || !birth.has(original.sessionId));
        for (const chunk of portableQueryChunks({ values: pageOrMembershipReturns, bindingsPerValue: 4, fixedBindings: 0 })) {
            const exact = chunk.flatMap(row => allowed(row.destination) ? [{
                sessionId: row.destination, localId: row.localId,
                ...buildSessionMessagesPublicationWhere([access.rows.get(row.destination)!]),
            }] : []);
            if (!exact.length) continue;
            const delivered = await tx.sessionMessage.findMany({ where: { ...sessionTranscript, OR: exact }, select: messageSelect });
            const results = await tx.sessionMessage.findMany({
                where: { ...sessionTranscript, OR: chunk.flatMap(row => allowed(row.original.sessionId) ? [{
                    id: row.resultId, ...buildSessionMessagesPublicationWhere([access.rows.get(row.original.sessionId)!]),
                }] : []) },
                select: { id: true },
            });
            const visibleResults = new Set(results.map(row => row.id));
            for (const delivery of delivered) {
                if (!delivery.localId || delivery.autonomousExchangeCause !== 'returned_answer'
                    || readStoredSessionInputAdmissionReceipt(delivery.inputAdmissionReceipt)?.issuer !== 'authenticatedMachine') continue;
                const row = byDestination.get(pairKey(delivery.sessionId, delivery.localId))!;
                const sourceId = row.original.sessionId;
                if (!allowed(sourceId)) {
                    projectedReturns.push({ anchor: delivery.sessionId, event: { kind: 'withheld', sessionId: delivery.sessionId } });
                    continue;
                }
                const ceiling = resolveSessionTranscriptPublicationCeiling(access.rows.get(sourceId)!);
                if ((ceiling !== null && row.original.seq > ceiling) || !visibleResults.has(row.resultId)) continue;
                observed.add(sourceId);
                observed.add(delivery.sessionId);
                projectedReturns.push({ anchor: delivery.sessionId, event: {
                    kind: 'delivered', senderSessionId: sourceId, recipient: messageLocator(delivery),
                    observedAt: delivery.createdAt.getTime(), returned: true,
                    ...(row.messageKind ? { messageKind: row.messageKind } : {}),
                } });
            }
        }

        const memberIds = [...new Set([...birthIds, ...observed])].sort().filter(isAfter);
        const pageIds = memberIds.slice(0, input.limit);
        const turnsBySession = await readTimelineTurns(tx, { ...turnAccess, sessionIds: pageIds });
        const pageRowIds = new Set(pageIds);
        const bySessionModel = new Map<string, SessionWorkTimelinePageV1['members'][number]['models']>();
        const personInputs: SessionWorkTimelinePageV1['personInputs'] = [];
        for (const chunk of portableQueryChunks({ values: pageIds, bindingsPerValue: 2, fixedBindings: 6 })) {
            const [usage, people] = await Promise.all([
                tx.usageEvent.findMany({
                    where: { accountId: input.accountId, sessionId: { in: [...chunk] }, executionRunId: null,
                        turnId: { not: null }, modelId: { not: null }, scope: 'turn_delta', isCumulative: false,
                        source: { notIn: [...TEAM_CREDENTIAL_ONLY_USAGE_SOURCES] } },
                    select: { sessionId: true, turnId: true, modelId: true, agentId: true, observedAt: true },
                    orderBy: [{ observedAt: 'asc' }, { id: 'asc' }],
                }),
                tx.sessionMessage.findMany({
                    where: { ...sessionTranscript, ...buildSessionMessagesPublicationWhere(chunk.map(id => access.rows.get(id)!)),
                        acceptedTurnId: { not: null }, messageRole: 'user' },
                    select: messageSelect,
                    orderBy: [{ createdAt: 'asc' }, { sessionId: 'asc' }, { seq: 'asc' }],
                }),
            ]);
            for (const row of usage) {
                if (!row.sessionId || !row.modelId || !turnsBySession.get(row.sessionId)?.some(turn => turn.turnId === row.turnId)) continue;
                const models = bySessionModel.get(row.sessionId) ?? [];
                models.push({ modelId: row.modelId, agentId: row.agentId, observedAt: row.observedAt.getTime() });
                bySessionModel.set(row.sessionId, models);
            }
            for (const message of people) {
                const receipt = readStoredSessionInputAdmissionReceipt(message.inputAdmissionReceipt);
                if (!receipt || !('verifiedPresentUser' in receipt) || !receipt.verifiedPresentUser) continue;
                personInputs.push({ locator: messageLocator(message), at: message.createdAt.getTime() });
            }
        }

        const observedRows = new Map<string, Prisma.SessionGetPayload<{ select: typeof memberSelect }>>();
        const externalPage = pageIds.filter(id => !birth.has(id));
        if (externalPage.length) {
            for (const member of await tx.session.findMany({ where: { id: { in: externalPage } }, select: memberSelect })) observedRows.set(member.id, member);
        }
        const body: SessionWorkTimelinePageV1 = {
            nextCursor: memberIds.length > input.limit ? pageIds.at(-1)! : null,
            members: pageIds.map(sessionId => {
                const member = (birth.get(sessionId) ?? observedRows.get(sessionId))!;
                return {
                    sessionId,
                    starterSessionId: member.originSessionId && allowed(member.originSessionId) ? member.originSessionId : null,
                    startedAt: member.createdAt.getTime(),
                    endedAt: member.archivedAt?.getTime() ?? null,
                    turns: (turnsBySession.get(sessionId) ?? []).map(timelineTurn),
                    models: bySessionModel.get(sessionId) ?? [],
                };
            }),
            exchanges: [...[...exchangesByRecipient].filter(([recipient]) => pageRowIds.has(recipient)).flatMap(([, exchanges]) => exchanges),
                ...projectedReturns.filter(({ anchor }) => pageRowIds.has(anchor)).map(({ event }) => event)],
            workflowReturns: workflowReturns.flatMap(row => {
                if (!pageRowIds.has(row.starter_id) || !allowed(row.recipient_id)) return [];
                const ceiling = resolveSessionTranscriptPublicationCeiling(access.rows.get(row.recipient_id)!);
                if (ceiling !== null && row.seq > ceiling) return [];
                return [{
                    runId: row.run_id, starterSessionId: row.starter_id, startedAt: new Date(row.started_at).getTime(),
                    recipientSessionId: row.recipient_id, observedAt: new Date(row.observed_at).getTime(),
                }];
            }),
            personInputs,
        };
        return { status: 200 as const, body };
    });
}
