import { decodeAutomationSessionLifecycleConfiguration } from './automationSessionLifecycleConfigurationCodec';
import type { Prisma } from '@prisma/client';
import { matchesAutomationSessionLifecycleFilter, type AutomationSessionLifecycleEvent } from '@happier-dev/protocol/automations/automationSessionLifecycle';
import type { SessionUserActionRequiredOccurrenceV1 } from '@happier-dev/protocol/sessions/userActionRequiredOccurrenceV1';
import {
    automationSubjectKeyV1, automationSubjectKeyMatchesV1,
    type AutomationSubjectContextV1,
} from '@happier-dev/protocol/automations/automationSubjectV1';

import { readRetainedSessionMachineBinding } from '@/app/session/messages/sessionInputAdmission';
import { db } from '@/storage/db';
import { getTransactionContext, type Tx } from '@/storage/inTx';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { timeWebLatencyPhase } from '@/utils/webLatencyTrace';
import { resolveCurrentSessionRecipientAccountIdsBySessionInTx } from '@/app/session/access/sessionRecipients';
import { buildSessionUserActionRequiredLifecycleOccurrence, projectSessionLifecycleOccurrenceWithProfile } from './automationSessionLifecycleCause';

export type AutomationSessionLifecycleSourceSubjects = Readonly<{
    sessionId: string;
    ownerAccountId: string;
    contexts: readonly AutomationSubjectContextV1[];
}>;

export type AutomationSessionLifecycleSourceFacts = Readonly<{
    id: string;
    accountId: string;
    projectKey: string | null;
    runtimeMachineTarget: unknown;
    /** Available only to the atomic birth producer, on the current Home. */
    birthMachineId?: string;
    /** The Session's current audience when this transaction already read it; avoids re-querying Session/Account/SessionShare. */
    knownRecipientAccountIds?: readonly string[];
    launchProfileDigest?: string | null;
}>;

/** Consume the producer's existing Session row, without re-reading its write. */
export function projectAutomationSessionLifecycleSourceSubjects(
    serverId: string | null,
    session: AutomationSessionLifecycleSourceFacts,
): AutomationSessionLifecycleSourceSubjects {
    return { sessionId: session.id, ownerAccountId: session.accountId,
        contexts: projectSessionLifecycleContexts(serverId, session) };
}

function projectSessionLifecycleContexts(
    serverId: string | null,
    session: Omit<AutomationSessionLifecycleSourceFacts, 'id'> & { id?: string },
): readonly AutomationSubjectContextV1[] {
    const placement = session.birthMachineId === undefined && session.id !== undefined
        ? readRetainedSessionMachineBinding({ ...session, id: session.id }) : undefined;
    const machineId = session.birthMachineId ?? (placement?.homeId === serverId ? placement?.machineId : undefined);
    return serverId === null ? [] : [
        ...(session.id === undefined ? [] : [{ role: 'operand' as const,
            subject: { kind: 'session' as const, serverId, sessionId: session.id } }]),
        ...(session.projectKey === null ? [] : [{ role: 'context' as const,
            subject: { kind: 'project' as const, serverId, projectKey: session.projectKey } }]),
        ...(machineId === undefined ? [] : [{ role: 'context' as const,
            subject: { kind: 'machine' as const, serverId, machineId } }]),
    ];
}

/** Discover demanded candidate Accounts once; an empty bucket does no ACL work.
 * The source owner consumes its admitted fan-out set. Other candidates resolve
 * visibility and admit in their own short transactions after source commit. */
export function buildAutomationSessionLifecycleSubjectCandidateWheres(
    sources: readonly Pick<AutomationSessionLifecycleSourceSubjects, 'contexts'>[],
    events?: readonly AutomationSessionLifecycleEvent[],
): readonly Prisma.AutomationTriggerWhereInput[] {
    const keysByKind = new Map<string, Set<string>>();
    for (const source of sources) {
        for (const context of source.contexts) {
            const subjectKind = context.subject.kind;
            const subjectKey = automationSubjectKeyV1(context.subject);
            let keys = keysByKind.get(subjectKind);
            if (!keys) keysByKind.set(subjectKind, keys = new Set());
            keys.add(subjectKey);
        }
    }
    const wheres: Prisma.AutomationTriggerWhereInput[] = [];
    // Legacy exact-source rows with null subject columns must migrate before current matching.
    const where: Prisma.AutomationTriggerWhereInput = events ? enabledLifecycleDemandWhere(events) : {
        kind: 'sessionLifecycle', deletedAt: null, definitionEnvelope: { not: null }, automation: { deletedAt: null },
    };
    for (const [subjectKind, keys] of keysByKind) {
        // Each subjectKey uses one bind; kind, subjectKind and Prisma's portable offset are fixed bindings.
        for (const keyChunk of portableQueryChunks({ values: [...keys], bindingsPerValue: 1,
            fixedBindings: 4 + (events ? 2 + events.length : 0) })) {
            wheres.push({
                ...where,
                subjectKind,
                subjectKey: keyChunk.length === 1 ? keyChunk[0]! : { in: [...keyChunk] },
            });
        }
    }
    return wheres;
}

export function buildAutomationSessionLifecycleBroadCandidateWheres(
    broadAutomationIds: readonly string[],
): readonly Prisma.AutomationTriggerWhereInput[] {
    const uniqueAutomationIds = [...new Set(broadAutomationIds)];
    if (uniqueAutomationIds.length === 0) return [];
    const wheres: Prisma.AutomationTriggerWhereInput[] = [];
    // Push kind/subjectKind/subjectKey eligibility into SQL via NOT(OR(...)) so SQLite drives via
    // AutomationTrigger(automationId, enabled, updatedAt) instead of scanning cross-tenant NULL-subject
    // rows, while returning zero non-matching rows over the wire.
    for (const idChunk of portableQueryChunks({ values: uniqueAutomationIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        wheres.push({
            automationId: idChunk.length === 1 ? idChunk[0]! : { in: [...idChunk] },
            deletedAt: null,
            // Legacy exact-source rows also have null subject columns. Their
            // explicit one-time migration must precede current matching.
            definitionEnvelope: { not: null },
            NOT: {
                OR: [
                    { kind: { not: 'sessionLifecycle' } },
                    { subjectKind: { not: null } },
                    { subjectKey: { not: null } },
                ],
            },
        });
    }
    return wheres;
}

export function buildAutomationSessionLifecycleCandidateWheres(params: Readonly<{
    sources: readonly Pick<AutomationSessionLifecycleSourceSubjects, 'contexts'>[];
    broadAutomationIds: readonly string[];
}>): readonly Prisma.AutomationTriggerWhereInput[] {
    return [
        ...buildAutomationSessionLifecycleSubjectCandidateWheres(params.sources),
        ...buildAutomationSessionLifecycleBroadCandidateWheres(params.broadAutomationIds),
    ];
}

function enabledLifecycleDemandWhere(
    events: readonly AutomationSessionLifecycleEvent[],
    audienceAccountIds?: readonly string[],
): Prisma.AutomationTriggerWhereInput {
    return {
        kind: 'sessionLifecycle', enabled: true, deletedAt: null, definitionEnvelope: { not: null },
        automation: { enabled: true, deletedAt: null,
            ...(audienceAccountIds ? { accountId: { in: [...audienceAccountIds] } } : {}) },
        OR: events.map(event => ({ sessionLifecycleEventsJson: { contains: JSON.stringify(event) } })),
    };
}

/** Before placement supplies the exact birth subject, prepare possible enabled birth targets in the audience. */
export async function readNewbornSessionLifecyclePoolCandidates(audienceAccountIds: readonly string[]) {
    const accountChunks = portableQueryChunks({ values: audienceAccountIds, bindingsPerValue: 1, fixedBindings: 5 });
    return (await Promise.all(accountChunks.map(accountIds => db.automationTrigger.findMany({
        where: enabledLifecycleDemandWhere(['sessionStarted'], accountIds),
        select: { id: true, automationId: true, automation: { select: { accountId: true } } },
    })))).flat();
}

/** A committed stall only needs audience and cause reads when its Event has demand.
 * This uses the existing kind/enabled/deleted index and the exact encoded Event token.
 */
export async function hasEnabledAutomationSessionLifecycleDemandInTx(
    tx: Tx,
    event: AutomationSessionLifecycleEvent,
): Promise<boolean> {
    const candidate = await timeWebLatencyPhase('automation.sessionLifecycle.stallDemand', () => tx.automationTrigger.findFirst({
        where: enabledLifecycleDemandWhere([event]),
        select: { id: true },
    }));
    return candidate !== null;
}

const SESSION_LIFECYCLE_CANDIDATE_SELECT = {
    id: true,
    automationId: true,
    enabled: true,
    revision: true,
    sessionLifecycleEventsJson: true,
    sessionLifecycleFilterJson: true,
    sessionLifecyclePolicyKind: true,
    sessionLifecycleMatchCount: true,
    remainingOccurrences: true,
    subjectKind: true,
    subjectKey: true,
    sourceSessionId: true,
    sourceTurnId: true,
    automation: { select: { accountId: true, enabled: true, scopeSessionId: true, workflowDefinitionId: true } },
} as const;
export type SessionLifecycleCandidateRow = Prisma.AutomationTriggerGetPayload<{
    select: typeof SESSION_LIFECYCLE_CANDIDATE_SELECT;
}>;

type PreparedSessionLifecycleCandidates = Readonly<{
    source: AutomationSessionLifecycleSourceSubjects;
    rows: readonly SessionLifecycleCandidateRow[];
}>;
const preparedSessionLifecycleCandidates = Symbol('prepared-session-lifecycle-candidates');
type SessionLifecycleCandidateContext = {
    [preparedSessionLifecycleCandidates]?: Map<string, PreparedSessionLifecycleCandidates>;
};

export type SessionLifecyclePoolDemand =
    | Readonly<{ event: Exclude<AutomationSessionLifecycleEvent, 'userActionRequired'> }>
    | Readonly<{ event: 'userActionRequired'; requests: readonly SessionUserActionRequiredOccurrenceV1[] }>;

/** Prepare only the recipes that could serve the pending publication. The writer still decides admission. */
export async function readSessionLifecyclePoolCandidatesInTx(
    tx: Tx,
    session: AutomationSessionLifecycleSourceFacts,
    demand: SessionLifecyclePoolDemand,
): Promise<readonly SessionLifecycleCandidateRow[]> {
    // The committed terminal mutation confirms which of these the turn really did.
    const events: readonly AutomationSessionLifecycleEvent[] = [
        demand.event,
        ...(demand.event === 'parentTurnFailed' ? ['usageLimitOrAuthFailed' as const] : []),
        ...(demand.event === 'parentTurnCompleted' || demand.event === 'parentTurnFailed' || demand.event === 'parentTurnCancelled'
            ? ['sessionPrUpdated' as const, 'turnCommitted' as const, 'turnTestsFailed' as const, 'contextNearLimit' as const] : []),
        ...(demand.event === 'userActionRequired' && demand.requests.some(request => request.planProposed)
            ? ['planProposed' as const] : []),
    ];
    const [{ rows }] = await readAutomationSessionLifecycleCandidatesInTx(tx, [session], events);
    if (demand.event !== 'userActionRequired') return rows;
    const facts = demand.requests.map(request => projectSessionLifecycleOccurrenceWithProfile(
        buildSessionUserActionRequiredLifecycleOccurrence({ sessionId: session.id, occurrence: request }),
        session.launchProfileDigest,
    ).facts);
    return rows.filter(row => {
        const { definition } = decodeAutomationSessionLifecycleConfiguration(row);
        return facts.some(occurrenceFacts => matchesAutomationSessionLifecycleFilter(definition.filter, occurrenceFacts));
    });
}

/**
 * One source operation prepares its indexed candidates before publication locks.
 * Admission consumes those same row facts; birth and SQLite prepare here directly.
 * This transaction-local projection adds no authority or later currentness check.
 */
export async function readAutomationSessionLifecycleCandidatesInTx(
    tx: Tx,
    sessions: readonly AutomationSessionLifecycleSourceFacts[],
    events?: readonly AutomationSessionLifecycleEvent[],
): Promise<readonly PreparedSessionLifecycleCandidates[]> {
    // A narrowed pool snapshot never populates the publication's unfiltered transaction cache.
    const context = events ? undefined : getTransactionContext(tx, { optional: true }) as SessionLifecycleCandidateContext | undefined;
    const prepared = context ? (context[preparedSessionLifecycleCandidates] ??= new Map()) : new Map<string, PreparedSessionLifecycleCandidates>();
    const missing = sessions.filter(session => !prepared.has(session.id));
    if (missing.length > 0) {
        const serverId = await readCurrentServerIdentityId(process.env, tx);
        const sources = missing.map(session => projectAutomationSessionLifecycleSourceSubjects(serverId, session));
        const knownRecipientsBySession = new Map<string, readonly string[]>();
        const sessionsNeedingRecipientLookup: string[] = [];
        for (const session of missing) {
            if (session.knownRecipientAccountIds !== undefined) {
                knownRecipientsBySession.set(session.id, session.knownRecipientAccountIds);
            } else {
                sessionsNeedingRecipientLookup.push(session.id);
            }
        }
        const recipients = sessionsNeedingRecipientLookup.length > 0
            ? await resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, {
                sessionIds: sessionsNeedingRecipientLookup,
            })
            : new Map<string, readonly string[]>();
        const audienceBySession = new Map(sources.map(source => [source.sessionId,
            new Set([
                source.ownerAccountId,
                ...(knownRecipientsBySession.get(source.sessionId) ?? recipients.get(source.sessionId) ?? []),
            ])]));
        const audienceAccountIds = [...new Set([...audienceBySession.values()].flatMap(ids => [...ids]))];
        const rows = await readSessionLifecycleCandidateRowsInTx(tx, sources, audienceAccountIds, events);
        for (const source of sources) prepared.set(source.sessionId, {
            source,
            rows: rows.filter(row => row.subjectKey === null
                ? audienceBySession.get(source.sessionId)!.has(row.automation.accountId)
                : automationSubjectKeyMatchesV1(row.subjectKey, source.contexts, undefined, row.subjectKind ?? undefined)),
        });
    }
    return sessions.map(session => prepared.get(session.id)!);
}

/** Before a Session row exists, use the same indexed subject/broad census without inventing its identity.
 * These are possible birth facts, not permission or final placement decisions. */
export async function readNewbornAutomationSessionLifecycleCandidatesInTx(
    tx: Tx,
    input: Readonly<{ accountId: string; sessionId?: string; projectKey: string | null; machineIds: readonly string[] }>,
): Promise<readonly SessionLifecycleCandidateRow[]> {
    const serverId = await readCurrentServerIdentityId(process.env, tx);
    const machineIds = [...new Set(input.machineIds)];
    const sources = (machineIds.length > 0 ? machineIds : [undefined]).map(birthMachineId => ({
        contexts: projectSessionLifecycleContexts(serverId, { id: input.sessionId, accountId: input.accountId,
            projectKey: input.projectKey, runtimeMachineTarget: null, birthMachineId }),
    }));
    return readSessionLifecycleCandidateRowsInTx(tx, sources, [input.accountId]);
}

async function readSessionLifecycleCandidateRowsInTx(
    tx: Tx,
    sources: readonly Pick<AutomationSessionLifecycleSourceSubjects, 'contexts'>[],
    audienceAccountIds: readonly string[],
    events?: readonly AutomationSessionLifecycleEvent[],
): Promise<readonly SessionLifecycleCandidateRow[]> {
    return timeWebLatencyPhase('automation.sessionLifecycle.candidates', async () => {
        const broadAutomationIds: string[] = [];
        if (!events) {
            for (const accountChunk of portableQueryChunks({
                values: audienceAccountIds, bindingsPerValue: 1, fixedBindings: 2,
            })) {
                const automations = await tx.automation.findMany({
                    where: {
                        accountId: accountChunk.length === 1 ? accountChunk[0]! : { in: [...accountChunk] },
                        deletedAt: null,
                    },
                    select: { id: true },
                });
                for (const automation of automations) broadAutomationIds.push(automation.id);
            }
        }
        const byId = new Map<string, SessionLifecycleCandidateRow>();
        for (const where of buildAutomationSessionLifecycleSubjectCandidateWheres(sources, events)) {
            const chunkRows = await tx.automationTrigger.findMany({
                where,
                orderBy: { id: 'asc' },
                select: SESSION_LIFECYCLE_CANDIDATE_SELECT,
            });
            for (const row of chunkRows) {
                if (!byId.has(row.id)) byId.set(row.id, row);
            }
        }
        const broadWheres = events ? portableQueryChunks({ values: audienceAccountIds, bindingsPerValue: 1,
            fixedBindings: 4 + events.length }).map(accounts => ({
            ...enabledLifecycleDemandWhere(events, accounts), subjectKind: null, subjectKey: null,
        })) : buildAutomationSessionLifecycleBroadCandidateWheres(broadAutomationIds);
        for (const where of broadWheres) {
            const chunkRows = await tx.automationTrigger.findMany({
                where,
                select: SESSION_LIFECYCLE_CANDIDATE_SELECT,
            });
            for (const row of chunkRows) {
                if (!byId.has(row.id)) byId.set(row.id, row);
            }
        }
        return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    });
}

/** Shared event eligibility for admission and its prospective birth census. */
export function selectsLifecycleEvent(row: SessionLifecycleCandidateRow, event: AutomationSessionLifecycleEvent): boolean {
    return row.enabled && row.automation.enabled
        && decodeAutomationSessionLifecycleConfiguration(row).definition.events.includes(event);
}
