import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { isDeepStrictEqual } from 'node:util';
import { SESSION_FOLLOW_ZERO_FRONTIER_V1, isSessionFollowTurnEqualV1, type SessionFollowFrontierV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowFrontierV1';
import { isSessionFollowStalledOccurrenceCurrentV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceOccurrenceV1';
import { parseSessionFollowRulePhysicalKeyV1, buildSessionFollowRulePhysicalKeyV1, SESSION_FOLLOW_RULE_ACCOUNT_PREFIX_V1, type SessionFollowPersonalProgressRequestV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { mergeSessionFollowSelectedDeliveriesV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import type { SessionFollowSessionPendingObservationV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import type { ReadyAccountEncryptionTransitionFence } from '@/app/encryption/accountEncryptionTransition';
import type { AccountChangePublication } from '@/app/changes/markAccountChanged';
import { mutateReservedAccountScopedKvRowsInTx } from '@/app/kv/reservedAccountScopedKvRow';
import { mayInjectSessionContextInTx } from '@/app/session/access/sessionContextInjection';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { invalidateSessionRelationProjectionsInTx } from '@/app/session/relations/sessionRelationChanges';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { accountFollowRuleRowDomain, listAccountFollowRuleRowsInTx } from './accountFollowRuleService';
import { readSessionFollowRuleProgressesInTx, writeSessionFollowRuleProgressesInTx, type SessionFollowRuleProgressAdmission } from './sessionFollowRuleProgress';
import { createDeliveryMuteReaderInTx } from './sessionDeliveryMuteService';
import { readCurrentSourceSessionFollowFrontier, SESSION_FOLLOW_SOURCE_FRONTIER_SELECT,
    type SessionFollowSourceFrontierRow } from '@/app/session/relations/sessionEdgeFrontier';
import { hasSessionTranscriptPublicationLiveFacts } from '@/app/session/sessionTranscriptPublicationPolicy';

type StalledRuleSelection = Extract<SessionFollowPersonalProgressRequestV1, { kind: 'session_stalled' }>;
type RuleObservation = Extract<SessionFollowSessionPendingObservationV1, { relation: 'rule' }>;
type StalledRuleCandidate = { progress: SessionFollowRuleProgressAdmission;
    stalled: NonNullable<NonNullable<SessionFollowRuleProgressAdmission['envelope']['sources']>[number]['stalled']> };
const sourceSelect = { ...SESSION_FOLLOW_SOURCE_FRONTIER_SELECT, id: true, lastActiveAt: true, archivedAt: true } as const;

/** The private Account executor admits its match; Home never opens its rule. */
export async function admitStalledSessionFollowRulesInTx(tx: Tx, input: Readonly<{
    accountId: string; authentication: SessionAccessAuthentication; selection: StalledRuleSelection;
    fence?: ReadyAccountEncryptionTransitionFence;
}>) {
    const selection = input.selection;
    const [source, destination] = await Promise.all([
        tx.session.findUnique({ where: { id: selection.sourceSessionId }, select: withSessionContentSelect(sourceSelect) }).then(decodeSessionStoredContent),
        tx.session.findUnique({ where: { id: selection.destinationSessionId }, select: { accountId: true, archivedAt: true } }),
    ]);
    if (!source || !hasSessionTranscriptPublicationLiveFacts(source) || destination?.accountId !== input.accountId || destination.archivedAt !== null
        || !isSessionFollowStalledOccurrenceCurrentV1(selection.presence, { ...source, activeAt: source.lastActiveAt.getTime() })
        || !(await mayInjectSessionContextInTx(tx, { authentication: input.authentication, sourceSessionId: source.id,
            destinationSessionId: selection.destinationSessionId, configuringAccountId: input.accountId })).ok)
        return { accepted: false, alreadyRepresented: false };
    const muted = createDeliveryMuteReaderInTx(tx, { accountId: input.accountId,
        receiver: { kind: 'session', sessionId: selection.destinationSessionId } });
    if (await muted({ senderSessionId: source.id, source: { kind: 'session', sessionId: source.id } }) !== false) {
        return { accepted: false, alreadyRepresented: false };
    }
    const progressByRuleId = await readSessionFollowRuleProgressesInTx(tx, {
        accountId: input.accountId,
        rules: selection.rules,
        sourceSessionId: source.id,
        destinationSessionId: selection.destinationSessionId,
        ...(input.fence ? { mode: input.fence.account.currentness.encryptionMode } : {}),
    });
    let accepted = false;
    let alreadyRepresented = true;
    const mutationsByKey = new Map<string, {
        physicalKey: string;
        expectedRevision: number;
        envelope: SessionFollowRuleProgressAdmission['envelope'];
        domain: typeof accountFollowRuleRowDomain;
    }>();
    const turn = { id: selection.presence.turnId, status: 'stalled' as const };
    for (const rule of selection.rules) {
        const progress = progressByRuleId.get(rule.ruleId);
        if (!progress
            || await muted({ senderSessionId: source.id, source: { kind: 'rule', ruleId: rule.ruleId } }) !== false) continue;
        accepted = true;
        if (isSessionFollowTurnEqualV1(progress.delivered.turn, turn)) continue;
        alreadyRepresented = false;
        const stalled = { ruleVersion: rule.ruleVersion, presence: selection.presence, effectiveDelivery: rule.selectedDelivery };
        const previous = progress.envelope.sources?.find(entry => entry.sourceSessionId === source.id);
        if (isDeepStrictEqual(previous?.stalled, stalled)) continue;
        const sources = (progress.envelope.sources ?? []).filter(entry => entry.sourceSessionId !== source.id);
        sources.push({ sourceSessionId: source.id, delivered: progress.delivered, stalled });
        const physicalKey = buildSessionFollowRulePhysicalKeyV1(rule.ruleId);
        mutationsByKey.set(physicalKey, {
            physicalKey,
            expectedRevision: progress.revision,
            envelope: { ...progress.envelope, sources },
            domain: accountFollowRuleRowDomain,
        });
    }
    if (mutationsByKey.size > 0) {
        let publicationPromise: Promise<AccountChangePublication> | undefined;
        const result = await mutateReservedAccountScopedKvRowsInTx(tx, {
            accountId: input.accountId,
            ...(input.fence ? { fence: input.fence } : {}),
            mutations: [...mutationsByKey.values()],
            markChanged: async ({ tx: changedTx }) => {
                publicationPromise ??= (async () => {
                    const changes = await invalidateSessionRelationProjectionsInTx(changedTx, [selection.destinationSessionId]);
                    const change = changes.find(entry => entry.accountId === input.accountId);
                    if (!change) throw new Error('Follow stalled selection requires receiver publication');
                    return change;
                })();
                return publicationPromise;
            },
        });
        if (result.status !== 'updated') throw new TransactionReplayRequiredError('follow-rule-progress-conflict');
    }
    return { accepted, alreadyRepresented: accepted && alreadyRepresented };
}

function collectStalledRuleCandidates(listed: Awaited<ReturnType<typeof listAccountFollowRuleRowsInTx>>, input: Readonly<{
    accountId: string; destinationSessionId?: string; sourceSessionId?: string; includeRepresented?: true;
}>): StalledRuleCandidate[] {
    if (listed.status !== 'listed') return [];
    const candidates: StalledRuleCandidate[] = [];
    for (const row of listed.rows) {
        const envelope = row.envelope;
        const ruleId = parseSessionFollowRulePhysicalKeyV1(row.physicalKey);
        if (!envelope || !ruleId || envelope.receiver.kind !== 'session'
            || input.destinationSessionId && envelope.receiver.sessionId !== input.destinationSessionId) continue;
        for (const entry of envelope.sources ?? []) {
            if (!entry.stalled || entry.stalled.ruleVersion !== envelope.version
                || input.sourceSessionId && entry.sourceSessionId !== input.sourceSessionId
                || !input.includeRepresented && isSessionFollowTurnEqualV1(entry.delivered.turn,
                    { id: entry.stalled.presence.turnId, status: 'stalled' })) continue;
            candidates.push({ progress: { accountId: input.accountId, destinationSessionId: envelope.receiver.sessionId,
                sourceSessionId: entry.sourceSessionId, rule: { ruleId, ruleVersion: envelope.version },
                revision: row.revision, envelope, delivered: entry.delivered, encountered: true }, stalled: entry.stalled });
        }
    }
    return candidates;
}

const STALLED_JSON_MARKER_BYTES = Buffer.from('"stalled"', 'utf8');
const UNICODE_ESCAPE_MARKER_BYTES = Buffer.from('\\u00', 'utf8');

function bufferMayContainStalledEntry(value: Uint8Array | null): boolean {
    if (value === null || value.byteLength === 0) return false;
    const view = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    return view.includes(STALLED_JSON_MARKER_BYTES) || view.includes(UNICODE_ESCAPE_MARKER_BYTES);
}

/**
 * Short-circuits full Account encryption validation and JSON/Zod envelope
 * decoding across all private Follow rules when zero stored rule rows contain a
 * `stalled` marker. Because `collectStalledRuleCandidates` already returns `[]`
 * on any `listAccountFollowRuleRowsInTx` failure, skipping decode when no row
 * can carry a stalled entry preserves exact fail-closed semantics.
 */
async function hasPotentialStalledFollowRulesInTx(tx: Tx, accountId: string): Promise<boolean> {
    if (!tx.userKVStore || typeof tx.userKVStore.findMany !== 'function') return true;
    const rows = await tx.userKVStore.findMany({
        where: {
            accountId,
            key: { startsWith: SESSION_FOLLOW_RULE_ACCOUNT_PREFIX_V1 },
            value: { not: null },
        },
        select: { value: true },
    });
    return rows.some(row => bufferMayContainStalledEntry(row.value));
}

/** Account recovery consumes the same unrepresented stalled selections as receiver observation. */
export async function readPendingStalledSessionFollowReceiverIdsInTx(tx: Tx, input: Readonly<{ accountId: string }>): Promise<string[]> {
    if (!await hasPotentialStalledFollowRulesInTx(tx, input.accountId)) return [];
    const listed = await listAccountFollowRuleRowsInTx(tx, input);
    return [...new Set(collectStalledRuleCandidates(listed, input).map(candidate => candidate.progress.destinationSessionId))];
}

/**
 * Batch-reads live, unrepresented stalled rule candidates across the Account
 * once for reconnect discovery, avoiding per-destination UserKVStore scans.
 */
export async function readPendingStalledSessionFollowSourcesByDestinationInTx(tx: Tx, input: Readonly<{
    accountId: string;
}>): Promise<ReadonlyMap<string, readonly Readonly<{ sourceSessionId: string; ruleId: string }>[]>> {
    const byDestination = new Map<string, Array<Readonly<{ sourceSessionId: string; ruleId: string }>>>();
    if (!await hasPotentialStalledFollowRulesInTx(tx, input.accountId)) return byDestination;
    const candidates = collectStalledRuleCandidates(await listAccountFollowRuleRowsInTx(tx, input), input);
    if (candidates.length === 0) return byDestination;
    const sources = new Map<string, SessionFollowSourceFrontierRow & { id: string; lastActiveAt: Date; archivedAt: Date | null }>();
    for (const ids of portableQueryChunks({ values: [...new Set(candidates.map(entry => entry.progress.sourceSessionId))],
        bindingsPerValue: 1, fixedBindings: 0 })) {
        for (const source of await tx.session.findMany({ where: { id: { in: [...ids] } }, select: withSessionContentSelect(sourceSelect) }).then(decodeSessionStoredContent)) {
            sources.set(source.id, source);
        }
    }
    for (const { progress, stalled } of candidates) {
        const source = sources.get(progress.sourceSessionId);
        if (!source || !hasSessionTranscriptPublicationLiveFacts(source)
            || !isSessionFollowStalledOccurrenceCurrentV1(stalled.presence, { ...source, activeAt: source.lastActiveAt.getTime() })) {
            continue;
        }
        const list = byDestination.get(progress.destinationSessionId);
        const entry = { sourceSessionId: source.id, ruleId: progress.rule.ruleId };
        if (list) list.push(entry);
        else byDestination.set(progress.destinationSessionId, [entry]);
    }
    return byDestination;
}

/** Private progress stays here; runtime readers receive only an aggregate vote. */
export async function readStalledSessionFollowRulesInTx(tx: Tx, input: Readonly<{
    accountId: string; destinationSessionId: string; sourceSessionId?: string; includeRepresented?: true;
    readMuted?: ReturnType<typeof createDeliveryMuteReaderInTx>;
}>) {
    if (!await hasPotentialStalledFollowRulesInTx(tx, input.accountId)) return [];
    const candidates = collectStalledRuleCandidates(await listAccountFollowRuleRowsInTx(tx, input), input);
    if (candidates.length === 0) return [];
    const sources = new Map<string, SessionFollowSourceFrontierRow & { id: string; lastActiveAt: Date; archivedAt: Date | null }>();
    for (const ids of portableQueryChunks({ values: [...new Set(candidates.map(entry => entry.progress.sourceSessionId))],
        bindingsPerValue: 1, fixedBindings: 0 })) {
        for (const source of await tx.session.findMany({ where: { id: { in: [...ids] } }, select: withSessionContentSelect(sourceSelect) }).then(decodeSessionStoredContent)) sources.set(source.id, source);
    }
    const muted = input.readMuted ?? createDeliveryMuteReaderInTx(tx, { accountId: input.accountId,
        receiver: { kind: 'session', sessionId: input.destinationSessionId } });
    const grouped = new Map<string, { observation: RuleObservation; progress: SessionFollowRuleProgressAdmission[] }>();
    for (const { progress, stalled } of candidates) {
        const source = sources.get(progress.sourceSessionId);
        if (!source || !hasSessionTranscriptPublicationLiveFacts(source)
            || !isSessionFollowStalledOccurrenceCurrentV1(stalled.presence, { ...source, activeAt: source.lastActiveAt.getTime() })
            || await muted({ senderSessionId: source.id, source: { kind: 'session', sessionId: source.id } }) !== false
            || await muted({ senderSessionId: source.id, source: { kind: 'rule', ruleId: progress.rule.ruleId } }) !== false) continue;
        const group = grouped.get(source.id);
        if (group) {
            group.observation.effectiveDelivery = mergeSessionFollowSelectedDeliveriesV1([
                group.observation.effectiveDelivery, stalled.effectiveDelivery ])!;
            group.progress.push(progress);
        } else grouped.set(source.id, { observation: { sourceSessionId: source.id, destinationSessionId: input.destinationSessionId,
            relation: 'rule', effectiveDelivery: stalled.effectiveDelivery, presence: stalled.presence,
            // A public Turn fact, not a copy of any private rule's consumption cursor.
            delivered: SESSION_FOLLOW_ZERO_FRONTIER_V1,
            observed: readCurrentSourceSessionFollowFrontier(source) }, progress: [progress] });
    }
    return [...grouped.values()];
}

/** Provider acceptance is checked by the incumbent no-original ACK owner first. */
export async function acknowledgeStalledSessionFollowRulesInTx(tx: Tx,
    progress: readonly SessionFollowRuleProgressAdmission[], consumed: SessionFollowFrontierV1): Promise<void> {
    if (!await writeSessionFollowRuleProgressesInTx(tx, {
        updates: progress.map(entry => ({ admission: entry, delivered: { ...entry.delivered, turn: consumed.turn } })),
    })) {
        throw new TransactionReplayRequiredError('follow-rule-progress-conflict');
    }
}
