import { openSessionStoredContent, sealSessionStoredContent } from '@happier-dev/sync-client';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { projectSessionUsageWorkEvidence, readCurrentUsageSessionFactRecordV1 } from '@happier-dev/protocol/usage/usageWorkEvidence';
import type { UsageSessionFactKindV1 } from '@happier-dev/protocol/usage/usageSessionFactKinds';
import { openCurrentUsageHistoryRecords, persistUsageHistoryFacts } from '@happier-dev/protocol/usage/usageHistoryRead';
import { SESSION_SYSTEM_RECORDS_PROTOCOL_HTTP_HEADER, SESSION_SYSTEM_RECORDS_PROTOCOL_V1_HTTP_HEADER_VALUE,
    SessionSystemRecordStoredUpsertResponseSchema,
    readSessionSystemRecordErrorCodeV1 } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';
import type { UsageSessionEvidenceResponse } from '@happier-dev/protocol/usage/usageSessionEvidence';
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
}>): Promise<SessionInputEvidence | null> {
    const compact = input.row.workFacts;
    if (!compact || compact.session.id !== input.row.sessionId) {
        throw new SessionPartsInvalidResponseError();
    }
    const identity = compact.session;
    const requested = input.recordKinds ?? ['work'];
    const access = normalizeSessionAccessProjection({ effectiveAccess: identity.access }) ?? undefined;
    const prior = input.priorWork;
    const priorFact = prior && readCurrentUsageSessionFactRecordV1(identity, prior.session.usageWorkFactsV1);
    if (prior && (!priorFact || prior.session.id !== identity.id || prior.session.encryptionMode !== identity.encryptionMode
        || prior.callerDataKeyEnvelope !== identity.dataEncryptionKey || prior.session.metadataVersion !== identity.metadataVersion
        || prior.session.agentStateVersion !== identity.agentStateVersion || prior.session.metadataLayoutVersion !== identity.metadataLayoutVersion
        || !sameStrictJsonValue(prior.session.access, access))) return null;
    const contentContext = identity.encryptionMode === 'plain' ? { mode: 'plain' as const }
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
    if (!current && input.row.turns?.status !== 200) return null;
    const session: UsageSessionInput = {
        ...current?.session, id: identity.id, serverId: input.context.accountLifetime.scope.serverId,
        seq: identity.seq, createdAt: identity.createdAt, updatedAt: identity.updatedAt, active: identity.active,
        metadataVersion: identity.metadataVersion, agentStateVersion: identity.agentStateVersion,
        metadataLayoutVersion: identity.metadataLayoutVersion, encryptionMode: identity.encryptionMode,
        encryptedContentAvailability: 'ready', access,
        metadata: current?.session?.metadata ?? null, agentState: null,
        ownerMetadata: current?.session?.ownerMetadata ?? null, agentTarget: current?.session?.agentTarget ?? null,
        ...(input.row.turns?.status === 200 ? { sessionTurns: input.row.turns.body }
            : prior?.session.sessionTurns ? { sessionTurns: prior.session.sessionTurns } : {}),
        ...(current ? { usageWorkFactsV1: current } : {}),
    };
    return { session, callerDataKeyEnvelope: identity.dataEncryptionKey,
        detail: projectSessionUsageWorkEvidence(session), completeMessageCoverage: current !== null && (!needsCoach || coach !== undefined),
        sessionContextComplete: current?.session !== undefined,
        ...(current ? { messageEvidence: { acceptedInputs: current.evidence.acceptedInputs,
            phaseEvents: current.evidence.phaseEvents, collaboration: current.evidence.collaboration,
            coach: current.evidence.coach } } : {}) };
}

/** The read-once boundary already holds opened bodies and the Session's existing encryption owner. */
export async function persistUsageCompactInput(input: Readonly<{
    context: UsageQueryAccountContext; opening: OpeningContext; value: SessionInputEvidence;
    signal?: AbortSignal; isCurrent(): boolean;
    readAccountCurrentness?: () => Promise<AccountEncryptionIdentity>;
}>): Promise<boolean> {
    if (!input.value.completeMessageCoverage) return false;
    const { session } = input.value;
    const openContentContext = async () => session.encryptionMode === 'plain' ? { mode: 'plain' as const }
        : { mode: 'e2ee' as const, encryption: await resolveScopedSessionEncryption({ context: input.opening,
            sessionId: session.id, admittedSession: { id: session.id, encryptionMode: 'e2ee',
                dataEncryptionKey: input.value.callerDataKeyEnvelope, viewerRole: session.access?.role ?? 'recipient',
                isCurrent: input.isCurrent },
            ...(input.readAccountCurrentness ? { readAccountCurrentness: input.readAccountCurrentness } : {}) }) };
    let contentContext: ReturnType<typeof openContentContext> | undefined;
    return persistUsageHistoryFacts({
        session, detail: input.value.detail, signal: input.signal,
        seal: async payload => {
            const sealed = await sealSessionStoredContent(await (contentContext ??= openContentContext()), payload);
            if (sealed.status !== 'ready') throw Object.assign(new Error('Usage Session fact cannot be sealed'), { code: 'encryption_material_unavailable' });
            return sealed.content;
        },
        write: async body => {
            const response = await input.context.request(`/v2/sessions/${encodeURIComponent(session.id)}/system-records`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json',
                    [SESSION_SYSTEM_RECORDS_PROTOCOL_HTTP_HEADER]: SESSION_SYSTEM_RECORDS_PROTOCOL_V1_HTTP_HEADER_VALUE },
                body: JSON.stringify(body), signal: input.signal,
            });
            const result: unknown = await response.json();
            if (!response.ok) throw Object.assign(new Error('Usage Session fact was not saved'), {
                code: readSessionSystemRecordErrorCodeV1(result) ?? 'usage_work_facts_write_failed',
            });
            if (!SessionSystemRecordStoredUpsertResponseSchema.safeParse(result).success) throw new SessionPartsInvalidResponseError();
        },
    });
}
