import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { openSessionStoredContent, sealSessionStoredContent } from '@happier-dev/sync-client';
import { admitExactSessionMode } from '@/sync/domains/session/admitExactSessionMode';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { projectSessionUsageWorkEvidence, readCurrentUsageSessionFactRecordV1 } from '@happier-dev/protocol/usage/usageWorkEvidence';
import { getUsageSessionFactRecordAddress, USAGE_SESSION_FACT_KINDS, type UsageSessionFactKindV1 } from '@happier-dev/protocol/usage/usageSessionFactKinds';
import { openCurrentUsageHistoryRecords, persistUsageHistoryFacts } from '@happier-dev/protocol/usage/usageHistoryRead';
import { SESSION_SYSTEM_RECORDS_PROTOCOL_HTTP_HEADER, SESSION_SYSTEM_RECORDS_PROTOCOL_V1_HTTP_HEADER_VALUE,
    SESSION_SYSTEM_RECORDS_BATCH_PATH, SessionSystemRecordStoredBatchUpsertResponseSchema, SessionSystemRecordStoredUpsertResponseSchema,
    type SessionSystemRecordStoredBatchUpsertRequest,
    readSessionSystemRecordErrorCodeV1 } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';
import type { UsageSessionEvidenceResponse, UsageWorkFactRevisions } from '@happier-dev/protocol/usage/usageSessionEvidence';
import type { AccountEncryptionIdentity } from '@happier-dev/sync-client';
import { resolveScopedSessionEncryption } from '@/sync/runtime/orchestration/serverScopedRpc/resolveScopedSessionDataKey';
import type { UsageQueryAccountContext } from './usageQueryResource';
import type { SessionInputEvidence } from './usageQuerySessionInputs';
import type { UsageSessionInput } from '@/sync/domains/usage/usageWorkEvidence';
import { SessionPartsInvalidResponseError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionBatchForAuthority';
import { normalizeSessionAccessProjection } from '@/sync/engine/sessions/normalizeSessionAccessProjection';

type OpeningContext = Parameters<typeof resolveScopedSessionEncryption>[0]['context'];

/** Opens the admitted fact envelope; null requests the ordinary summary projection. */
export async function openUsageCompactInput(input: Readonly<{
    context: UsageQueryAccountContext; opening: OpeningContext;
    row: UsageSessionEvidenceResponse['results'][number]; isCurrent(): boolean;
    /** This operation's Account currentness owner, for the remedy of an unopenable Session. */
    readAccountCurrentness?: () => Promise<AccountEncryptionIdentity>;
    recordKinds?: readonly UsageSessionFactKindV1[];
    /** Work already opened for this finite selection. An incompatible admission needs the full compact row. */
    priorWork?: SessionInputEvidence;
    /** Already-opened summary behind the same admitted Session version. */
    priorFallback?: SessionInputEvidence;
}>): Promise<SessionInputEvidence | null> {
    const compact = input.row.workFacts;
    if (!compact || compact.session.id !== input.row.sessionId) {
        throw new SessionPartsInvalidResponseError();
    }
    const identity = compact.session;
    const requested = input.recordKinds ?? ['work'];
    const access = normalizeSessionAccessProjection({ effectiveAccess: identity.access }) ?? undefined;
    const previous = input.priorWork ?? input.priorFallback;
    const prior = previous?.session.id === identity.id && previous.session.seq === identity.seq
        && previous.session.encryptionMode === identity.encryptionMode
        && previous.callerDataKeyEnvelope === identity.dataEncryptionKey && previous.session.metadataVersion === identity.metadataVersion
        && previous.session.agentStateVersion === identity.agentStateVersion && previous.session.metadataLayoutVersion === identity.metadataLayoutVersion
        && sameStrictJsonValue(previous.session.access, access) ? previous : undefined;
    const priorFact = prior && input.priorWork && readCurrentUsageSessionFactRecordV1(identity, prior.session.usageWorkFactsV1);
    if (input.priorWork && !priorFact) return null;
    const mode = admitExactSessionMode({ reported: identity.encryptionMode,
        serverId: input.context.accountLifetime.scope.serverId, sessionId: identity.id,
        dataEncryptionKey: identity.dataEncryptionKey,
        admittedE2ee: previous?.session.id === identity.id && previous.session.encryptionMode === 'e2ee',
        openedOwnerRecord: null,
    });
    const contentContext = mode === 'plain' ? { mode: 'plain' as const }
        : { mode: 'e2ee' as const, encryption: await resolveScopedSessionEncryption({ context: input.opening,
            sessionId: identity.id, admittedSession: { ...identity, isCurrent: input.isCurrent },
            ...(input.readAccountCurrentness ? { readAccountCurrentness: input.readAccountCurrentness } : {}) }) };
    const facts = await openCurrentUsageHistoryRecords(compact, requested, async content => {
        const opened = await openSessionStoredContent(contentContext, content);
        if (opened.status !== 'ready') throw Object.assign(new Error('Usage Session fact cannot be opened'), {
            code: `usage_work_facts_${opened.status}`,
        });
        return opened.value;
    }, () => new SessionPartsInvalidResponseError());
    if (!facts) return null;
    const work = priorFact ?? facts.find(fact => fact.kind === 'work');
    const coach = facts.find(fact => fact.kind === 'coach');
    const needsCoach = requested.includes('coach');
    const current = work ? { ...work, evidence: { ...work.evidence, ...(needsCoach ? {
        coach: coach?.evidence ?? { compositionCoverage: 'unknown' as const,
            detail: { ...work.evidence.coach?.detail, coverage: 'unknown' as const } },
    } : {}) } } : null;
    if (!current && input.row.turns?.status !== 200) {
        return input.row.turns === undefined && !coach && prior === input.priorFallback && prior?.session.sessionTurns
            && prior.session.updatedAt === identity.updatedAt && prior.session.active === identity.active ? prior : null;
    }
    const revisions = input.row.workFactRevisions;
    const writes = revisions && USAGE_SESSION_FACT_KINDS.filter(kind => (kind === 'work' ? !work : !coach)
        && (revisions[kind] === null || requested.includes(kind)));
    const session: UsageSessionInput = {
        ...current?.session, id: identity.id, serverId: input.context.accountLifetime.scope.serverId,
        seq: identity.seq, createdAt: identity.createdAt, updatedAt: identity.updatedAt, active: identity.active,
        metadataVersion: identity.metadataVersion, agentStateVersion: identity.agentStateVersion,
        metadataLayoutVersion: identity.metadataLayoutVersion, encryptionMode: identity.encryptionMode,
        encryptedContentAvailability: 'ready', access,
        metadata: current?.session?.metadata ?? null, agentState: null,
        ownerMetadata: current?.session?.ownerMetadata ?? null, agentTarget: current?.session?.agentTarget ?? null,
        ...(input.row.turns?.status === 200 ? { sessionTurns: input.row.turns.body }
            : input.priorWork && prior?.session.sessionTurns ? { sessionTurns: prior.session.sessionTurns } : {}),
        ...(current ? { usageWorkFactsV1: current } : {}),
    };
    return { session, callerDataKeyEnvelope: identity.dataEncryptionKey,
        ...(revisions ? { workFactRevisions: revisions, workFactWriteKinds: writes } : {}),
        detail: projectSessionUsageWorkEvidence(session), completeMessageCoverage: current !== null && (!needsCoach || coach !== undefined),
        sessionContextComplete: current?.session !== undefined,
        ...(current ? { messageEvidence: { acceptedInputs: current.evidence.acceptedInputs,
            phaseEvents: current.evidence.phaseEvents, collaboration: current.evidence.collaboration,
            coach: current.evidence.coach } } : {}) };
}

type UsageCompactInputWrite = Readonly<{
    context: UsageQueryAccountContext; opening: OpeningContext; value: SessionInputEvidence;
    signal?: AbortSignal; isCurrent(): boolean;
    readAccountCurrentness?: () => Promise<AccountEncryptionIdentity>;
}>;

async function writeUsageCompactInput(input: UsageCompactInputWrite,
    write: Parameters<typeof persistUsageHistoryFacts>[0]['write'], kinds?: readonly UsageSessionFactKindV1[]): Promise<boolean> {
    if (!input.value.completeMessageCoverage) return false;
    const { session } = input.value;
    const openContentContext = async () => admitExactSessionMode({
        reported: session.encryptionMode === 'plain' ? 'plain' : 'e2ee',
        serverId: input.context.accountLifetime.scope.serverId, sessionId: session.id,
        dataEncryptionKey: input.value.callerDataKeyEnvelope, admittedE2ee: false, openedOwnerRecord: null,
    }) === 'plain' ? { mode: 'plain' as const }
        : { mode: 'e2ee' as const, encryption: await resolveScopedSessionEncryption({ context: input.opening,
            sessionId: session.id, admittedSession: { id: session.id, encryptionMode: 'e2ee',
                dataEncryptionKey: input.value.callerDataKeyEnvelope, viewerRole: session.access?.role ?? 'recipient',
                isCurrent: input.isCurrent },
            ...(input.readAccountCurrentness ? { readAccountCurrentness: input.readAccountCurrentness } : {}) }) };
    let contentContext: ReturnType<typeof openContentContext> | undefined;
    return persistUsageHistoryFacts({
        session, detail: input.value.detail, signal: input.signal, kinds,
        seal: async (payload, contentVersion) => {
            const sealed = await sealSessionStoredContent(await (contentContext ??= openContentContext()), payload, contentVersion);
            if (sealed.status !== 'ready') throw Object.assign(new Error('Usage Session fact cannot be sealed'), { code: 'encryption_material_unavailable' });
            return sealed.content;
        },
        write,
    });
}

/** Explicit History keeps its existing ordered, per-record settlement. */
export async function persistUsageCompactInput(input: UsageCompactInputWrite): Promise<boolean> {
    const { session } = input.value;
    return writeUsageCompactInput(input, async body => {
        const response = await input.context.request(`/v2/sessions/${encodeURIComponent(session.id)}/system-records`, {
            method: 'PUT', headers: { 'Content-Type': 'application/json',
                [SESSION_SYSTEM_RECORDS_PROTOCOL_HTTP_HEADER]: SESSION_SYSTEM_RECORDS_PROTOCOL_V1_HTTP_HEADER_VALUE },
            body: JSON.stringify(body), signal: input.signal,
        });
        const result: unknown = await response.json();
        if (!response.ok) throw Object.assign(new Error('Usage Session fact was not saved'), {
            code: readSessionSystemRecordErrorCodeV1(result) ?? 'usage_work_facts_write_failed',
        });
        if (!answerReader(SessionSystemRecordStoredUpsertResponseSchema).safeParse(result).success) throw new SessionPartsInvalidResponseError();
    });
}

export type UsageCompactInputBatchCandidate = Readonly<{
    value: SessionInputEvidence; revisions: UsageWorkFactRevisions; kinds?: readonly UsageSessionFactKindV1[];
}>;

export async function persistUsageCompactInputBatch(input: Omit<UsageCompactInputWrite, 'value'>
    & Readonly<{ sessions: readonly UsageCompactInputBatchCandidate[] }>): Promise<void> {
    const sessions: SessionSystemRecordStoredBatchUpsertRequest['sessions'] = [];
    for (const { value, revisions, kinds } of input.sessions) {
        if (!input.isCurrent()) return;
        const { id, seq, metadataVersion, agentStateVersion } = value.session;
        if (seq === undefined || metadataVersion === undefined || agentStateVersion === undefined) continue;
        const records: typeof sessions[number]['records'] = [];
        const sealed = await writeUsageCompactInput({ ...input, value }, async record => {
            const kind = record.address.localId === getUsageSessionFactRecordAddress('coach').localId ? 'coach' : 'work';
            records.push({ ...record, expectedRevision: revisions[kind] });
        }, kinds);
        if (sealed && records.length) sessions.push({ sessionId: id, seq, metadataVersion, agentStateVersion, records });
    }
    if (!sessions.length || !input.isCurrent()) return;
    const response = await input.context.request(SESSION_SYSTEM_RECORDS_BATCH_PATH, {
        method: 'PUT', headers: { 'Content-Type': 'application/json',
            [SESSION_SYSTEM_RECORDS_PROTOCOL_HTTP_HEADER]: SESSION_SYSTEM_RECORDS_PROTOCOL_V1_HTTP_HEADER_VALUE },
        body: JSON.stringify({ sessions }), signal: input.signal,
    });
    const result: unknown = await response.json();
    if (!response.ok) throw Object.assign(new Error('Usage Session facts were not saved'), {
        code: readSessionSystemRecordErrorCodeV1(result) ?? 'usage_work_facts_write_failed',
    });
    if (!SessionSystemRecordStoredBatchUpsertResponseSchema.safeParse(result).success) throw new SessionPartsInvalidResponseError();
}
