import { decodeStoredSessionMessage } from "@/storage/sessionMessageContent";
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { SESSION_FOLLOW_ZERO_FRONTIER_V1, isSessionFollowFrontierEqualV1, type SessionFollowFrontierV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowFrontierV1';
import { buildSessionFollowRulePhysicalKeyV1, type SessionFollowRuleStoredRowV1, type SessionFollowRuleWitnessV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import type { SessionFollowSourceOccurrenceWitnessV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceOccurrenceV1';
import { isApiTokenGrantRestrictedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { SessionInputAdmissionReceiptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { deriveAccountEncryptionCurrentnessFromRow } from '@/app/encryption/accountContentKeyAdmission';
import type { ReadyAccountEncryptionTransitionFence } from '@/app/encryption/accountEncryptionTransition';
import {
    mutateReservedAccountScopedKvRowInTx,
    mutateReservedAccountScopedKvRowsInTx,
    readReservedAccountScopedKvRowsWithModeInTx,
    readReservedAccountScopedKvRowWithModeInTx,
    type ReservedAccountScopedKvRowReadResult,
} from '@/app/kv/reservedAccountScopedKvRow';
import type { AccountChangePublication } from '@/app/changes/markAccountChanged';
import { UserKvMutationConflictError } from '@/app/kv/kvMutate';
import { backgroundDeliveryAuthentication, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { assertSessionFollowSourceReadInTx, evaluateCurrentSessionContextPairInTx, mayInjectSessionContextInTx, type SessionFollowRuntimePrincipalV1 } from '@/app/session/access/sessionContextInjection';
import { readCurrentCommittedSessionInputMachineTargetInTx, readStoredSessionInputAdmissionReceipt } from '@/app/session/messages/sessionInputAdmission';
import { isDeepStrictEqual } from 'node:util';
import { deriveSessionFollowOriginalOccurrenceKeyV1, isRunFollowOriginalV1, isSessionFollowQuestionHandlerV1, resolveSessionFollowTurnEventV1, type SessionFollowInputV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { admitSessionFollowRelationsForInputInTx } from './sessionFollowEdgeService';
import { readStoredPolicy } from './storedSessionFollowPolicy';
import { resolveSessionFollowRuntimePrincipalAuthenticationInTx } from '@/app/session/access/sessionContextInjection';
import { readStoredSessionFollowFrontier, writeSessionFollowFrontierColumns, type SessionFollowDeliveredColumns } from '@/app/session/relations/sessionEdgeFrontier';
import { invalidateSessionRelationProjectionsInTx } from '@/app/session/relations/sessionRelationChanges';
import { TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { accountFollowRuleRowDomain, readAccountFollowRuleInTx } from './accountFollowRuleService';
import { createDeliveryMuteReaderInTx } from './sessionDeliveryMuteService';
import { hasCanonicalFollowProviderInputAcceptanceInTx } from './providerInputAcceptance';
import { markAccountChangesForSessionAccounts } from '@/app/session/changeTracking/markAccountChangesForSessionAccounts';
import { deriveSessionMessageAuthorAccountIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { mergeSessionFollowSelectedDeliveriesV1, resolveSessionFollowSelectedDeliveryV1,
    type SessionFollowSelectedDeliveryV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { sourceForSessionFollowEdgeV1, sourceKeyForSessionFollowSourceV1 } from './sessionFollowSourceIdentity';
import { parseStoredSessionTurnTranscriptAnchors } from '@/app/session/turns/parseSessionTurnState';
import { isPendingDeliveryRetainedResolutionV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { isExternalShareableSessionTurnVisible, resolveSessionTranscriptPublicationCeiling,
    type SessionTranscriptPublicationFields } from '@/app/session/sessionTranscriptPublicationPolicy';

export interface SessionFollowRuleProgressAdmission {
    accountId: string;
    rule: SessionFollowRuleWitnessV1;
    destinationSessionId: string;
    sourceSessionId: string;
    revision: number;
    envelope: SessionFollowRuleStoredRowV1;
    delivered: SessionFollowFrontierV1;
    encountered: boolean;
}
export type AccountFollowRuleProgressAdmission = Omit<SessionFollowRuleProgressAdmission, 'destinationSessionId'> & Readonly<{ destinationSessionId?: never }>;

function projectRuleProgressAdmission(
    row: ReservedAccountScopedKvRowReadResult<SessionFollowRuleStoredRowV1>,
    input: Readonly<{
        accountId: string;
        rule: SessionFollowRuleWitnessV1;
        destinationSessionId?: string;
        sourceSessionId: string;
    }>,
): SessionFollowRuleProgressAdmission | AccountFollowRuleProgressAdmission | null {
    if (row.status !== 'present' || row.envelope.version !== input.rule.ruleVersion
        || (input.destinationSessionId === undefined ? row.envelope.receiver.kind !== 'account'
            : row.envelope.receiver.kind !== 'session' || row.envelope.receiver.sessionId !== input.destinationSessionId)) return null;
    const progress = row.envelope.sources?.find(source => source.sourceSessionId === input.sourceSessionId);
    const admitted = { accountId: input.accountId, rule: input.rule, sourceSessionId: input.sourceSessionId,
        revision: row.revision, envelope: row.envelope,
        delivered: progress?.delivered ?? SESSION_FOLLOW_ZERO_FRONTIER_V1, encountered: progress !== undefined };
    return input.destinationSessionId === undefined ? admitted : { ...admitted, destinationSessionId: input.destinationSessionId };
}

async function resolveAccountEncryptionModeForRuleBatchInTx(tx: Tx, accountId: string): Promise<'plain' | 'e2ee' | null> {
    const account = await tx.account.findUnique({
        where: { id: accountId },
        select: { encryptionMode: true, publicKey: true, contentPublicKey: true, contentPublicKeySig: true },
    });
    if (!account) return null;
    const currentness = deriveAccountEncryptionCurrentnessFromRow(account);
    return currentness.status === 'ready' ? currentness.currentness.encryptionMode : null;
}

/** Reads a named rule's consumption cursor; it grants neither membership nor source access. */
export function readSessionFollowRuleProgressInTx(tx: Tx, input: Readonly<{
    accountId: string; rule: SessionFollowRuleWitnessV1; destinationSessionId: string; sourceSessionId: string;
}>): Promise<SessionFollowRuleProgressAdmission | null>;
export function readSessionFollowRuleProgressInTx(tx: Tx, input: Readonly<{
    accountId: string; rule: SessionFollowRuleWitnessV1; destinationSessionId?: never; sourceSessionId: string;
}>): Promise<AccountFollowRuleProgressAdmission | null>;
export async function readSessionFollowRuleProgressInTx(tx: Tx, input: Readonly<{
    accountId: string; rule: SessionFollowRuleWitnessV1; destinationSessionId?: string; sourceSessionId: string;
}>): Promise<SessionFollowRuleProgressAdmission | AccountFollowRuleProgressAdmission | null> {
    const row = await readAccountFollowRuleInTx(tx, { accountId: input.accountId, ruleId: input.rule.ruleId });
    return projectRuleProgressAdmission(row, input);
}

/** Batch-reads consumption cursors for a set of named rules using one KV query and one Account mode read. */
export function readSessionFollowRuleProgressesInTx(tx: Tx, input: Readonly<{
    accountId: string;
    rules: readonly SessionFollowRuleWitnessV1[];
    destinationSessionId: string;
    sourceSessionId: string;
    mode?: 'plain' | 'e2ee';
}>): Promise<Map<string, SessionFollowRuleProgressAdmission>>;
export function readSessionFollowRuleProgressesInTx(tx: Tx, input: Readonly<{
    accountId: string;
    rules: readonly SessionFollowRuleWitnessV1[];
    destinationSessionId?: never;
    sourceSessionId: string;
    mode?: 'plain' | 'e2ee';
}>): Promise<Map<string, AccountFollowRuleProgressAdmission>>;
export async function readSessionFollowRuleProgressesInTx(tx: Tx, input: Readonly<{
    accountId: string;
    rules: readonly SessionFollowRuleWitnessV1[];
    destinationSessionId?: string;
    sourceSessionId: string;
    mode?: 'plain' | 'e2ee';
}>): Promise<Map<string, SessionFollowRuleProgressAdmission | AccountFollowRuleProgressAdmission>> {
    const results = new Map<string, SessionFollowRuleProgressAdmission | AccountFollowRuleProgressAdmission>();
    if (input.rules.length === 0) return results;
    if (input.rules.length === 1) {
        const rule = input.rules[0]!;
        const row = input.mode !== undefined
            ? await readReservedAccountScopedKvRowWithModeInTx(tx, {
                accountId: input.accountId,
                physicalKey: buildSessionFollowRulePhysicalKeyV1(rule.ruleId),
                domain: accountFollowRuleRowDomain,
                mode: input.mode,
            })
            : await readAccountFollowRuleInTx(tx, { accountId: input.accountId, ruleId: rule.ruleId });
        const admitted = projectRuleProgressAdmission(row, {
            accountId: input.accountId,
            rule,
            destinationSessionId: input.destinationSessionId,
            sourceSessionId: input.sourceSessionId,
        });
        if (admitted) results.set(rule.ruleId, admitted);
        return results;
    }
    const mode = input.mode ?? await resolveAccountEncryptionModeForRuleBatchInTx(tx, input.accountId);
    if (mode === null) return results;
    const rowsByKey = await readReservedAccountScopedKvRowsWithModeInTx(tx, {
        accountId: input.accountId,
        mode,
        items: input.rules.map((rule) => ({
            physicalKey: buildSessionFollowRulePhysicalKeyV1(rule.ruleId),
            domain: accountFollowRuleRowDomain,
        })),
    });
    for (const rule of input.rules) {
        const physicalKey = buildSessionFollowRulePhysicalKeyV1(rule.ruleId);
        const row = rowsByKey.get(physicalKey);
        if (!row) continue;
        const admitted = projectRuleProgressAdmission(row, {
            accountId: input.accountId,
            rule,
            destinationSessionId: input.destinationSessionId,
            sourceSessionId: input.sourceSessionId,
        });
        if (admitted) results.set(rule.ruleId, admitted);
    }
    return results;
}

/** Batch-writes rule progress under one Account fence with coalesced change publication. */
export async function writeSessionFollowRuleProgressesInTx(
    tx: Tx,
    input: Readonly<{
        updates: readonly Readonly<{
            admission: SessionFollowRuleProgressAdmission | AccountFollowRuleProgressAdmission;
            delivered: SessionFollowFrontierV1;
        }>[];
        fence?: ReadyAccountEncryptionTransitionFence;
    }>,
): Promise<boolean> {
    const pending = input.updates.filter(({ admission, delivered }) =>
        !(admission.encountered && isSessionFollowFrontierEqualV1(admission.delivered, delivered)));
    if (pending.length === 0) return true;
    if (pending.length === 1 && !input.fence) {
        const single = pending[0]!;
        return writeSessionFollowRuleProgressInTx(tx, single.admission, single.delivered);
    }
    const byAccount = new Map<string, typeof pending>();
    for (const item of pending) {
        const list = byAccount.get(item.admission.accountId);
        if (list) list.push(item);
        else byAccount.set(item.admission.accountId, [item]);
    }
    for (const [accountId, items] of byAccount) {
        const mutationsByKey = new Map<string, {
            physicalKey: string;
            expectedRevision: number;
            envelope: SessionFollowRuleStoredRowV1;
            domain: typeof accountFollowRuleRowDomain;
            publicationKey: string;
            destinationSessionId: string | undefined;
            sourceSessionId: string;
        }>();
        for (const { admission, delivered } of items) {
            const physicalKey = buildSessionFollowRulePhysicalKeyV1(admission.rule.ruleId);
            const existingMutation = mutationsByKey.get(physicalKey);
            const baseEnvelope = existingMutation ? existingMutation.envelope : admission.envelope;
            const sources = (baseEnvelope.sources ?? []).filter(source => source.sourceSessionId !== admission.sourceSessionId);
            const previous = baseEnvelope.sources?.find(source => source.sourceSessionId === admission.sourceSessionId);
            sources.push({ ...previous, sourceSessionId: admission.sourceSessionId, delivered });
            const publicationKey = admission.destinationSessionId === undefined
                ? `account:${admission.sourceSessionId}`
                : `session:${admission.destinationSessionId}`;
            mutationsByKey.set(physicalKey, {
                physicalKey,
                expectedRevision: existingMutation ? existingMutation.expectedRevision : admission.revision,
                envelope: { ...baseEnvelope, sources },
                domain: accountFollowRuleRowDomain,
                publicationKey,
                destinationSessionId: admission.destinationSessionId,
                sourceSessionId: admission.sourceSessionId,
            });
        }
        const mutations = [...mutationsByKey.values()];
        const keySet = new Set(mutations.map(m => m.physicalKey));
        const publicationsByTarget = new Map<string, Promise<AccountChangePublication>>();
        const result = await mutateReservedAccountScopedKvRowsInTx(tx, {
            accountId,
            ...(input.fence ? { fence: input.fence } : {}),
            mutations,
            markChanged: async ({ tx: changedTx, physicalKey }) => {
                const mutation = mutationsByKey.get(physicalKey)!;
                let pub = publicationsByTarget.get(mutation.publicationKey);
                if (!pub) {
                    pub = (async () => {
                        if (mutation.destinationSessionId === undefined) {
                            const [change] = await markAccountChangesForSessionAccounts({
                                tx: changedTx,
                                sessionId: mutation.sourceSessionId,
                                accountIds: [accountId],
                            });
                            return change!;
                        }
                        const publications = await invalidateSessionRelationProjectionsInTx(changedTx, [mutation.destinationSessionId]);
                        const change = publications.find(publication => publication.accountId === accountId);
                        if (!change) throw new Error('Follow progress publication requires its receiver Account');
                        return change;
                    })();
                    publicationsByTarget.set(mutation.publicationKey, pub);
                }
                return pub;
            },
        }).catch((error: unknown) => {
            if (error instanceof UserKvMutationConflictError
                && error.accountId === accountId && keySet.has(error.key)) return null;
            throw error;
        });
        if (result?.status !== 'updated') return false;
    }
    return true;
}

/** Uses the existing Account-mode fence/physical CAS without changing the rule's authoring version. */
export async function writeSessionFollowRuleProgressInTx(tx: Tx, admission: SessionFollowRuleProgressAdmission | AccountFollowRuleProgressAdmission,
    delivered: SessionFollowFrontierV1): Promise<boolean> {
    if (admission.encountered && isSessionFollowFrontierEqualV1(admission.delivered, delivered)) return true;
    const sources = (admission.envelope.sources ?? []).filter(source => source.sourceSessionId !== admission.sourceSessionId);
    const previous = admission.envelope.sources?.find(source => source.sourceSessionId === admission.sourceSessionId);
    sources.push({ ...previous, sourceSessionId: admission.sourceSessionId, delivered });
    const physicalKey = buildSessionFollowRulePhysicalKeyV1(admission.rule.ruleId);
    const result = await mutateReservedAccountScopedKvRowInTx(tx, {
        accountId: admission.accountId, physicalKey,
        expectedRevision: admission.revision, envelope: { ...admission.envelope, sources }, domain: accountFollowRuleRowDomain,
        // Progress wakes the existing destination reconciler, never the rule-configuration cache.
        markChanged: async ({ tx: changedTx }) => {
            if (admission.destinationSessionId === undefined) {
                const [change] = await markAccountChangesForSessionAccounts({ tx: changedTx,
                    sessionId: admission.sourceSessionId, accountIds: [admission.accountId] });
                return change!;
            }
            const publications = await invalidateSessionRelationProjectionsInTx(changedTx, [admission.destinationSessionId]);
            const change = publications.find(publication => publication.accountId === admission.accountId);
            if (!change) throw new Error('Follow progress publication requires its receiver Account');
            return change;
        },
    }).catch((error: unknown) => {
        // This existing-row CAS refused before any mutation/publication. Keep
        // the established false contract; callers own rollback and replay.
        if (error instanceof UserKvMutationConflictError
            && error.accountId === admission.accountId && error.key === physicalKey) return null;
        throw error;
    });
    return result?.status === 'updated';
}

type RuleOccurrenceAuthority =
    | Readonly<{ kind: 'account'; authentication: SessionAccessAuthentication; admitted?: true }>
    | Readonly<{ kind: 'source_machine'; machineId: string }>
    | Readonly<{ kind: 'admitted_input'; principal: SessionFollowRuntimePrincipalV1 }>;

/**
 * One original-source admission, shared by observation and Machine input admission.
 * An admitted receipt preserves historical producer identity across source restarts;
 * source access, rule identity, receiver and the original record remain current.
 * Encrypted filters/request maps are opened by the authorized executor, never here.
 */
export async function admitSessionFollowRuleOccurrenceInTx(tx: Tx, input: Readonly<{
    accountId: string; witness: SessionFollowSourceOccurrenceWitnessV1; authority: RuleOccurrenceAuthority;
    /** Only the Pending owner may validate a muted original for discarded custody. */
    settleSuppressedOriginal?: true;
    readMuted?: ReturnType<typeof createDeliveryMuteReaderInTx>;
}>) {
    const { witness, authority } = input;
    if (authority.kind === 'account' && !authority.admitted && (authority.authentication.sessionRuntimePrincipal
        || authority.authentication.apiTokenGrant && isApiTokenGrantRestrictedV1(authority.authentication.apiTokenGrant))) return null;
    const source = await tx.session.findUnique({ where: { id: witness.sourceSessionId }, select: {
        id: true, accountId: true, archivedAt: true, publisherGeneration: true, encryptionMode: true,
        seq: true, agentStateVersion: true,
    } });
    const destination = await tx.session.findUnique({ where: { id: witness.destinationSessionId }, select: {
        id: true, accountId: true, archivedAt: true, publisherGeneration: true,
    } });
    const account = await tx.account.findUnique({ where: { id: input.accountId }, select: { status: true } });
    const progress = await readSessionFollowRuleProgressInTx(tx, { accountId: input.accountId, rule: witness.rule,
        destinationSessionId: witness.destinationSessionId, sourceSessionId: witness.sourceSessionId });
    if (!source || !destination || !progress || account?.status !== 'active'
        || destination.accountId !== input.accountId
        || source.archivedAt !== null || destination.archivedAt !== null) return null;
    if (authority.kind !== 'admitted_input' && !(authority.kind === 'account' && authority.admitted)) {
        if (witness.evaluation !== 'receiver' && source.publisherGeneration.toString() !== witness.expectedSourcePublisherGeneration) return null;
        if (authority.kind === 'source_machine') {
            // Source production stays own-Account. Receiver-side evaluation of
            // foreign work proves current read/pair authority, not source custody.
            const sourceTarget = source.accountId === input.accountId
                ? await readCurrentCommittedSessionInputMachineTargetInTx(tx, source.id) : null;
            const destinationTarget = await readCurrentCommittedSessionInputMachineTargetInTx(tx, destination.id);
            const sourceProducer = sourceTarget?.accountId === input.accountId && sourceTarget.machineId === authority.machineId
                && sourceTarget.machineId === witness.machineId && sourceTarget.installationId === witness.installationId;
            const receiverEvaluator = destinationTarget?.accountId === input.accountId && destinationTarget.machineId === authority.machineId;
            if (witness.evaluation === 'receiver' ? !receiverEvaluator : !sourceProducer) return null;
        }
    }
    const pair = { sourceSessionId: source.id, destinationSessionId: destination.id };
    const allowed = authority.kind === 'account'
        ? !authority.authentication.sessionRuntimePrincipal && (await mayInjectSessionContextInTx(tx, {
            configuringAccountId: input.accountId, ...pair, authentication: authority.authentication,
        })).ok
        : authority.kind === 'admitted_input'
            ? (await assertSessionFollowSourceReadInTx(tx, { principal: authority.principal,
                sourceSessionId: source.id, edge: pair })).ok
            : (await evaluateCurrentSessionContextPairInTx(tx, pair)).ok;
    if (!allowed) return null;
    const muted = input.readMuted ?? createDeliveryMuteReaderInTx(tx, { accountId: input.accountId, receiver: { kind: 'session', sessionId: destination.id } });
    for (const scope of input.settleSuppressedOriginal ? [] : [{ kind: 'session', sessionId: source.id }, { kind: 'rule', ruleId: witness.rule.ruleId }] as const) {
        if (await muted({ senderSessionId: source.id, source: scope }) !== false) return null;
    }

    const frontiers = await readSessionFollowOriginalOccurrenceFrontiersInTx(tx, {
        source, publication: null, occurrence: witness, delivered: progress.delivered,
        ...(authority.kind === 'admitted_input' || authority.kind === 'account' && authority.admitted
            ? { allowHistoricalRequests: true as const } : {}),
    });
    if (!frontiers || progress.envelope.inception
        && frontiers.originalCreatedAt < progress.envelope.inception.createdAt) return null;
    return { source, destination, progress, ...frontiers };
}

/** Callers retain source, publisher and receiver admission. Public readers also require a published original. */
export async function readSessionFollowOriginalOccurrenceFrontiersInTx(tx: Tx, input: Readonly<{
    source: Readonly<{ id: string; seq: number; agentStateVersion: number; encryptionMode: string }>;
    occurrence: Pick<SessionFollowSourceOccurrenceWitnessV1, 'sourceMessage' | 'sourceRequests' | 'sourceTurn'>;
    delivered: SessionFollowFrontierV1;
    publication: SessionTranscriptPublicationFields | null;
    /** Stored custody only: native admission still verifies current opened request identity. */
    allowHistoricalRequests?: true;
}>): Promise<Readonly<{ baseline: SessionFollowFrontierV1; observed: SessionFollowFrontierV1; originalCreatedAt: number;
    originalAuthorAccountId?: string }> | null> {
    const { source, occurrence, delivered } = input;
    const ceiling = input.publication ? resolveSessionTranscriptPublicationCeiling(input.publication) : null;
    let baseline: SessionFollowFrontierV1;
    let observed: SessionFollowFrontierV1;
    let originalCreatedAt: number;
    let originalAuthorAccountId: string | null = null;
    if (occurrence.sourceMessage) {
        if (ceiling !== null && occurrence.sourceMessage.seq > ceiling) return null;
        const original = await tx.sessionMessage.findUnique({ where: { sessionId_localId: {
            sessionId: source.id, localId: occurrence.sourceMessage.localId,
        } }, select: { contentBytes: true, seq: true, content: true, sidechainId: true, createdAt: true, messageRole: true, inputAdmissionReceipt: true } }).then(row => decodeStoredSessionMessage(row));
        const content = SessionStoredMessageContentSchema.safeParse(original?.content);
        if (!original || original.seq !== occurrence.sourceMessage.seq || original.seq > source.seq || original.sidechainId !== null
            || !content.success || (source.encryptionMode === 'plain') !== (content.data.t === 'plain')) return null;
        baseline = { ...SESSION_FOLLOW_ZERO_FRONTIER_V1, transcriptSeq: original.seq - 1 };
        observed = { ...delivered, transcriptSeq: original.seq };
        originalCreatedAt = original.createdAt.getTime();
        originalAuthorAccountId = deriveSessionMessageAuthorAccountIdV1(original, 'stored');
    } else if (occurrence.sourceRequests) {
        if (ceiling !== null) return null;
        const version = occurrence.sourceRequests.agentStateVersion;
        if (input.allowHistoricalRequests ? source.agentStateVersion < version : source.agentStateVersion !== version) return null;
        baseline = { ...SESSION_FOLLOW_ZERO_FRONTIER_V1, agentStateVersion: version - 1 };
        observed = { ...delivered, agentStateVersion: version };
        originalCreatedAt = occurrence.sourceRequests.requests.reduce((oldest, request) => Math.min(oldest, request.createdAt), Infinity);
    } else if (occurrence.sourceTurn) {
        const turn = await tx.sessionTurn.findUnique({ where: { sessionId_turnId: {
            sessionId: source.id, turnId: occurrence.sourceTurn.id,
        } }, select: { turnId: true, status: true, startedAt: true, terminalAt: true, updatedAt: true, transcriptAnchorsJson: true } });
        if (!turn || turn.status !== occurrence.sourceTurn.status
            || (input.publication && !isExternalShareableSessionTurnVisible({ row: turn, publication: input.publication }))) return null;
        baseline = delivered;
        observed = { ...delivered, turn: occurrence.sourceTurn };
        originalCreatedAt = Number(turn.terminalAt ?? turn.updatedAt);
    } else return null;
    return { baseline, observed, originalCreatedAt, ...(originalAuthorAccountId ? { originalAuthorAccountId } : {}) };
}

/** The admission owner resolves private witnesses; native callers name only the original input. */
export async function readAdmittedSessionFollowInputInTx(tx: Tx, input: Readonly<{
    accountId: string; destinationSessionId: string;
    localInputId: string; sourceSessionId?: string;
    readMuted?: ReturnType<typeof createDeliveryMuteReaderInTx>;
} & ({ principal: SessionFollowRuntimePrincipalV1; authority?: never }
    | { principal?: never; authority: Extract<RuleOccurrenceAuthority, { kind: 'account' }> })>) {
    const key = { sessionId: input.destinationSessionId, localId: input.localInputId };
    const pending = await tx.sessionPendingMessage.findUnique({ where: { sessionId_localId: key },
        select: { inputAdmissionReceipt: true, status: true, discardedReason: true } });
    const materialized = pending ? null : await tx.sessionMessage.findUnique({ where: { sessionId_localId: key },
        select: { inputAdmissionReceipt: true, acceptedFollowOriginalKey: true, seq: true } });
    const receipt = readStoredSessionInputAdmissionReceipt((pending ?? materialized)?.inputAdmissionReceipt);
    const suppressed = pending?.status === 'discarded' && pending.discardedReason === 'session_input_muted';
    const destination = await tx.session.findUnique({ where: { id: input.destinationSessionId },
        select: { accountId: true, archivedAt: true } });
    if (!receipt?.followDeliveryV1
        || !destination || destination.archivedAt !== null
        || receipt.admittedTarget?.accountId !== destination.accountId
        || receipt.admittedTarget.sessionId !== input.destinationSessionId) return null;
    if ((input.principal || receipt.followSources?.length) && input.accountId !== destination.accountId) return null;
    if (input.principal?.kind === 'ephemeral_session_runner' && input.principal.sessionId !== input.destinationSessionId) return null;
    const delivery = receipt.followDeliveryV1;
    const readMuted = input.readMuted ?? createDeliveryMuteReaderInTx(tx, { accountId: destination.accountId,
        receiver: { kind: 'session', sessionId: input.destinationSessionId } });
    if ('sourceTurn' in delivery.original && (!('event' in delivery)
        || !isDeepStrictEqual(delivery.event, resolveSessionFollowTurnEventV1(delivery.original.sourceTurn)))) return null;
    const nativeAccepted = isPendingDeliveryRetainedResolutionV1(pending) || materialized?.acceptedFollowOriginalKey != null
        && materialized.acceptedFollowOriginalKey === deriveSessionFollowOriginalOccurrenceKeyV1(delivery.original)
        && await hasCanonicalFollowProviderInputAcceptanceInTx(tx, { destinationSessionId: input.destinationSessionId,
            localInputId: input.localInputId, userMessageSeq: materialized.seq, requireProviderAccepted: true });
    if (!('sourceSessionId' in delivery.original)) {
        if (input.sourceSessionId !== undefined || receipt.followSources?.length || !receipt.followRelations?.length) return null;
        if (nativeAccepted) {
            type SourcedFollowRelation = Extract<(typeof receipt.followRelations)[number], { source: unknown }>;
            const sourcedReasons: SourcedFollowRelation[] = [];
            for (const reason of receipt.followRelations) {
                if (!('source' in reason) || !isDeepStrictEqual(reason.source, delivery.original.source)) return null;
                sourcedReasons.push(reason);
            }
            const sourceKeys = [...new Set(sourcedReasons.map(reason => sourceKeyForSessionFollowSourceV1(reason.source)))];
            const edgeBySourceKey = new Map<string, Awaited<ReturnType<Tx['sessionFollowEdge']['findUnique']>>>();
            if (sourceKeys.length === 1) {
                const sourceKey = sourceKeys[0]!;
                edgeBySourceKey.set(sourceKey, await tx.sessionFollowEdge.findUnique({ where: { destinationSessionId_sourceKey_relation: {
                    destinationSessionId: input.destinationSessionId,
                    sourceKey, relation: 'follower',
                } } }));
            } else if (sourceKeys.length > 1) {
                for (const chunk of portableQueryChunks({ values: sourceKeys, bindingsPerValue: 1, fixedBindings: 2 })) {
                    const loaded = await tx.sessionFollowEdge.findMany({ where: {
                        destinationSessionId: input.destinationSessionId,
                        sourceKey: { in: [...chunk] },
                        relation: 'follower',
                    } });
                    for (const edge of loaded) edgeBySourceKey.set(edge.sourceKey, edge);
                }
            }
            const relations: SessionFollowInputRelation[] = [];
            for (const reason of sourcedReasons) {
                const edge = edgeBySourceKey.get(sourceKeyForSessionFollowSourceV1(reason.source));
                if (edge && edge.attachedAt.getTime() === reason.attachedAt
                    && isDeepStrictEqual(sourceForSessionFollowEdgeV1(edge), reason.source)) relations.push(edge);
            }
            return { delivery, receipt, admissions: [], relations, nativeAccepted,
                effectiveDelivery: null };
        }
        const authentication = input.principal
            ? await resolveSessionFollowRuntimePrincipalAuthenticationInTx(tx, input.principal)
            : input.authority.authentication;
        const relations = await admitSessionFollowRelationsForInputInTx(tx, {
            accountId: destination.accountId, destinationSessionId: input.destinationSessionId,
            delivery, relations: receipt.followRelations, authentication, admittedOriginal: true, readMuted,
        });
        const selected = !suppressed && relations ? resolveSessionFollowInputSelectedDelivery(delivery, relations, []) : null;
        const effectiveDelivery = selected === 'wake' ? delivery.delivery : selected;
        return relations && (effectiveDelivery || nativeAccepted || suppressed)
            ? { delivery, receipt, admissions: [], relations, nativeAccepted, effectiveDelivery } : null;
    }
    if (input.sourceSessionId !== undefined && delivery.original.sourceSessionId !== input.sourceSessionId) return null;
    const pair = { sourceSessionId: delivery.original.sourceSessionId, destinationSessionId: input.destinationSessionId };
    const source = await tx.session.findUnique({ where: { id: pair.sourceSessionId },
        select: { id: true, seq: true, agentStateVersion: true, encryptionMode: true, archivedAt: true, latestTurnId: true } });
    const originalFrontiers = source && source.archivedAt === null ? await readSessionFollowOriginalOccurrenceFrontiersInTx(tx, {
        source, publication: null, occurrence: delivery.original, delivered: SESSION_FOLLOW_ZERO_FRONTIER_V1, allowHistoricalRequests: true,
    }) : null;
    if (!source || source.archivedAt !== null || !originalFrontiers) return null;
    if (!nativeAccepted) {
        const allowed = input.principal
            ? (await assertSessionFollowSourceReadInTx(tx, { principal: input.principal, sourceSessionId: pair.sourceSessionId, edge: pair })).ok
            : (await mayInjectSessionContextInTx(tx, { configuringAccountId: input.accountId,
                authentication: input.authority.authentication, ...pair })).ok;
        if (!allowed || await readMuted({ senderSessionId: pair.sourceSessionId,
            source: { kind: 'session', sessionId: pair.sourceSessionId } }) !== false) return null;
    }
    const admissions: { progress: SessionFollowRuleProgressAdmission }[] = [];
    const privateVotes: SessionFollowSelectedDeliveryV1[] = [];
    const mutedOwnWorker = receipt.followRelations?.some(relation => relation.relation === 'manager')
        && await readOwnWorkerSourceMute(delivery, readMuted);
    const followSources = receipt.followSources ?? [];
    if (followSources.length > 0) {
        for (const witness of followSources) {
            if (witness.sourceSessionId !== delivery.original.sourceSessionId || witness.destinationSessionId !== input.destinationSessionId
                || !isDeepStrictEqual(witness.sourceMessage ?? witness.sourceRequests ?? witness.sourceTurn,
                    'sourceMessage' in delivery.original ? delivery.original.sourceMessage
                        : 'sourceRequests' in delivery.original ? delivery.original.sourceRequests : delivery.original.sourceTurn)) return null;
        }
        let mode: 'plain' | 'e2ee' | undefined;
        let accountActive = true;
        if (!nativeAccepted) {
            const account = await tx.account.findUnique({
                where: { id: destination.accountId },
                select: { status: true, encryptionMode: true, publicKey: true, contentPublicKey: true, contentPublicKeySig: true },
            });
            accountActive = account?.status === 'active';
            if (accountActive && account) {
                const currentness = deriveAccountEncryptionCurrentnessFromRow(account);
                if (currentness.status === 'ready') mode = currentness.currentness.encryptionMode;
                else accountActive = false;
            }
        }
        if (accountActive) {
            // Pair access, source/destination liveness, source mute, and original
            // frontiers were already proved once above for this exact input; batch-read
            // all rule KV rows once instead of re-proving per witness.
            const progressByRuleId = await readSessionFollowRuleProgressesInTx(tx, {
                accountId: destination.accountId,
                rules: followSources.map(witness => witness.rule),
                sourceSessionId: pair.sourceSessionId,
                destinationSessionId: pair.destinationSessionId,
                ...(mode !== undefined ? { mode } : {}),
            });
            for (const witness of followSources) {
                const progress = progressByRuleId.get(witness.rule.ruleId);
                if (!progress) continue;
                if (!nativeAccepted) {
                    if (!mutedOwnWorker && await readMuted({
                        senderSessionId: pair.sourceSessionId, source: { kind: 'rule', ruleId: witness.rule.ruleId },
                    }) !== false) {
                        continue;
                    }
                    if (progress.envelope.inception && originalFrontiers.originalCreatedAt < progress.envelope.inception.createdAt) {
                        continue;
                    }
                }
                // Keep only current reasons from the original union. One removed route
                // cannot veto a surviving route; accepted native custody can also rejoin
                // with no current reason. Fresh source reads retain their own admission.
                admissions.push({ progress });
                privateVotes.push(witness.selectedDelivery);
            }
        }
    }
    const relations = [];
    const followRelations = receipt.followRelations ?? [];
    if (followRelations.length > 0) {
        const edgeByRelation = new Map<string, Awaited<ReturnType<Tx['sessionFollowEdge']['findUnique']>>>();
        if (followRelations.length === 1) {
            const rel = followRelations[0]!.relation;
            edgeByRelation.set(rel, await tx.sessionFollowEdge.findUnique({ where: { destinationSessionId_sourceSessionId_relation: {
                ...pair, relation: rel,
            } } }));
        } else {
            const uniqueRelations = [...new Set(followRelations.map(reason => reason.relation))];
            const loaded = await tx.sessionFollowEdge.findMany({
                where: { destinationSessionId: pair.destinationSessionId, sourceSessionId: pair.sourceSessionId, relation: { in: uniqueRelations } },
            });
            for (const edge of loaded) edgeByRelation.set(edge.relation, edge);
        }
        for (const reason of followRelations) {
            const edge = edgeByRelation.get(reason.relation);
            if (!edge || reason.relation === 'manager' && edge.attachedAt.getTime() !== reason.attachedAt) {
                continue;
            }
            if (!nativeAccepted && !resolveSessionFollowInputSelectedDelivery(delivery, [edge], [])) continue;
            relations.push(edge);
        }
    }
    // An exact owner-assigned question uses its existing admitted input custody,
    // not a permanent worker → ancestor edge or a fabricated private rule.
    const selected = nativeAccepted || suppressed ? null : resolveSessionFollowInputSelectedDelivery(delivery, relations, privateVotes,
        isSessionFollowQuestionHandlerV1(delivery, input.destinationSessionId), mutedOwnWorker);
    const effectiveDelivery = selected === 'wake' ? delivery.delivery : selected;
    if (!nativeAccepted && !effectiveDelivery && !suppressed) return null;
    return { delivery, receipt, admissions, relations, nativeAccepted, effectiveDelivery, source };
}

export async function readOwnFollowReportMute(delivery: SessionFollowInputV1, readMuted: ReturnType<typeof createDeliveryMuteReaderInTx>) {
    return isSessionFollowReport(delivery) && await readOwnWorkerSourceMute(delivery, readMuted);
}

export function isSessionFollowReport(delivery: SessionFollowInputV1): boolean {
    return 'event' in delivery && delivery.event.kind === 'update_posted';
}

export async function readOwnWorkerSourceMute(delivery: SessionFollowInputV1, readMuted: ReturnType<typeof createDeliveryMuteReaderInTx>) {
    if (!('sourceSessionId' in delivery.original)) return false;
    const sourceSessionId = delivery.original.sourceSessionId;
    return await readMuted.disposition({ senderSessionId: sourceSessionId,
        source: { kind: 'session', sessionId: sourceSessionId } }) === 'own_worker';
}

/** The signed offer can ask for less interruption than the current policy permits. */
export function isSessionFollowInputDeliveryAllowed(
    offered: SessionFollowSelectedDeliveryV1, selected: SessionFollowSelectedDeliveryV1 | null,
): boolean {
    return selected !== null && (offered === selected || offered === 'next_turn');
}

/** Private votes are pinned to admitted rule versions; visible relation policy stays current. */
export function resolveSessionFollowInputSelectedDelivery(delivery: SessionFollowInputV1,
    relations: readonly Pick<SessionFollowInputRelation, 'policyJson' | 'relation'>[],
    privateVotes: readonly SessionFollowSelectedDeliveryV1[], questionHandler = false,
    mutedOwnWorker = false): SessionFollowSelectedDeliveryV1 | null {
    const events = 'requestEvents' in delivery ? delivery.requestEvents.map(request => request.event) : [delivery.event];
    const quietReport = mutedOwnWorker && isSessionFollowReport(delivery);
    const selected = mergeSessionFollowSelectedDeliveriesV1([
        ...(!mutedOwnWorker || quietReport ? privateVotes : []),
        ...relations.flatMap(relation => {
            const policy = readStoredPolicy(relation.policyJson);
            return policy ? events.map(event => resolveSessionFollowSelectedDeliveryV1({
                policies: [policy], event, ownWorker: relation.relation === 'manager',
                muted: relation.relation === 'manager' && mutedOwnWorker,
            })) : [];
        }),
        questionHandler ? delivery.delivery : null,
    ]);
    // Other votes for the same report cannot interrupt a lead who muted its worker.
    return quietReport && selected === 'wake' ? 'next_turn' : selected;
}

/** A public input represents one original, never an unbounded current source suffix. */
export function sessionFollowInputFrontiers(delivery: SessionFollowInputV1) {
    const expected = { ...SESSION_FOLLOW_ZERO_FRONTIER_V1 };
    const observed = { ...SESSION_FOLLOW_ZERO_FRONTIER_V1 };
    if ('sourceMessage' in delivery.original) {
        expected.transcriptSeq = delivery.original.sourceMessage.seq - 1;
        observed.transcriptSeq = delivery.original.sourceMessage.seq;
    } else if ('sourceRequests' in delivery.original) {
        expected.agentStateVersion = delivery.original.sourceRequests.agentStateVersion - 1;
        observed.agentStateVersion = delivery.original.sourceRequests.agentStateVersion;
    } else if ('sourceTurn' in delivery.original) {
        observed.turn = delivery.original.sourceTurn;
    }
    return { expected, observed };
}

export type SessionFollowInputRelation = SessionFollowDeliveredColumns & Readonly<{
    destinationSessionId: string; sourceSessionId: string | null; relation: string; attachedAt: Date;
    policyJson: string;
    setByAnotherPerson: boolean;
    sourceKey?: string;
    deliveredWorkflowRunRevision?: number | null;
    deliveredExecutionRunTerminalEventId?: string | null;
}>;

/** Shared settlement for native ACK and indexed late-route rejoin; callers supply actual acceptance. */
export async function settleSessionFollowInputReasonsInTx(tx: Tx, input: Readonly<{
    progresses: readonly SessionFollowRuleProgressAdmission[];
    relations: readonly SessionFollowInputRelation[];
    observed: SessionFollowFrontierV1;
    delivery: SessionFollowInputV1;
    source?: Readonly<{ latestTurnId: string | null }>;
}>): Promise<false | Readonly<{ relationProgressAdvanced: boolean }>> {
    const original = input.delivery.original;
    if (isRunFollowOriginalV1(original)) {
        // Permission originals settle in the existing accepted-input key and
        // provider ACK. They must never advance the Run's terminal cursor.
        if ('permissionRequests' in original) return { relationProgressAdvanced: false };
        let relationProgressAdvanced = false;
        const pendingUpdates: Array<Readonly<{
            destinationSessionId: string;
            sourceKey: string;
            relation: string;
            attachedAt: Date;
            deliveredWorkflowRunRevision: number | null | undefined;
            deliveredExecutionRunTerminalEventId: string | null | undefined;
        }>> = [];
        const seenKeys = new Set<string>();
        let hasDuplicateEdge = false;
        for (const edge of input.relations) {
            if (!edge.sourceKey) return false;
            if ('revision' in original && (edge.deliveredWorkflowRunRevision ?? 0) >= original.revision) continue;
            if ('terminalEventId' in original && edge.deliveredExecutionRunTerminalEventId === original.terminalEventId) continue;
            const pk = `${edge.destinationSessionId}\u0000${edge.sourceKey}\u0000${edge.relation}`;
            if (seenKeys.has(pk)) hasDuplicateEdge = true;
            seenKeys.add(pk);
            pendingUpdates.push({
                destinationSessionId: edge.destinationSessionId,
                sourceKey: edge.sourceKey,
                relation: edge.relation,
                attachedAt: edge.attachedAt,
                deliveredWorkflowRunRevision: edge.deliveredWorkflowRunRevision,
                deliveredExecutionRunTerminalEventId: edge.deliveredExecutionRunTerminalEventId,
            });
        }
        if (pendingUpdates.length === 1 || hasDuplicateEdge) {
            for (const edge of pendingUpdates) {
                const updated = await tx.sessionFollowEdge.updateMany({ where: {
                    destinationSessionId: edge.destinationSessionId, sourceKey: edge.sourceKey,
                    relation: edge.relation, attachedAt: edge.attachedAt,
                    ...('revision' in original ? { deliveredWorkflowRunRevision: edge.deliveredWorkflowRunRevision }
                        : { deliveredExecutionRunTerminalEventId: edge.deliveredExecutionRunTerminalEventId }),
                }, data: 'revision' in original ? { deliveredWorkflowRunRevision: original.revision }
                    : { deliveredExecutionRunTerminalEventId: original.terminalEventId } });
                if (updated.count !== 1) throw new TransactionReplayRequiredError('follow-relation-progress-conflict');
                relationProgressAdvanced = true;
            }
        } else if (pendingUpdates.length > 1) {
            const data = 'revision' in original
                ? { deliveredWorkflowRunRevision: original.revision }
                : { deliveredExecutionRunTerminalEventId: original.terminalEventId };
            for (const chunk of portableQueryChunks({ values: pendingUpdates, bindingsPerValue: 5, fixedBindings: 1 })) {
                const updated = await tx.sessionFollowEdge.updateMany({
                    where: {
                        OR: chunk.map(edge => ({
                            destinationSessionId: edge.destinationSessionId,
                            sourceKey: edge.sourceKey,
                            relation: edge.relation,
                            attachedAt: edge.attachedAt,
                            ...('revision' in original
                                ? { deliveredWorkflowRunRevision: edge.deliveredWorkflowRunRevision }
                                : { deliveredExecutionRunTerminalEventId: edge.deliveredExecutionRunTerminalEventId }),
                        })),
                    },
                    data,
                });
                if (updated.count !== chunk.length) throw new TransactionReplayRequiredError('follow-relation-progress-conflict');
                relationProgressAdvanced = true;
            }
        }
        return { relationProgressAdvanced };
    }
    const waitingTurn = await readExactFollowWaitingTurnInTx(tx, input.delivery);
    const candidateTurn = 'sourceTurn' in original ? original.sourceTurn : waitingTurn;
    const previousTurnIds = [...new Set([
        ...input.progresses.map(progress => progress.delivered.turn?.id),
        ...input.relations.map(edge => edge.deliveredTurnId ?? undefined),
    ].filter((id): id is string => id !== undefined && id !== candidateTurn?.id))];
    let latestTurnId = waitingTurn?.id ?? null;
    const coverage = new Map<string, ReturnType<typeof parseStoredSessionTurnTranscriptAnchors>>();
    if (candidateTurn && previousTurnIds.length && !waitingTurn) {
        const source = input.source ?? await tx.session.findUnique({ where: { id: original.sourceSessionId },
            select: { latestTurnId: true } });
        latestTurnId = source?.latestTurnId ?? null;
        const historicalIds = previousTurnIds.filter(id => id !== latestTurnId);
        if (latestTurnId !== candidateTurn.id && historicalIds.length) {
            for (const ids of portableQueryChunks({ values: [candidateTurn.id, ...historicalIds], bindingsPerValue: 1, fixedBindings: 1 })) {
                const turns = await tx.sessionTurn.findMany({ where: { sessionId: original.sourceSessionId, turnId: { in: [...ids] } },
                    select: { turnId: true, transcriptAnchorsJson: true } });
                for (const turn of turns) coverage.set(turn.turnId, parseStoredSessionTurnTranscriptAnchors(turn.transcriptAnchorsJson));
            }
        }
    }
    const advanceTurn = (current: SessionFollowFrontierV1['turn']) => {
        if (!candidateTurn) return current;
        if (!current || current.id === candidateTurn.id || candidateTurn.id === latestTurnId) return candidateTurn;
        if (current.id === latestTurnId) return current;
        const incoming = coverage.get(candidateTurn.id);
        const delivered = coverage.get(current.id);
        const start = incoming?.startUserMessageSeq ?? incoming?.startSeqInclusive;
        const end = delivered?.endSeqInclusive ?? delivered?.finalAssistantMessageSeq;
        // Turn ids and clocks do not order progress. Only the current
        // producer-selected Turn or strictly later transcript coverage does.
        return start !== undefined && end != null && start > end ? candidateTurn : current;
    };
    const advance = (current: SessionFollowFrontierV1, manager = false) => ({ ...current,
        transcriptSeq: Math.max(current.transcriptSeq, input.observed.transcriptSeq),
        agentStateVersion: Math.max(current.agentStateVersion, input.observed.agentStateVersion),
        ...('sourceTurn' in original || manager && waitingTurn ? { turn: advanceTurn(current.turn) } : {}) });
    if (!await writeSessionFollowRuleProgressesInTx(tx, {
        updates: input.progresses.map(progress => ({ admission: progress, delivered: advance(progress.delivered) })),
    })) {
        throw new TransactionReplayRequiredError('follow-rule-progress-conflict');
    }
    let relationProgressAdvanced = false;
    const seenEdgeKeys = new Set<string>();
    let hasDuplicateEdge = false;
    const bucketsByNextFrontier = new Map<string, {
        next: SessionFollowFrontierV1;
        items: Array<Readonly<{ edge: SessionFollowInputRelation; current: SessionFollowFrontierV1 }>>;
    }>();
    for (const edge of input.relations) {
        const current = readStoredSessionFollowFrontier(edge);
        const next = advance(current, edge.relation === 'manager');
        if (isSessionFollowFrontierEqualV1(current, next)) continue;
        const edgeKey = `${edge.destinationSessionId}\u0000${edge.sourceSessionId ?? ""}\u0000${edge.relation}`;
        if (seenEdgeKeys.has(edgeKey)) hasDuplicateEdge = true;
        seenEdgeKeys.add(edgeKey);
        const nextKey = `${next.transcriptSeq}\u0000${next.readyEventSeq}\u0000${next.agentStateVersion}\u0000${next.turn?.id ?? ""}\u0000${next.turn?.status ?? ""}`;
        const bucket = bucketsByNextFrontier.get(nextKey);
        if (bucket) bucket.items.push({ edge, current });
        else bucketsByNextFrontier.set(nextKey, { next, items: [{ edge, current }] });
    }
    for (const bucket of bucketsByNextFrontier.values()) {
        const data = writeSessionFollowFrontierColumns(bucket.next);
        if (bucket.items.length === 1 || hasDuplicateEdge) {
            for (const { edge, current } of bucket.items) {
                const updated = await tx.sessionFollowEdge.updateMany({
                    where: {
                        destinationSessionId: edge.destinationSessionId,
                        sourceSessionId: edge.sourceSessionId,
                        relation: edge.relation,
                        attachedAt: edge.attachedAt,
                        ...writeSessionFollowFrontierColumns(current),
                    },
                    data,
                });
                if (updated.count !== 1) throw new TransactionReplayRequiredError('follow-relation-progress-conflict');
                relationProgressAdvanced = true;
            }
        } else {
            for (const chunk of portableQueryChunks({ values: bucket.items, bindingsPerValue: 9, fixedBindings: 5 })) {
                const updated = await tx.sessionFollowEdge.updateMany({
                    where: {
                        OR: chunk.map(({ edge, current }) => ({
                            destinationSessionId: edge.destinationSessionId,
                            sourceSessionId: edge.sourceSessionId,
                            relation: edge.relation,
                            attachedAt: edge.attachedAt,
                            ...writeSessionFollowFrontierColumns(current),
                        })),
                    },
                    data,
                });
                if (updated.count !== chunk.length) throw new TransactionReplayRequiredError('follow-relation-progress-conflict');
                relationProgressAdvanced = true;
            }
        }
    }
    return { relationProgressAdvanced };
}

async function readExactFollowWaitingTurnInTx(tx: Tx, delivery: SessionFollowInputV1) {
    if (!('sourceRequests' in delivery.original)) return null;
    const source = await tx.session.findUnique({ where: { id: delivery.original.sourceSessionId },
        select: { latestTurnId: true, latestTurnStatus: true } });
    if (!source?.latestTurnId || source.latestTurnStatus !== 'waiting'
        || !delivery.original.sourceRequests.requests.some(request => request.turnId === source.latestTurnId)) return null;
    const turn = await tx.sessionTurn.findUnique({ where: { sessionId_turnId: {
        sessionId: delivery.original.sourceSessionId, turnId: source.latestTurnId,
    } }, select: { status: true } });
    return turn?.status === 'waiting' ? { id: source.latestTurnId, status: 'waiting' as const } : null;
}

/**
 * Settle an admitted original in the transaction that accepts its provider input
 * or withdraws the parent's already represented Run completion. Stale attachments
 * remain pending, and a lost Follow ACK cannot reoffer the settled occurrence.
 */
export async function settleSessionFollowInputFromReceiptInTx(tx: Tx, input: Readonly<{
    destinationSessionId: string;
    receipt: SessionInputAdmissionReceiptV1;
}>): Promise<void> {
    const delivery = input.receipt.followDeliveryV1;
    if (!delivery) return;
    if ('sourceTurn' in delivery.original && input.receipt.admittedTarget) {
        const accountId = input.receipt.admittedTarget.accountId;
        const readMuted = createDeliveryMuteReaderInTx(tx, { accountId,
            receiver: { kind: 'session', sessionId: input.destinationSessionId } });
        const relations = await admitSessionFollowRelationsForInputInTx(tx, {
            accountId, destinationSessionId: input.destinationSessionId, delivery,
            relations: input.receipt.followRelations ?? [],
            authentication: backgroundDeliveryAuthentication(), admittedOriginal: true, readMuted,
        });
        if (!relations) return;
        const progresses: SessionFollowRuleProgressAdmission[] = [];
        const followSources = input.receipt.followSources ?? [];
        if (followSources.length === 1) {
            const admitted = await admitSessionFollowRuleOccurrenceInTx(tx, { accountId, witness: followSources[0]!, readMuted,
                authority: { kind: 'account', authentication: backgroundDeliveryAuthentication(), admitted: true } });
            if (admitted) progresses.push(admitted.progress);
        } else if (followSources.length > 1) {
            const byPair = new Map<string, typeof followSources[number][]>();
            for (const witness of followSources) {
                const pairKey = `${witness.sourceSessionId}\u0000${witness.destinationSessionId}`;
                const list = byPair.get(pairKey);
                if (list) list.push(witness);
                else byPair.set(pairKey, [witness]);
            }
            const account = await tx.account.findUnique({
                where: { id: accountId },
                select: { status: true, encryptionMode: true, publicKey: true, contentPublicKey: true, contentPublicKeySig: true },
            });
            const currentness = account?.status === 'active' ? deriveAccountEncryptionCurrentnessFromRow(account) : null;
            if (currentness?.status === 'ready') {
                const mode = currentness.currentness.encryptionMode;
                const pairSessionIds = [...new Set([...byPair.values()].flatMap(witnesses => {
                    const first = witnesses[0]!;
                    return [first.sourceSessionId, first.destinationSessionId];
                }))];
                const sessionsById = new Map<string, {
                    id: string;
                    accountId: string;
                    archivedAt: Date | null;
                    publisherGeneration: bigint;
                    encryptionMode: string;
                    seq: number;
                    agentStateVersion: number;
                }>();
                for (const chunk of portableQueryChunks({ values: pairSessionIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                    const loaded = await tx.session.findMany({
                        where: { id: { in: [...chunk] } },
                        select: { id: true, accountId: true, archivedAt: true, publisherGeneration: true, encryptionMode: true, seq: true, agentStateVersion: true },
                    });
                    for (const row of loaded) sessionsById.set(row.id, row);
                }
                for (const witnesses of byPair.values()) {
                    const first = witnesses[0]!;
                    const source = sessionsById.get(first.sourceSessionId) ?? null;
                    const destination = sessionsById.get(first.destinationSessionId) ?? null;
                    if (!source || !destination || destination.accountId !== accountId
                        || source.archivedAt !== null || destination.archivedAt !== null) continue;
                    const pair = { sourceSessionId: source.id, destinationSessionId: destination.id };
                    if (!(await mayInjectSessionContextInTx(tx, {
                        configuringAccountId: accountId, ...pair, authentication: backgroundDeliveryAuthentication(),
                    })).ok) continue;
                    const pairMuted = first.destinationSessionId === input.destinationSessionId
                        ? readMuted
                        : createDeliveryMuteReaderInTx(tx, { accountId, receiver: { kind: 'session', sessionId: destination.id } });
                    if (await pairMuted({ senderSessionId: source.id, source: { kind: 'session', sessionId: source.id } }) !== false) continue;
                    const progressByRuleId = await readSessionFollowRuleProgressesInTx(tx, {
                        accountId,
                        rules: witnesses.map(w => w.rule),
                        destinationSessionId: destination.id,
                        sourceSessionId: source.id,
                        mode,
                    });
                    const frontierCache = new Map<string, Awaited<ReturnType<typeof readSessionFollowOriginalOccurrenceFrontiersInTx>>>();
                    for (const witness of witnesses) {
                        const progress = progressByRuleId.get(witness.rule.ruleId);
                        if (!progress) continue;
                        if (await pairMuted({ senderSessionId: source.id, source: { kind: 'rule', ruleId: witness.rule.ruleId } }) !== false) continue;
                        const occKey = JSON.stringify([witness.sourceMessage ?? null, witness.sourceRequests ?? null, witness.sourceTurn ?? null]);
                        let frontiers = frontierCache.get(occKey);
                        if (frontiers === undefined) {
                            frontiers = await readSessionFollowOriginalOccurrenceFrontiersInTx(tx, {
                                source, publication: null, occurrence: witness, delivered: SESSION_FOLLOW_ZERO_FRONTIER_V1,
                                allowHistoricalRequests: true,
                            });
                            frontierCache.set(occKey, frontiers);
                        }
                        if (!frontiers || progress.envelope.inception && frontiers.originalCreatedAt < progress.envelope.inception.createdAt) continue;
                        progresses.push(progress);
                    }
                }
            }
        }
        await settleSessionFollowInputReasonsInTx(tx, { progresses, relations, delivery,
            observed: sessionFollowInputFrontiers(delivery).observed });
        return;
    }
    if (isRunFollowOriginalV1(delivery.original) && input.receipt.admittedTarget) {
        const relations = await admitSessionFollowRelationsForInputInTx(tx, {
            accountId: input.receipt.admittedTarget.accountId, destinationSessionId: input.destinationSessionId,
            delivery, relations: input.receipt.followRelations ?? [],
            authentication: backgroundDeliveryAuthentication(), admittedOriginal: true,
        });
        if (relations) await settleSessionFollowInputReasonsInTx(tx, {
            progresses: [], relations, delivery, observed: SESSION_FOLLOW_ZERO_FRONTIER_V1,
        });
        return;
    }
    if (!('sourceRequests' in delivery.original)) return;
    const managerReasons = (input.receipt.followRelations ?? []).filter(reason => reason.relation === 'manager');
    if (managerReasons.length === 0) return;
    const edge = await tx.sessionFollowEdge.findUnique({ where: { destinationSessionId_sourceSessionId_relation: {
        destinationSessionId: input.destinationSessionId, sourceSessionId: delivery.original.sourceSessionId, relation: 'manager',
    } } });
    if (!edge) return;
    const edgeAttachedAtMs = edge.attachedAt.getTime();
    const relations: SessionFollowInputRelation[] = [];
    for (const reason of managerReasons) {
        if (edgeAttachedAtMs === reason.attachedAt) relations.push(edge);
    }
    if (!relations.length) return;
    await settleSessionFollowInputReasonsInTx(tx, { progresses: [], relations,
        observed: SESSION_FOLLOW_ZERO_FRONTIER_V1, delivery });
}

export async function encounterSessionFollowRuleOccurrenceInTx(tx: Tx,
    input: Parameters<typeof admitSessionFollowRuleOccurrenceInTx>[1]) {
    const admitted = await admitSessionFollowRuleOccurrenceInTx(tx, input);
    if (!admitted) return null;
    if (!admitted.progress.encountered) {
        if (!await writeSessionFollowRuleProgressInTx(tx, admitted.progress, admitted.baseline)) return null;
        admitted.progress.delivered = admitted.baseline;
        admitted.observed = { ...admitted.observed,
            ...(input.witness.sourceMessage ? { transcriptSeq: input.witness.sourceMessage.seq }
                : input.witness.sourceRequests ? { agentStateVersion: admitted.source.agentStateVersion } : {}) };
    }
    return admitted;
}
