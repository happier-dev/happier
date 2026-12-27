import { isPublicSessionShareActive } from "@/app/share/publicSessionSharePublication";
import type { Tx } from "@/storage/inTx";
import {
    listCurrentSessionAudienceAccountsInTx,
    resolveEffectiveSessionAccessForSessionsInTx,
    resolveStructuralSessionAccess,
    resolveStructuralSessionAccessForAccountsInTx,
    resolveStructuralSessionAccessForSessionsInTx,
    type EffectiveSessionAccess,
} from "./sessionAccess";
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { SESSION_TRANSCRIPT_PUBLICATION_SELECT } from '@/app/session/sessionTranscriptPublicationPolicy';
import { resolveCurrentSessionRecipientAccountIdsBySessionInTx } from "./sessionRecipients";
import type { SessionAccessAuthentication } from "./sessionAccessAuthentication";
import type { VerifiedEphemeralSessionRunnerPrincipal } from "@happier-dev/protocol/ephemeralRunner/principal";
import { readRunnerActivationAuthenticationInTx } from "@/app/ephemeralRunner/activationAuthentication";
import { resolveResourceGrantAudienceFromFacts, type ResourceGrantStorageAdapter,
    type ResourceGrantAccess, type ResourceGrantAccessFacts } from '@/app/teams/resourceGrantAccess';

/** Structural audience and credential-qualified caller access have separate owners. */
export interface ResourceContextStorageAdapter extends ResourceGrantStorageAdapter {
    resolveConfigurerAccessInTx(tx: Tx, input: Readonly<{
        resourceId: string; actorAccountId: string; authentication: SessionAccessAuthentication;
    }>): Promise<Pick<ResourceGrantAccess, 'level'> | null>;
    resolveConfigurerAccessBatchInTx?(tx: Tx, input: Readonly<{
        resourceIds: readonly string[]; actorAccountId: string; authentication: SessionAccessAuthentication;
        factsById?: ReadonlyMap<string, ResourceGrantAccessFacts>;
    }>): Promise<ReadonlyMap<string, Pick<ResourceGrantAccess, 'level'> | null>>;
    /** A resource owner with other ownership arms supplies its own structural audiences; absent ids are unavailable. */
    readStructuralAudiencesInTx?(tx: Tx, resourceIds: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>>;
    /** Resources without public publication (such as Discussion) omit this port. */
    hasPublicAudienceInTx?(tx: Tx, resourceId: string): Promise<boolean>;
}

export type ContextDisclosureResource =
    | Readonly<{ kind: 'session'; sessionId: string }>
    | Readonly<{ kind: 'resource'; resourceId: string; adapter: ResourceContextStorageAdapter }>;
export type ResourceContextInjectionDecision = Readonly<{ ok: true }> | Extract<SessionContextInjectionDecision, { ok: false }>;

/** Structural audiences by resource id; facts are returned only when the generic grant owner supplied them. */
async function readResourceAudiencesInTx(tx: Tx, adapter: ResourceContextStorageAdapter, resourceIds: readonly string[]): Promise<Readonly<{
    audiences: ReadonlyMap<string, readonly string[]>; factsById?: ReadonlyMap<string, ResourceGrantAccessFacts>;
}>> {
    if (adapter.readStructuralAudiencesInTx) return { audiences: await adapter.readStructuralAudiencesInTx(tx, resourceIds) };
    const factsById = await adapter.readAccessFactsBatchInTx(tx, resourceIds);
    return { audiences: new Map([...factsById].map(([id, facts]) => [id, resolveResourceGrantAudienceFromFacts(facts)] as const)), factsById };
}

async function readResourceAudienceInTx(tx: Tx, resource: Extract<ContextDisclosureResource, { kind: 'resource' }>) {
    if (resource.adapter.readStructuralAudiencesInTx) {
        return (await resource.adapter.readStructuralAudiencesInTx(tx, [resource.resourceId])).get(resource.resourceId) ?? null;
    }
    const facts = await resource.adapter.readAccessFactsInTx(tx, resource.resourceId);
    return facts ? resolveResourceGrantAudienceFromFacts(facts) : null;
}

/** Content disclosure shares Session Follow's custody, public-link and audience policy. */
export async function mayInjectResourceContextInTx(tx: Tx, input: Readonly<{
    configuringAccountId: string;
    authentication: SessionAccessAuthentication;
    source: ContextDisclosureResource;
    destination: ContextDisclosureResource;
    purpose?: 'read';
}>): Promise<ResourceContextInjectionDecision> {
    if (input.destination.kind === 'session') {
        const decisions = await mayInjectContextForSessionDestinationsInTx(tx, {
            ...input, sources: [input.source], destinationSessionIds: [input.destination.sessionId],
        });
        const decision = decisions.get(input.destination.sessionId)!;
        return decision.ok ? { ok: true } : decision;
    }
    return evaluateResourceDestinationInTx(tx, { ...input, destination: input.destination });
}

/** Source-major resource disclosure: one destination Session and audience shared across all source resources. */
export async function mayInjectResourceContextForSourcesInTx(tx: Tx, input: Readonly<{
    configuringAccountId: string;
    authentication: SessionAccessAuthentication;
    source: Readonly<{ resourceIds: readonly string[]; adapter: ResourceContextStorageAdapter }>;
    destinationSessionId: string;
    purpose?: 'read';
}>): Promise<ReadonlyMap<string, ResourceContextInjectionDecision>> {
    const decisions = new Map<string, ResourceContextInjectionDecision>();
    const sourceIds = [...new Set(input.source.resourceIds)];
    if (sourceIds.length === 0) return decisions;
    const [{ audiences: sourceAudiences, factsById }, sessions] = await Promise.all([
        readResourceAudiencesInTx(tx, input.source.adapter, sourceIds),
        readContextSessionsByIdsInTx(tx, [input.destinationSessionId]),
    ]);
    const destination = sessions.get(input.destinationSessionId);
    if (!destination) {
        for (const id of sourceIds) decisions.set(id, { ok: false, reason: 'unavailable' });
        return decisions;
    }
    const existingIds: string[] = [];
    for (const id of sourceIds) {
        if (!sourceAudiences.has(id)) decisions.set(id, { ok: false, reason: 'unavailable' });
        else existingIds.push(id);
    }
    if (existingIds.length === 0) return decisions;

    const [configuringSessionAccess, sourceAccesses] = await Promise.all([
        resolveEffectiveSessionAccessForSessionsInTx(tx, {
            accountId: input.configuringAccountId,
            sessionIds: [destination.id],
            authentication: input.authentication,
        }),
        input.source.adapter.resolveConfigurerAccessBatchInTx
            ? input.source.adapter.resolveConfigurerAccessBatchInTx(tx, {
                resourceIds: existingIds,
                actorAccountId: input.configuringAccountId,
                authentication: input.authentication,
                ...(factsById ? { factsById } : {}),
            })
            : Promise.all(existingIds.map(async resourceId => [resourceId, await input.source.adapter.resolveConfigurerAccessInTx(tx, {
                resourceId, actorAccountId: input.configuringAccountId, authentication: input.authentication,
            })] as const)).then(entries => new Map(entries)),
    ]);
    const configurerMayWrite = configuringSessionAccess.get(destination.id)?.capabilities.submitAgentInput === true;
    const admittedIds: string[] = [];
    for (const id of existingIds) {
        if (!configurerMayWrite || !sourceAccesses.get(id)) {
            decisions.set(id, { ok: false, reason: 'configurer_not_allowed' });
        } else {
            admittedIds.push(id);
        }
    }
    if (admittedIds.length === 0) return decisions;

    const audience = (await resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, {
        sessionIds: [destination.id],
    })).get(destination.id) ?? [];
    const destinationPublic = isPublicSessionShareActive(destination.publicShare);
    for (const id of admittedIds) {
        decisions.set(id, evaluateResourceSourceDisclosure(
            sourceAudiences.get(id)!, audience, destinationPublic, destination.accountId, isOwnersRead(input, destination),
        ));
    }
    return decisions;
}

/** Re-admit disclosure over existing bindings in one transaction. The caller has already admitted the operation. */
export async function evaluateCurrentResourceContextForSessionsInTx(tx: Tx, input: Readonly<{
    source: Extract<ContextDisclosureResource, { kind: 'resource' }>;
    destinationSessionIds: readonly string[];
}>): Promise<ResourceContextInjectionDecision> {
    const sessionIds = [...new Set(input.destinationSessionIds)];
    if (!sessionIds.length) return { ok: true };
    const source = await readResourceAudienceInTx(tx, input.source);
    if (!source) return { ok: false, reason: 'unavailable' };

    const destinations = [];
    for (const ids of portableQueryChunks({ values: sessionIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        destinations.push(...await tx.session.findMany({ where: { id: { in: [...ids] } },
            select: withSessionContentSelect({ id: true, ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
                publicShare: { select: { expiresAt: true } }, account: { select: { status: true } } }),
        }).then(decodeSessionStoredContent));
    }
    if (destinations.length !== sessionIds.length) return { ok: false, reason: 'unavailable' };

    const audiences = await resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, { sessionIds, sessions: destinations });
    const missingAccountIds = new Set<string>();
    const broaderDestinationSessionIds: string[] = [];
    for (const destination of destinations) {
        const decision = evaluateResourceSourceDisclosure(source, audiences.get(destination.id) ?? [],
            isPublicSessionShareActive(destination.publicShare), destination.accountId);
        if (decision.ok) continue;
        if (decision.reason !== 'destination_audience_broader') return decision;
        for (const accountId of decision.missingAccountIds ?? []) missingAccountIds.add(accountId);
        broaderDestinationSessionIds.push(destination.id);
    }
    return broaderDestinationSessionIds.length === 0 ? { ok: true } : {
        ok: false, reason: 'destination_audience_broader', missingAccountIds: [...missingAccountIds].sort(), broaderDestinationSessionIds,
    };
}

async function evaluateResourceDestinationInTx(tx: Tx, input: Readonly<{
    source: ContextDisclosureResource;
    destination: Extract<ContextDisclosureResource, { kind: 'resource' }>;
    configuringAccountId: string;
    authentication: SessionAccessAuthentication;
}>): Promise<ResourceContextInjectionDecision> {
    const { source, destination, authentication, configuringAccountId: accountId } = input;
    const [sourceResource, destinationResource, sourceSession] = await Promise.all([
        source.kind === 'resource' ? readResourceAudienceInTx(tx, source) : null,
        readResourceAudienceInTx(tx, destination),
        source.kind === 'session' ? tx.session.findUnique({ where: { id: source.sessionId }, select: { id: true } }) : null,
    ]);
    if (!destinationResource || (!sourceResource && !sourceSession)) return { ok: false, reason: 'unavailable' };

    const configuringSessionAccess = sourceSession ? await resolveEffectiveSessionAccessForSessionsInTx(tx, {
        accountId, sessionIds: [sourceSession.id], authentication,
    }) : null;
    const [sourceAccess, destinationAccess] = await Promise.all([
        source.kind === 'resource' ? source.adapter.resolveConfigurerAccessInTx(tx, {
            resourceId: source.resourceId, actorAccountId: accountId, authentication,
        }) : null,
        destination.adapter.resolveConfigurerAccessInTx(tx, {
            resourceId: destination.resourceId, actorAccountId: accountId, authentication,
        }),
    ]);
    const configurerMayRead = sourceResource ? sourceAccess !== null
        : sourceSession !== null && configuringSessionAccess?.get(sourceSession.id)?.capabilities.readTranscript === true;
    if (!configurerMayRead || !destinationAccess || destinationAccess.level === 'view') {
        return { ok: false, reason: 'configurer_not_allowed' };
    }

    const audience = destinationResource;
    const destinationPublic = await destination.adapter.hasPublicAudienceInTx?.(tx, destination.resourceId) ?? false;
    if (sourceResource) return evaluateResourceSourceDisclosure(sourceResource, audience, destinationPublic);
    if (!sourceSession) return { ok: false, reason: 'unavailable' };
    const structural = await resolveStructuralSessionAccessForAccountsInTx(tx, { sessionId: sourceSession.id, accountIds: audience });
    return evaluateContextDisclosurePair({ runtimeMayReadSource: true, destinationPublic,
        audienceMayReadSource: audience.every(accountId => structural.get(accountId)?.capabilities.readTranscript === true) });
}

function evaluateResourceSourceDisclosure(source: readonly string[], audience: readonly string[],
    destinationPublic: boolean, runtimeAccountId?: string, ownersRead?: boolean): ResourceContextInjectionDecision {
    const sourceAudience = new Set(source);
    const canReadSource = (accountId: string) => sourceAudience.has(accountId);
    const decision = evaluateContextDisclosurePair({ runtimeMayReadSource: runtimeAccountId === undefined || canReadSource(runtimeAccountId),
        destinationPublic, audienceMayReadSource: audience.every(canReadSource), ownersRead });
    if (decision.ok || decision.reason !== 'destination_audience_broader') return decision;
    return { ...decision, missingAccountIds: audience.filter(accountId => !canReadSource(accountId)) };
}

export type SessionContextInjectionDecision =
    | Readonly<{ ok: true; destinationRuntimeAccountId: string }>
    | Readonly<{
        ok: false;
        reason:
            | "unavailable"
            | "same_session"
            | "configurer_not_allowed"
            | "destination_runtime_not_allowed"
            | "destination_public";
    }>
    | Readonly<{
        ok: false;
        reason: 'destination_audience_broader';
        missingAccountIds?: readonly string[];
        broaderDestinationSessionIds?: readonly string[];
    }>;

type DestinationSession = Readonly<{
    id: string;
    accountId: string;
    publicShare: Readonly<{ expiresAt: Date | null }> | null;
}>;

// Bound each census/batch allocation without imposing a total audience limit.
const AUDIENCE_PAGE_SIZE = 100;

/** One custody/public/audience decision, shared by point and set-oriented reads. */
function evaluateSessionContextPair(destination: DestinationSession, facts: Readonly<{
    runtimeMayReadSource: boolean;
    audienceMayReadSource: boolean;
    ownersRead?: boolean;
}>): SessionContextInjectionDecision {
    const decision = evaluateContextDisclosurePair({ ...facts, destinationPublic: isPublicSessionShareActive(destination.publicShare) });
    return decision.ok ? { ok: true, destinationRuntimeAccountId: destination.accountId } : decision;
}

/**
 * A read in a turn of the Session's own Account opens whatever that Account may read; sharing the Session doesn't limit its
 * owner. Everything else that brings text into a Session (a follow, a quote written into a Discussion) keeps the audience rule.
 */
function isOwnersRead(input: Readonly<{ purpose?: 'read'; configuringAccountId: string; authentication: SessionAccessAuthentication }>,
    destination: Readonly<{ accountId: string }>): boolean {
    return input.purpose === 'read' && input.authentication.contentDisclosureForOwnAccount === true
        && destination.accountId === input.configuringAccountId;
}

/** One disclosure policy for Session and resource adapters; content keys are checked separately. */
export function evaluateContextDisclosurePair(facts: Readonly<{
    runtimeMayReadSource: boolean;
    audienceMayReadSource: boolean;
    destinationPublic: boolean;
    ownersRead?: boolean;
}>): ResourceContextInjectionDecision {
    if (!facts.runtimeMayReadSource) return { ok: false, reason: "destination_runtime_not_allowed" };
    if (facts.ownersRead) return { ok: true };
    if (facts.destinationPublic) return { ok: false, reason: "destination_public" };
    if (!facts.audienceMayReadSource) return { ok: false, reason: "destination_audience_broader" };
    return { ok: true };
}

/** Structural access transitions have no request credential to qualify. */
async function evaluateSessionContextPairInTx(
    tx: Tx,
    sourceSessionId: string,
    destination: DestinationSession,
): Promise<SessionContextInjectionDecision> {
    const runtimeAccess = await resolveStructuralSessionAccess(tx, {
        accountId: destination.accountId,
        sessionId: sourceSessionId,
    });
    const custody = evaluateSessionContextPair(destination, {
        runtimeMayReadSource: runtimeAccess?.capabilities.readTranscript === true,
        audienceMayReadSource: true,
    });
    if (!custody.ok) return custody;

    let afterAccountId: string | undefined;
    for (;;) {
        const audience = await listCurrentSessionAudienceAccountsInTx({
            tx,
            sessionId: destination.id,
            afterAccountId,
            limit: AUDIENCE_PAGE_SIZE,
        });
        const last = audience.at(-1);
        if (!last) break;
        const sourceAccess = await resolveStructuralSessionAccessForAccountsInTx(tx, {
            sessionId: sourceSessionId,
            accountIds: audience.map(({ accountId }) => accountId),
        });
        const decision = evaluateSessionContextPair(destination, {
            runtimeMayReadSource: true,
            audienceMayReadSource: audience.every(({ accountId }) => sourceAccess.get(accountId)?.capabilities.readTranscript === true),
        });
        if (!decision.ok) return decision;
        if (audience.length < AUDIENCE_PAGE_SIZE) break;
        afterAccountId = last.accountId;
    }
    return custody;
}

/**
 * Re-evaluates the content-flow pair from current structural access facts.
 *
 * This is the access-transition entry point: no request credential exists while
 * a grant/audience mutation is being committed, so it deliberately performs no
 * author or runtime-principal check. It still delegates the complete custody,
 * destination-audience and public-link decision to the same pairwise owner used
 * by authoring and runtime admission.
 */
export async function evaluateCurrentSessionContextPairInTx(
    tx: Tx,
    input: Readonly<{
        sourceSessionId: string;
        destinationSessionId: string;
    }>,
): Promise<SessionContextInjectionDecision> {
    if (input.sourceSessionId === input.destinationSessionId) {
        return { ok: false, reason: "same_session" };
    }
    const sessions = await tx.session.findMany({
        where: { id: { in: [input.sourceSessionId, input.destinationSessionId] } },
        select: { id: true, accountId: true, publicShare: { select: { expiresAt: true } } },
    });
    const source = sessions.find(({ id }) => id === input.sourceSessionId);
    const destination = sessions.find(({ id }) => id === input.destinationSessionId);
    if (!source || !destination) return { ok: false, reason: "unavailable" };
    return await evaluateSessionContextPairInTx(
        tx,
        source.id,
        destination,
    );
}

/**
 * Batched sibling of `evaluateCurrentSessionContextPairInTx` for access-transition
 * sweeps over many touching edges. Delegates custody, public-link, and audience
 * checks to the exact same `evaluateSessionContextPair` decision owner.
 */
export async function evaluateCurrentSessionContextPairsInTx(
    tx: Tx,
    pairs: readonly Readonly<{
        sourceSessionId: string;
        destinationSessionId: string;
    }>[],
): Promise<readonly SessionContextInjectionDecision[]> {
    if (pairs.length === 0) return [];
    const uniqueSessionIds = [...new Set(pairs.flatMap(({ sourceSessionId, destinationSessionId }) => [sourceSessionId, destinationSessionId]))];
    const sessionsById = new Map<string, DestinationSession>();
    for (const chunk of portableQueryChunks({ values: uniqueSessionIds, bindingsPerValue: 1 })) {
        const rows = await tx.session.findMany({
            where: { id: { in: [...chunk] } },
            select: { id: true, accountId: true, publicShare: { select: { expiresAt: true } } },
        });
        for (const row of rows) sessionsById.set(row.id, row);
    }

    const decisions: Array<SessionContextInjectionDecision | null> = Array(pairs.length).fill(null);
    const pendingIndexes: number[] = [];
    const candidateSourceIds = new Set<string>();
    const candidateRuntimeAccountIds = new Set<string>();

    for (let index = 0; index < pairs.length; index += 1) {
        const pair = pairs[index]!;
        if (pair.sourceSessionId === pair.destinationSessionId) {
            decisions[index] = { ok: false, reason: "same_session" };
            continue;
        }
        const source = sessionsById.get(pair.sourceSessionId);
        const destination = sessionsById.get(pair.destinationSessionId);
        if (!source || !destination) {
            decisions[index] = { ok: false, reason: "unavailable" };
            continue;
        }
        if (isPublicSessionShareActive(destination.publicShare)) {
            decisions[index] = { ok: false, reason: "destination_public" };
            continue;
        }
        pendingIndexes.push(index);
        candidateSourceIds.add(source.id);
        candidateRuntimeAccountIds.add(destination.accountId);
    }

    if (pendingIndexes.length === 0) {
        return decisions as SessionContextInjectionDecision[];
    }

    const runtimeSourceAccess = await resolveStructuralSessionAccessForSessionsInTx(tx, {
        sessionIds: [...candidateSourceIds],
        accountIds: [...candidateRuntimeAccountIds],
    });

    const audienceCheckIndexes: number[] = [];
    const survivingDestinationIds = new Set<string>();
    const survivingSourceIds = new Set<string>();
    for (const index of pendingIndexes) {
        const pair = pairs[index]!;
        const destination = sessionsById.get(pair.destinationSessionId)!;
        const runtimeMayReadSource = runtimeSourceAccess.get(pair.sourceSessionId)?.get(destination.accountId)?.capabilities.readTranscript === true;
        const custody = evaluateSessionContextPair(destination, {
            runtimeMayReadSource,
            audienceMayReadSource: true,
        });
        if (!custody.ok) {
            decisions[index] = custody;
            continue;
        }
        audienceCheckIndexes.push(index);
        survivingDestinationIds.add(destination.id);
        survivingSourceIds.add(pair.sourceSessionId);
    }

    if (audienceCheckIndexes.length > 0) {
        const audienceByDestination = await resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, {
            sessionIds: [...survivingDestinationIds],
        });
        const allAudienceAccountIds = new Set<string>();
        for (const accounts of audienceByDestination.values()) {
            for (const accountId of accounts) allAudienceAccountIds.add(accountId);
        }
        const audienceSourceAccess = allAudienceAccountIds.size > 0
            ? await resolveStructuralSessionAccessForSessionsInTx(tx, {
                sessionIds: [...survivingSourceIds],
                accountIds: [...allAudienceAccountIds],
            })
            : new Map();
        for (const index of audienceCheckIndexes) {
            const pair = pairs[index]!;
            const destination = sessionsById.get(pair.destinationSessionId)!;
            const audience = audienceByDestination.get(destination.id) ?? [];
            const sourceAccess = audienceSourceAccess.get(pair.sourceSessionId);
            decisions[index] = evaluateSessionContextPair(destination, {
                runtimeMayReadSource: true,
                audienceMayReadSource: audience.every((accountId) => sourceAccess?.get(accountId)?.capabilities.readTranscript === true),
            });
        }
    }

    return decisions as SessionContextInjectionDecision[];
}

/**
 * Authorize one Follow source relation without writing grants, keys or the edge.
 * Both Sessions come from this Home's transaction; execution identity comes only
 * from destination custody. Source-key readiness is a separate runtime decision.
 */
export async function mayInjectSessionContextInTx(
    tx: Tx,
    input: Readonly<{
        configuringAccountId: string;
        sourceSessionId: string;
        destinationSessionId: string;
        authentication: SessionAccessAuthentication;
        purpose?: 'read';
    }>,
): Promise<SessionContextInjectionDecision> {
    const decisions = await mayInjectSessionContextForSourcesInTx(tx, {
        ...input, sourceSessionIds: [input.sourceSessionId],
    });
    return decisions.get(input.sourceSessionId)!;
}

/** One destination's current custody and complete audience, shared by its source set. */
async function readSessionContextSourcesInTx(tx: Tx, input: Readonly<{
    sourceSessionIds: readonly string[];
    destinationSessionId: string;
    purpose?: 'read';
    admission:
        | Readonly<{ kind: 'authoring'; accountId: string; authentication: SessionAccessAuthentication }>
        | Readonly<{ kind: 'runtime'; principal: SessionFollowRuntimePrincipalV1 }>;
}>): Promise<ReadonlyMap<string, SessionContextInjectionDecision>> {
    const decisions = new Map<string, SessionContextInjectionDecision>();
    const requestedIds = [...new Set(input.sourceSessionIds)];
    if (requestedIds.includes(input.destinationSessionId)) decisions.set(input.destinationSessionId, { ok: false, reason: 'same_session' });
    const sourceIds = requestedIds.filter(id => id !== input.destinationSessionId);
    if (!sourceIds.length) return decisions;
    const byId = await readContextSessionsByIdsInTx(tx, [...sourceIds, input.destinationSessionId]);
    const destination = byId.get(input.destinationSessionId);
    const accountId = input.admission.kind === 'authoring' ? input.admission.accountId
        : input.admission.principal.kind === 'destination_runtime'
            ? input.admission.principal.destinationRuntimeAccountId : input.admission.principal.accountId;
    if (!destination || input.admission.kind === 'runtime' && destination.accountId !== accountId) {
        for (const id of sourceIds) decisions.set(id, { ok: false, reason: !destination || !byId.has(id)
            ? 'unavailable' : 'destination_runtime_not_allowed' });
        return decisions;
    }
    const authentication = input.admission.kind === 'authoring' ? input.admission.authentication
        : await resolveSessionFollowRuntimePrincipalAuthenticationInTx(tx, input.admission.principal);
    const access = await resolveEffectiveSessionAccessForSessionsInTx(tx, {
        accountId, authentication, sessionIds: input.admission.kind === 'authoring'
            ? [...byId.keys()] : sourceIds.filter(id => byId.has(id)),
    });
    const admittedIds: string[] = [];
    for (const id of sourceIds) {
        if (!byId.has(id)) decisions.set(id, { ok: false, reason: 'unavailable' });
        else if (input.admission.kind === 'authoring'
            && (access.get(id)?.capabilities.readTranscript !== true || access.get(destination.id)?.capabilities.submitAgentInput !== true)) {
            decisions.set(id, { ok: false, reason: 'configurer_not_allowed' });
        } else admittedIds.push(id);
    }
    if (!admittedIds.length) return decisions;
    const audience = (await resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, { sessionIds: [destination.id] })).get(destination.id) ?? [];
    const sourceAccess = await resolveStructuralSessionAccessForSessionsInTx(tx, {
        sessionIds: admittedIds, accountIds: [...new Set([destination.accountId, ...audience])],
    });
    for (const id of admittedIds) {
        const structural = sourceAccess.get(id);
        decisions.set(id, evaluateSessionContextPair(destination, {
            runtimeMayReadSource: input.admission.kind === 'runtime'
                ? access.get(id)?.capabilities.readTranscript === true
                : structural?.get(destination.accountId)?.capabilities.readTranscript === true,
            audienceMayReadSource: audience.every(account => structural?.get(account)?.capabilities.readTranscript === true),
            ownersRead: input.admission.kind === 'authoring' && isOwnersRead({ purpose: input.purpose,
                configuringAccountId: input.admission.accountId, authentication: input.admission.authentication }, destination),
        }));
    }
    return decisions;
}

/** Source-major authoring uses the same credential and disclosure decisions as a point read. */
export async function mayInjectSessionContextForSourcesInTx(tx: Tx, input: Readonly<{
    configuringAccountId: string; sourceSessionIds: readonly string[]; destinationSessionId: string;
    authentication: SessionAccessAuthentication; purpose?: 'read';
}>): Promise<ReadonlyMap<string, SessionContextInjectionDecision>> {
    return readSessionContextSourcesInTx(tx, { ...input,
        admission: { kind: 'authoring', accountId: input.configuringAccountId, authentication: input.authentication } });
}

/** Current transaction-loaded Follow source ids; no per-edge audience census or retained verdict. */
export async function assertSessionFollowSourceReadsInTx(tx: Tx, input: Readonly<{
    principal: SessionFollowRuntimePrincipalV1; sourceSessionIds: readonly string[]; destinationSessionId: string;
}>): Promise<ReadonlyMap<string, SessionContextInjectionDecision>> {
    return readSessionContextSourcesInTx(tx, { ...input, admission: { kind: 'runtime', principal: input.principal } });
}

async function readContextSessionsByIdsInTx(tx: Tx, sessionIds: readonly string[]): Promise<ReadonlyMap<string, DestinationSession>> {
    const byId = new Map<string, DestinationSession>();
    // Session ids plus Prisma's OFFSET bind stay below the portable provider boundary.
    for (const ids of portableQueryChunks({ values: [...new Set(sessionIds)], bindingsPerValue: 1, fixedBindings: 1 })) {
        const sessions = await tx.session.findMany({ where: { id: { in: [...ids] } },
            select: { id: true, accountId: true, publicShare: { select: { expiresAt: true } } } });
        for (const session of sessions) byId.set(session.id, session);
    }
    return byId;
}

/** Admit these sources in order, sharing the current destination facts and audience across them. */
export async function mayInjectContextForSessionDestinationsInTx(tx: Tx, input: Readonly<{
    configuringAccountId: string;
    sources: readonly [ContextDisclosureResource, ...ContextDisclosureResource[]];
    destinationSessionIds: readonly string[];
    authentication: SessionAccessAuthentication;
    purpose?: 'read';
}>): Promise<ReadonlyMap<string, SessionContextInjectionDecision>> {
    const decisions = new Map<string, SessionContextInjectionDecision>();
    const destinationIds = [...new Set(input.destinationSessionIds)];
    if (destinationIds.length === 0) return decisions;

    const { authentication, configuringAccountId: accountId } = input;
    const sourceSessionIds = input.sources.flatMap(source => source.kind === 'session' ? [source.sessionId] : []);
    const [sessions, sourceResources] = await Promise.all([
        readContextSessionsByIdsInTx(tx, [...sourceSessionIds, ...destinationIds]),
        Promise.all(input.sources.map(source => source.kind === 'resource'
            ? readResourceAudienceInTx(tx, source) : null)),
    ]);
    const pending = new Map<string, DestinationSession>();
    for (const id of destinationIds) {
        const session = sessions.get(id);
        if (session) pending.set(id, session);
        else decisions.set(id, { ok: false, reason: 'unavailable' });
    }
    let configuringSessionAccess: ReadonlyMap<string, EffectiveSessionAccess> | undefined;
    let audiences: ReadonlyMap<string, readonly string[]> | undefined;
    for (const [index, source] of input.sources.entries()) {
        if (pending.size === 0) break;
        const sourceResource = sourceResources[index];
        const sourceSession = source.kind === 'session' ? sessions.get(source.sessionId) : undefined;
        if (!sourceResource && !sourceSession) {
            for (const id of pending.keys()) decisions.set(id, { ok: false, reason: 'unavailable' });
            return decisions;
        }

        configuringSessionAccess ??= await resolveEffectiveSessionAccessForSessionsInTx(tx, {
            accountId, sessionIds: [...sessions.keys()], authentication,
        });
        const configurerMayRead = source.kind === 'resource'
            ? await source.adapter.resolveConfigurerAccessInTx(tx, { resourceId: source.resourceId, actorAccountId: accountId, authentication }) !== null
            : configuringSessionAccess.get(source.sessionId)?.capabilities.readTranscript === true;
        if (!configurerMayRead) {
            for (const id of pending.keys()) decisions.set(id, { ok: false, reason: 'configurer_not_allowed' });
            return decisions;
        }
        if (!audiences) {
            for (const id of pending.keys()) {
                if (configuringSessionAccess.get(id)?.capabilities.submitAgentInput === true) continue;
                decisions.set(id, { ok: false, reason: 'configurer_not_allowed' });
                pending.delete(id);
            }
            if (pending.size === 0) return decisions;
            // Later sources can only narrow the remaining destinations.
            audiences = await resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, { sessionIds: [...pending.keys()] });
        }
        const currentAudiences = audiences;
        const structural = sourceSession ? await resolveStructuralSessionAccessForAccountsInTx(tx, {
            sessionId: sourceSession.id,
            accountIds: [...new Set([...pending.values()].flatMap(destination => [destination.accountId, ...(currentAudiences.get(destination.id) ?? [])]))],
        }) : null;
        for (const destination of pending.values()) {
            const audience = currentAudiences.get(destination.id) ?? [];
            const decision = sourceResource
                ? evaluateResourceSourceDisclosure(sourceResource, audience, isPublicSessionShareActive(destination.publicShare), destination.accountId, isOwnersRead(input, destination))
                : evaluateSessionContextPair(destination, {
                    runtimeMayReadSource: structural?.get(destination.accountId)?.capabilities.readTranscript === true,
                    audienceMayReadSource: audience.every(id => structural?.get(id)?.capabilities.readTranscript === true),
                    ownersRead: isOwnersRead(input, destination),
                });
            if (!decision.ok) {
                decisions.set(destination.id, decision);
                pending.delete(destination.id);
            }
        }
    }
    for (const destination of pending.values()) {
        decisions.set(destination.id, { ok: true, destinationRuntimeAccountId: destination.accountId });
    }
    return decisions;
}

/** Session Follow disallows self-links. Quoted content may use the same Session. */
export async function mayInjectSessionContextForDestinationsInTx(tx: Tx, input: Readonly<{
    configuringAccountId: string;
    sourceSessionId: string;
    destinationSessionIds: readonly string[];
    authentication: SessionAccessAuthentication;
}>): Promise<ReadonlyMap<string, SessionContextInjectionDecision>> {
    const { sourceSessionId, destinationSessionIds } = input;
    const decisions = await mayInjectContextForSessionDestinationsInTx(tx, {
        ...input, sources: [{ kind: 'session', sessionId: sourceSessionId }],
        destinationSessionIds: destinationSessionIds.filter(id => id !== sourceSessionId),
    });
    return destinationSessionIds.includes(sourceSessionId)
        ? new Map<string, SessionContextInjectionDecision>([[sourceSessionId, { ok: false, reason: 'same_session' }], ...decisions])
        : decisions;
}

/**
 * One verified Follow runtime principal. The current member is the ordinary
 * destination runtime admitted through its exact current publisher/Session
 * binding; Lane 13's verified restricted-Runner principal joins this union
 * only when that composed flow lands (Lane 04 Plan 01 §6.7). A raw Account id
 * is never a principal: it must arrive from verified runtime authentication.
 */
export type SessionFollowRuntimePrincipalV1 =
    | Readonly<{
        kind: "destination_runtime";
        destinationRuntimeAccountId: string;
        authentication: SessionAccessAuthentication;
    }>
    | VerifiedEphemeralSessionRunnerPrincipal;

/**
 * Runtime Follow source-read admission (Lane 04 Plan 01 §6.7). `edge` is the
 * transaction-loaded current 09D row, never caller-supplied authorization, and
 * `principal` is the verified runtime principal from the current admission.
 * Admits only the edge's own source, rechecks current destination custody
 * against the principal, and consumes the same shared pairwise calculation as
 * authoring: runtime source read, the complete destination audience, and
 * public-link exclusion. No configuring actor, key readiness, or persisted
 * verdict exists here.
 */
export async function assertSessionFollowSourceReadInTx(
    tx: Tx,
    input: Readonly<{
        principal: SessionFollowRuntimePrincipalV1;
        sourceSessionId: string;
        edge: Readonly<{ sourceSessionId: string; destinationSessionId: string }>;
    }>,
): Promise<SessionContextInjectionDecision> {
    if (input.sourceSessionId === input.edge.destinationSessionId) {
        return { ok: false, reason: "same_session" };
    }
    if (input.sourceSessionId !== input.edge.sourceSessionId) {
        return { ok: false, reason: "unavailable" };
    }
    const decisions = await assertSessionFollowSourceReadsInTx(tx, {
        principal: input.principal, sourceSessionIds: [input.sourceSessionId], destinationSessionId: input.edge.destinationSessionId,
    });
    return decisions.get(input.sourceSessionId)!;
}

/**
 * The credential a runtime Follow principal actually holds.
 *
 * A destination runtime carries the credential its request was admitted with.
 * A Runner holds no request credential of its own: its authority is the
 * activation the creator authorized, so the server-owned activation snapshot is
 * the only honest evidence for it. Synthesizing an evidence-free automation
 * credential here silently denies every restricted-Team source the activation
 * was explicitly authorized to read.
 */
export async function resolveSessionFollowRuntimePrincipalAuthenticationInTx(
    tx: Tx,
    principal: SessionFollowRuntimePrincipalV1,
    env: NodeJS.ProcessEnv = process.env,
): Promise<SessionAccessAuthentication> {
    return principal.kind === "destination_runtime"
        ? principal.authentication
        : await readRunnerActivationAuthenticationInTx(tx, principal, env);
}
