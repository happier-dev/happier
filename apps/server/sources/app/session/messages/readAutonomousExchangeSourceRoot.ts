import type { SessionTurnAuthorityInputV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { getResolvedLazyDefinitionValue } from '@happier-dev/protocol/lazyZodSchema';
import type { SessionInputAdmissionReceiptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { isFromAnotherPersonV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { AutonomousExchangeRootV1 } from '@happier-dev/protocol/sessions/messages/autonomousExchangeV1';
import { deriveDiscussionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { DiscussionMessageAddressingV1Schema } from '@happier-dev/protocol/discussions/references';
import { SessionMessageReplyProgressV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { readStoredSessionInputAdmissionReceipt, readVerifiedSessionInputActorAccountId } from './sessionInputAdmission';

let resolvedStoredAddressingSchema: typeof DiscussionMessageAddressingV1Schema | null = null;
function getStoredAddressingSchema(): typeof DiscussionMessageAddressingV1Schema {
    if (resolvedStoredAddressingSchema === null) {
        const stored = createStoredReadSchema(DiscussionMessageAddressingV1Schema);
        void stored._zod;
        resolvedStoredAddressingSchema = getResolvedLazyDefinitionValue(
            stored,
        ) as typeof DiscussionMessageAddressingV1Schema;
    }
    return resolvedStoredAddressingSchema;
}

let resolvedStoredReplyProgressSchema: typeof SessionMessageReplyProgressV1Schema | null = null;
function getStoredReplyProgressSchema(): typeof SessionMessageReplyProgressV1Schema {
    if (resolvedStoredReplyProgressSchema === null) {
        resolvedStoredReplyProgressSchema = createStoredReadSchema(SessionMessageReplyProgressV1Schema) as typeof SessionMessageReplyProgressV1Schema;
    }
    return resolvedStoredReplyProgressSchema;
}

const LATEST_PERSON_SCAN_PAGE_SIZE = 32;

export const AUTONOMOUS_EXCHANGE_SOURCE_INPUT_SELECT = {
    localId: true,
    acceptedTurnId: true,
    acceptedTurnKind: true,
    targetExecutionRunId: true,
    inputAdmissionReceipt: true,
    turnStartWitnessId: true,
    autonomousExchangeRootSessionId: true,
    autonomousExchangeRootLocalId: true,
} as const;

type SourceInput = Readonly<{
    localId: string | null;
    acceptedTurnId: string | null;
    acceptedTurnKind?: string | null;
    targetExecutionRunId: string | null;
    inputAdmissionReceipt: unknown;
    turnStartWitnessId: string | null;
    replyProgress?: unknown;
    autonomousExchangeRootSessionId: string | null;
    autonomousExchangeRootLocalId: string | null;
}>;

export type AutonomousExchangeRoot = AutonomousExchangeRootV1;

export function readAutonomousExchangeRootReceiptForAccount(value: unknown, accountId: string, sessionId: string): SessionInputAdmissionReceiptV1 | null {
    const receipt = readStoredSessionInputAdmissionReceipt(value);
    return receipt && (receipt.issuer === 'authenticatedAccount'
        ? receipt.actorAccountId === accountId
        : receipt.admittedTarget?.accountId === accountId && receipt.admittedTarget.sessionId === sessionId)
        ? receipt : null;
}

/** A receiving Account controls its own admitted root, never a foreign actor. */
export function isAutonomousExchangeRootReceiptForAccount(value: unknown, accountId: string, sessionId: string): boolean {
    return readAutonomousExchangeRootReceiptForAccount(value, accountId, sessionId) !== null;
}

/**
 * A Workflow step's input is its own cause, also when its result goes to a Discussion. Only the input that delivers a
 * Discussion question, which admission holds to its derived id, takes its cause from that question.
 */
export function isDirectAutonomousExchangeRootReceipt(receipt: SessionInputAdmissionReceiptV1 | null, localId: string | null): boolean {
    return receipt !== null && !receipt.followDeliveryV1 && !receipt.followSources && !receipt.followRelations
        && (receipt.issuer === 'authenticatedAccount' || !receipt.discussionAddressing
            || localId !== deriveDiscussionFollowInputLocalIdV1(receipt.discussionAddressing));
}

/** A person-message wake can run before the source's provider acceptance arrives. */
export async function readCommittedPersonFollowRootInTx(tx: Tx, input: Readonly<{
    accountId: string; sourceSessionId: string; sourceMessage: { localId: string; seq: number };
}>): Promise<AutonomousExchangeRoot | undefined> {
    const { accountId, sourceSessionId, sourceMessage } = input;
    const message = await tx.sessionMessage.findUnique({
        where: { sessionId_localId: { sessionId: sourceSessionId, localId: sourceMessage.localId },
            seq: sourceMessage.seq, session: { accountId }, messageRole: 'user',
            sidechainId: null, targetExecutionRunId: null, autonomousExchangeCause: null },
        select: { inputAdmissionReceipt: true },
    });
    const receipt = readAutonomousExchangeRootReceiptForAccount(message?.inputAdmissionReceipt, accountId, sourceSessionId);
    if (isDirectAutonomousExchangeRootReceipt(receipt, sourceMessage.localId)) return { sessionId: sourceSessionId, localId: sourceMessage.localId };
}

async function readForeignRootSessionIdsInTx(tx: Tx, accountId: string, sessionIds: readonly string[]): Promise<ReadonlySet<string>> {
    const foreign = new Set<string>();
    for (const chunk of portableQueryChunks({ values: sessionIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const sessions = await tx.session.findMany({
            where: { id: { in: [...chunk] }, accountId: { not: accountId } },
            select: { id: true },
        });
        for (const session of sessions) foreign.add(session.id);
    }
    return foreign;
}

/** Foreign causes join the receiver's current local input/root, not the sender's private lineage. */
export async function readReceiverAutonomousExchangeRootInTx(tx: Tx, input: Readonly<{
    accountId: string; sessionId: string; targetExecutionRunId?: string | null; selection?: 'latest_person';
}>): Promise<AutonomousExchangeRoot | null> {
    if (input.selection === 'latest_person') {
        // Run wakes belong to the receiving person's exchange, not the root
        // inherited by a later agent input. Follow notices are not person input.
        let beforeSeq: number | undefined;
        while (true) {
            const candidates = await tx.sessionMessage.findMany({
                where: { sessionId: input.sessionId, targetExecutionRunId: null, sidechainId: null,
                    OR: [{ authorAccountId: input.accountId }, { authorAccountId: null }],
                    messageRole: 'user', localId: { not: null }, autonomousExchangeCause: null,
                    ...(beforeSeq === undefined ? {} : { seq: { lt: beforeSeq } }) },
                orderBy: { seq: 'desc' },
                take: LATEST_PERSON_SCAN_PAGE_SIZE,
                select: { seq: true, localId: true, inputAdmissionReceipt: true },
            });
            if (candidates.length === 0) return null;
            for (const candidate of candidates) {
                const receipt = readAutonomousExchangeRootReceiptForAccount(candidate.inputAdmissionReceipt, input.accountId, input.sessionId);
                if (candidate.localId && readVerifiedSessionInputActorAccountId(receipt) === input.accountId
                    && isDirectAutonomousExchangeRootReceipt(receipt, candidate.localId)) {
                    return { sessionId: input.sessionId, localId: candidate.localId };
                }
            }
            if (candidates.length < LATEST_PERSON_SCAN_PAGE_SIZE) return null;
            beforeSeq = candidates[candidates.length - 1]!.seq;
        }
    }
    const current = await tx.sessionMessage.findFirst({
        where: { sessionId: input.sessionId, targetExecutionRunId: input.targetExecutionRunId ?? null,
            messageRole: 'user', localId: { not: null } },
        orderBy: { seq: 'desc' },
        select: { localId: true, inputAdmissionReceipt: true,
            autonomousExchangeRootSessionId: true, autonomousExchangeRootLocalId: true },
    });
    if (!current) return null;
    if (current.autonomousExchangeRootSessionId && current.autonomousExchangeRootLocalId) {
        if (current.autonomousExchangeRootSessionId !== input.sessionId
            && (await readForeignRootSessionIdsInTx(tx, input.accountId, [current.autonomousExchangeRootSessionId])).size > 0) {
            return null;
        }
        return { sessionId: current.autonomousExchangeRootSessionId, localId: current.autonomousExchangeRootLocalId };
    }
    return current.localId && isAutonomousExchangeRootReceiptForAccount(current.inputAdmissionReceipt, input.accountId, input.sessionId)
        ? { sessionId: input.sessionId, localId: current.localId } : null;
}

/**
 * A turn the host started, for a finished Run's update or a refused start, never gets an accepted input. Neither does
 * a Workflow step that continues its own Session. Such a turn continues the exchange of its Session's latest input.
 * A Session that never started has none: its notice belongs to the receiver's exchange. When neither Session has one,
 * as after text typed only in a terminal, the message being sent begins the exchange.
 */
export async function readInputlessTurnExchangeRootInTx(tx: Tx, input: Readonly<{
    accountId: string; sourceSessionId: string; turnInitiator: string | undefined; receiverSessionId: string;
    receiverExecutionRunId?: string | null; sentLocalId?: string;
}>): Promise<AutonomousExchangeRoot | null> {
    if (input.turnInitiator !== 'host' && input.turnInitiator !== 'workflow') return null;
    return await readReceiverAutonomousExchangeRootInTx(tx, { accountId: input.accountId, sessionId: input.sourceSessionId })
        ?? await readReceiverAutonomousExchangeRootInTx(tx, {
            accountId: input.accountId, sessionId: input.receiverSessionId, targetExecutionRunId: input.receiverExecutionRunId,
        })
        ?? (input.sentLocalId ? { sessionId: input.receiverSessionId, localId: input.sentLocalId } : null);
}

/** Whether another person, whom the owner lets steer this Session, wrote the input themselves. */
function isColleagueInput(value: unknown, accountId: string): boolean {
    const receipt = readStoredSessionInputAdmissionReceipt(value);
    return receipt?.issuer === 'authenticatedAccount' && receipt.actorAccountId !== accountId;
}

/** Whether another person is behind an input they didn't write: through a Discussion, a Workflow, or a Session that worked for them. */
function isAskedForByColleague(
    row: Readonly<{ inputAdmissionReceipt: unknown; replyProgress?: unknown }>,
    accountId: string,
    receipt = readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt),
): boolean {
    if (receipt?.followSetByAnotherPerson || receipt?.sentByEmbedVisitor) return true;
    return row.replyProgress != null
        && isFromAnotherPersonV1(getStoredReplyProgressSchema().safeParse(row.replyProgress).data?.actionRequestAttributionV1, accountId);
}

function isInputByOrAskedForByColleague(
    row: Readonly<{ inputAdmissionReceipt: unknown; replyProgress: unknown }>,
    accountId: string,
): boolean {
    return isColleagueInput(row.inputAdmissionReceipt, accountId) || isAskedForByColleague(row, accountId);
}

/**
 * Whether another person wrote or asked for an input of the work that the Account's own Session reports: of this turn or, for an
 * update without a queued input, of anything it reports. Then the report isn't the owner's request alone.
 */
export async function isOwnWorkAskedByColleagueInTx(tx: Tx, input: OwnReportedWork & Readonly<{
    accountId: string; includeClaimedInputs?: boolean;
}>): Promise<boolean> {
    // Acceptance stamps the turn and removes the claimed row in one transaction. Read the queue first
    // so an acceptance between statements remains visible under Read Committed.
    const claimed = input.includeClaimedInputs ? await tx.sessionPendingMessage.findMany({
        where: { sessionId: input.sourceSessionId, session: { accountId: input.accountId },
            status: 'queued', deliveryState: 'delivering', targetExecutionRunId: input.targetExecutionRunId ?? null },
        select: { inputAdmissionReceipt: true, replyProgress: true },
    }) : undefined;
    const accepted = await readOwnWorkAskedByColleagueInTx(tx, { accountId: input.accountId, reports: [input] });
    return accepted.has(input) || (claimed?.some(row => isInputByOrAskedForByColleague(row, input.accountId)) ?? false);
}

/** The same question for one followed transcript message: who wrote it or, for what the Agent posted, who asked for its latest work. */
export async function isOwnMessageAskedByColleagueInTx(tx: Tx, input: Readonly<{
    accountId: string; sourceSessionId: string; sourceMessage: Readonly<{ localId: string; seq: number }>;
}>): Promise<boolean> {
    const { accountId, sourceSessionId, sourceMessage } = input;
    const message = await tx.sessionMessage.findUnique({
        where: { sessionId_localId: { sessionId: sourceSessionId, localId: sourceMessage.localId },
            seq: sourceMessage.seq, session: { accountId } },
        select: { messageRole: true, inputAdmissionReceipt: true, replyProgress: true },
    });
    if (!message) return false;
    // Home's receipt first: the role is what the sender's App named.
    if (isInputByOrAskedForByColleague(message, accountId)) return true;
    if (message.messageRole === 'user') return false;
    const latestInput = await tx.sessionMessage.findFirst({
        where: { sessionId: sourceSessionId, messageRole: 'user', sidechainId: null, targetExecutionRunId: null,
            acceptedTurnId: { not: null }, seq: { lt: sourceMessage.seq } },
        orderBy: { seq: 'desc' },
        select: { acceptedTurnId: true },
    });
    return latestInput?.acceptedTurnId != null
        && await isOwnWorkAskedByColleagueInTx(tx, { accountId, sourceSessionId, turnId: latestInput.acceptedTurnId });
}

type OwnReportedWork = Readonly<{
    sourceSessionId: string; turnId: string | undefined; targetExecutionRunId?: string | null; reported?: Readonly<{ afterSeq: number; throughSeq: number }>;
}>;

/** The reports, of many Sessions at once, that `isOwnWorkAskedByColleagueInTx` answers yes for. */
export async function readOwnWorkAskedByColleagueInTx<Report extends OwnReportedWork>(tx: Tx, input: Readonly<{
    accountId: string; reports: readonly Report[];
}>): Promise<ReadonlySet<Report>> {
    const asked = new Set<Report>();
    const reports = input.reports.filter(report => report.turnId || report.reported);
    for (const chunk of portableQueryChunks({ values: reports, bindingsPerValue: reports.some(report => report.targetExecutionRunId != null) ? 5 : 4, fixedBindings: 1 })) {
        const inputs = await tx.sessionMessage.findMany({
            where: { session: { accountId: input.accountId }, OR: chunk.map(({ sourceSessionId, turnId, reported, targetExecutionRunId }) => ({
                sessionId: sourceSessionId, targetExecutionRunId, OR: [
                    ...(turnId ? [{ acceptedTurnId: turnId }] : []),
                    ...(reported ? [{ acceptedTurnId: { not: null }, seq: { gt: reported.afterSeq, lte: reported.throughSeq } }] : []),
                ],
            })) },
            select: { sessionId: true, seq: true, acceptedTurnId: true, targetExecutionRunId: true, inputAdmissionReceipt: true, replyProgress: true },
        });
        const byColleague = inputs.filter(row => isInputByOrAskedForByColleague(row, input.accountId));
        for (const report of chunk) {
            const { sourceSessionId, turnId, reported, targetExecutionRunId } = report;
            if (byColleague.some(row => row.sessionId === sourceSessionId
                && (targetExecutionRunId === undefined || row.targetExecutionRunId === targetExecutionRunId) && (turnId !== undefined && row.acceptedTurnId === turnId
                || reported !== undefined && row.seq > reported.afterSeq && row.seq <= reported.throughSeq))) asked.add(report);
        }
    }
    return asked;
}

/**
 * The sole root decision for exact source inputs, including Follow batches. A colleague's input or a confirmed
 * foreign root can join the receiver's exchange when no root of this Account anchors the work.
 */
export async function readAutonomousExchangeSourceRoot(input: Readonly<{
    tx: Tx;
    sourceSessionId: string;
    actorAccountId: string;
    expectedTurnId?: string;
    sourceExecutionRunId?: string;
    unacceptedRunInput?: boolean;
    currentAuthorityInput?: SessionTurnAuthorityInputV1;
    preserveHumanReturnRoot?: boolean;
    sourceInputs: readonly SourceInput[];
}>): Promise<Readonly<{ status: 'found'; root: AutonomousExchangeRoot }>
    | Readonly<{ status: 'colleague' | 'unavailable' | 'invalid' }>> {
    let colleague = false;
    let root: AutonomousExchangeRoot | null = null;
    // An accepted original can share the provider's Turn as represented context.
    // When present, the start witness identifies which input supplied that Turn's root.
    const witnessedTurns = new Set<string>();
    for (const sourceInput of input.sourceInputs) {
        if (sourceInput.acceptedTurnId && sourceInput.turnStartWitnessId === sourceInput.acceptedTurnId) {
            witnessedTurns.add(sourceInput.acceptedTurnId);
        }
    }
    type DiscussionQuestionRow = Readonly<{
        discussionId: string;
        seq: number;
        producerV1: unknown;
        addressingV1: unknown;
    }>;
    type PreparedInput =
        | Readonly<{ status: 'invalid' | 'unavailable' }>
        | Readonly<{ status: 'candidate'; candidate: AutonomousExchangeRoot }>
        | Readonly<{
            status: 'lookup';
            localId: string;
            addressing: NonNullable<Extract<SessionInputAdmissionReceiptV1, { issuer: 'authenticatedMachine' }>['discussionAddressing']>;
        }>;
    const prepared: PreparedInput[] = [];
    const lookupMessageIds = new Set<string>();
    const inheritedSessionIds = new Set<string>();
    for (const sourceInput of input.sourceInputs) {
        if (sourceInput.targetExecutionRunId !== (input.sourceExecutionRunId ?? null)
            || input.sourceExecutionRunId !== undefined && !input.unacceptedRunInput
                && sourceInput.acceptedTurnKind !== 'newTurn' && sourceInput.acceptedTurnKind !== 'followUp') {
            if (lookupMessageIds.size === 0) return { status: 'unavailable' };
            prepared.push({ status: 'unavailable' });
            break;
        }
        const receipt = readAutonomousExchangeRootReceiptForAccount(sourceInput.inputAdmissionReceipt,
            input.actorAccountId, input.sourceSessionId);
        // The published Turn identifies its owned input before the first provider receipt.
        const authority = input.currentAuthorityInput;
        const pendingTurnId = input.unacceptedRunInput && receipt ? input.expectedTurnId : undefined;
        const turnId = sourceInput.acceptedTurnId ?? pendingTurnId ?? (authority && authority.turnId === input.expectedTurnId
            && authority.localId === sourceInput.localId && receipt
            && !isAskedForByColleague(sourceInput, input.actorAccountId, receipt)
            ? authority.turnId : null);
        if (!turnId || input.expectedTurnId && turnId !== input.expectedTurnId) {
            if (lookupMessageIds.size === 0) return { status: 'invalid' };
            prepared.push({ status: 'invalid' });
            break;
        }
        if (witnessedTurns.has(turnId) && sourceInput.turnStartWitnessId !== turnId) continue;
        const inheritedSessionId = sourceInput.autonomousExchangeRootSessionId;
        const inheritedLocalId = sourceInput.autonomousExchangeRootLocalId;
        if ((inheritedSessionId === null) !== (inheritedLocalId === null)) {
            if (lookupMessageIds.size === 0) return { status: 'invalid' };
            prepared.push({ status: 'invalid' });
            break;
        }
        // Protected CLI originals use Machine admission too. Their accepted,
        // exact Account/Session receipt is already an owned root; this does not
        // turn a Follow or Discussion carrier into a new person input.
        const directOriginal = isDirectAutonomousExchangeRootReceipt(receipt, sourceInput.localId);
        const candidate = inheritedSessionId && inheritedLocalId
            ? { sessionId: inheritedSessionId, localId: inheritedLocalId }
            : directOriginal && sourceInput.localId
                ? { sessionId: input.sourceSessionId, localId: sourceInput.localId }
                : null;
        if (candidate) {
            if (candidate.sessionId !== input.sourceSessionId) inheritedSessionIds.add(candidate.sessionId);
            prepared.push({ status: 'candidate', candidate });
            continue;
        }
        if (isColleagueInput(sourceInput.inputAdmissionReceipt, input.actorAccountId)) {
            colleague = true;
            continue;
        }
        // A person's Discussion request enters through Machine admission. Its
        // committed question, not that carrier or user-role text, proves a new
        // human cause. Agent/workflow questions must retain their existing root.
        const addressing = receipt?.issuer === 'authenticatedMachine'
            ? receipt.discussionAddressing : undefined;
        if (addressing && addressing.participantSessionId === input.sourceSessionId
            && sourceInput.localId === deriveDiscussionFollowInputLocalIdV1(addressing)) {
            lookupMessageIds.add(addressing.messageId);
            prepared.push({ status: 'lookup', localId: sourceInput.localId, addressing });
            continue;
        }
        if (lookupMessageIds.size === 0) return { status: 'unavailable' };
        prepared.push({ status: 'unavailable' });
        break;
    }

    const questionsById = new Map<string, DiscussionQuestionRow | null>();
    if (lookupMessageIds.size === 1 || typeof input.tx.discussionMessage?.findMany !== 'function') {
        for (const messageId of lookupMessageIds) {
            questionsById.set(messageId, await input.tx.discussionMessage.findUnique({
                where: { id: messageId },
                select: { discussionId: true, seq: true, producerV1: true, addressingV1: true },
            }));
        }
    } else if (lookupMessageIds.size > 1) {
        for (const chunk of portableQueryChunks({ values: [...lookupMessageIds], bindingsPerValue: 1, fixedBindings: 0 })) {
            const rows = await input.tx.discussionMessage.findMany({
                where: { id: { in: [...chunk] } },
                select: { id: true, discussionId: true, seq: true, producerV1: true, addressingV1: true },
            });
            for (const row of rows) questionsById.set(row.id, row);
        }
    }

    // A verified human return can carry its original cause for provenance.
    // Later sends count only roots of their own Account. A missing Session still reaches custody validation.
    const foreignRootSessions = input.preserveHumanReturnRoot ? undefined
        : await readForeignRootSessionIdsInTx(input.tx, input.actorAccountId, [...inheritedSessionIds]);
    for (const step of prepared) {
        if (step.status === 'invalid' || step.status === 'unavailable') return { status: step.status };
        let candidate: AutonomousExchangeRoot | null = step.status === 'candidate' ? step.candidate : null;
        if (step.status === 'lookup') {
            const { addressing, localId } = step;
            const question = questionsById.get(addressing.messageId) ?? null;
            const addressed = getStoredAddressingSchema().safeParse(question?.addressingV1);
            if (question && question.discussionId === addressing.discussionId && question.seq === addressing.throughSeq
                && question.producerV1 === null && addressed.success && addressed.data.throughSeq === addressing.throughSeq
                && addressed.data.participantSessionIds.includes(input.sourceSessionId)
                && !addressed.data.watcherSessionIds?.includes(input.sourceSessionId)) {
                candidate = { sessionId: input.sourceSessionId, localId };
            }
        }
        if (!candidate) return { status: 'unavailable' };
        if (foreignRootSessions?.has(candidate.sessionId)) {
            colleague = true;
            continue;
        }
        if (root && (root.sessionId !== candidate.sessionId || root.localId !== candidate.localId)) {
            return { status: 'unavailable' };
        }
        root = candidate;
    }
    return root ? { status: 'found', root } : { status: colleague ? 'colleague' : 'unavailable' };
}
