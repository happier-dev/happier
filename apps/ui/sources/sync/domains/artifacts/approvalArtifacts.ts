import { readOpenWorkflowPublicationApprovalTargetV1,
    type ParsedApprovalArtifactBodyV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { isPluginDevLoopActionIdV1, SESSION_PENDING_SEND_NOW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { APPROVAL_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';

import type { DecryptedArtifact } from './artifactTypes';
import { hasOpenApprovalInboxCandidate, readAdmittedApprovalArtifactBody, readOpenApprovalInboxArtifact,
    readApprovalArtifactHeaderReferenceFacts, collectApprovalLinkedSessionReferences,
    type SessionReferenceFact, type OpenApprovalSessionReference, type OpenApprovalInboxEntry,
    readDiscussionRequesterApprovalFact, type ApprovalDiscussionAddress, type DiscussionRequesterApproval,
    type OpenApprovalArtifactForSession, type OpenApprovalAttentionArtifactForSession } from './approvalArtifactAdmission';
export { isInboxApprovalRowCandidate, isOpenApprovalInboxArtifact, listOpenApprovalInboxArtifactHydrationRequests,
    readOpenApprovalDiscussionAttention, type OpenApprovalDiscussionAttention, type OpenApprovalSessionReference,
    type OpenApprovalArtifactForSession, type OpenApprovalAttentionArtifactForSession,
    type ApprovalDiscussionAddress, type DiscussionRequesterApproval } from './approvalArtifactAdmission';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

export function isBuiltInOpenApprovalArtifactForSession(
    entry: OpenApprovalAttentionArtifactForSession,
): entry is OpenApprovalArtifactForSession {
    return entry.artifact.header?.kind === APPROVAL_ARTIFACT_KINDS_V1.builtIn;
}

function readString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

type AdmittedApprovalArtifactSnapshot = Readonly<{
    parsed: ParsedApprovalArtifactBodyV1 | null;
    subjectKey: string | null;
    sessionEntry: OpenApprovalAttentionArtifactForSession | null;
    references: readonly SessionReferenceFact[];
}>;

type ApprovalArtifactSnapshot = {
    sourceServerId: DecryptedArtifact['sourceServerId'];
    header: NonNullable<DecryptedArtifact['header']>;
    sessions: DecryptedArtifact['sessions'];
    body: string | null;
    headerReferences: readonly SessionReferenceFact[];
    admitted?: AdmittedApprovalArtifactSnapshot;
};

const approvalArtifactSnapshots = new WeakMap<DecryptedArtifact, ApprovalArtifactSnapshot>();

function readApprovalArtifactProjection(artifact: DecryptedArtifact): ApprovalArtifactSnapshot | null {
    const header = artifact.header;
    if (!header) return null;
    const body = typeof artifact.body === 'string' ? artifact.body : null;
    const previous = approvalArtifactSnapshots.get(artifact);
    if (previous?.header === header && previous.sessions === artifact.sessions && previous.body === body
        && previous.sourceServerId === artifact.sourceServerId) return previous;
    // These are facts, not authorization: portable Home aliases/membership stay in the live matcher.
    // The authenticated read Home owns the inventory relationship. A daemon-local
    // profile name inside the unchanged request is not a browser routing alias.
    // Older projections without that read fact retain their existing Home matcher.
    const snapshot: ApprovalArtifactSnapshot = { sourceServerId: artifact.sourceServerId, header, sessions: artifact.sessions, body,
        headerReferences: readApprovalArtifactHeaderReferenceFacts(artifact) };
    approvalArtifactSnapshots.set(artifact, snapshot);
    return snapshot;
}

function readApprovalArtifactSnapshot(artifact: DecryptedArtifact): AdmittedApprovalArtifactSnapshot | null {
    const snapshot = readApprovalArtifactProjection(artifact);
    if (!snapshot) return null;
    if (snapshot.admitted) return snapshot.admitted;
    const { parsed, subjectKey, sessionEntry } = readAdmittedApprovalArtifactBody(artifact)!;
    snapshot.admitted = { parsed, subjectKey, sessionEntry,
        references: collectApprovalLinkedSessionReferences(snapshot, parsed) };
    return snapshot.admitted;
}

/** Management links to the ordinary request; its captured operands and Inbox retain decision authority. */
export function listOpenPluginApprovalArtifactsForMachine(
    artifacts: Iterable<DecryptedArtifact>,
    target: Readonly<{ serverId: string; accountId: string; machineId: string }>,
): readonly OpenApprovalArtifactForSession[] {
    const selected: OpenApprovalArtifactForSession[] = [];
    for (const artifact of artifacts) {
        if (typeof artifact.header?.actionId !== 'string' || !isPluginDevLoopActionIdV1(artifact.header.actionId)) continue;
        const parsed = readOpenApprovalInboxArtifact(artifact);
        if (parsed?.family !== 'built_in' || parsed.request.v !== 2) continue;
        const origin = parsed.request.executionOriginV1;
        if (origin.machineId !== target.machineId || origin.accountId !== target.accountId
            || !areServerProfileIdentifiersEquivalent(origin.serverIdentityId ?? origin.serverId, target.serverId)) continue;
        const input = getActionSpec(artifact.header.actionId).inputSchema.safeParse(parsed.request.actionArgs);
        if (!input.success) continue;
        const args = input.data;
        if (args && typeof args === 'object' && 'machineId' in args
            && args.machineId !== undefined && args.machineId !== target.machineId) continue;
        selected.push({ artifact: { id: artifact.id, header: artifact.header }, approval: parsed.request });
    }
    return selected;
}

/**
 * A pending Agent request joined to the Discussion message that asked it. The admitted cause
 * (`executionOriginV1.actionRequestAttributionV1`) is the only source of the link. Shared requester
 * confirmations also retain their decided receipt; ordinary requests use the existing approval UI.
 */
function readDiscussionRequesterApproval(
    artifact: DecryptedArtifact,
    discussion: ApprovalDiscussionAddress,
): DiscussionRequesterApproval | null {
    const fact = readDiscussionRequesterApprovalFact(artifact);
    if (!fact || fact.discussion.discussionId !== discussion.discussionId
        || !areServerProfileIdentifiersEquivalent(fact.discussion.serverId, discussion.serverId)) return null;
    return fact;
}

export function listDiscussionRequesterApprovals(
    artifacts: readonly DecryptedArtifact[],
    discussion: ApprovalDiscussionAddress,
): DiscussionRequesterApproval[] {
    return artifacts.flatMap((artifact) => {
        const entry = readDiscussionRequesterApproval(artifact, discussion);
        return entry ? [entry] : [];
    }).sort((left, right) => left.parsed.request.createdAtMs - right.parsed.request.createdAtMs
        || left.artifact.id.localeCompare(right.artifact.id));
}

/** Exact Run requests, admitted by the same body/header owner as Inbox. */
export function readOpenWorkflowPublicationApprovalId(
    artifact: DecryptedArtifact,
    target: Readonly<{ serverId: string; runId: string }>,
): string | null {
    const publication = readOpenWorkflowPublicationApprovalTargetV1(readOpenApprovalInboxArtifact(artifact));
    return publication?.runId === target.runId && areServerProfileIdentifiersEquivalent(publication.serverId, target.serverId)
        ? artifact.id : null;
}

function createTargetReferenceMatcher(
    target: SessionAddress | string,
    knownSessionAddresses: readonly SessionAddress[],
): (fact: Pick<SessionReferenceFact, 'reference' | 'addressKey'>) => boolean {
    if (typeof target === 'string') {
        const trimmedTarget = target.trim();
        return (fact) => {
            const reference = fact.reference;
            if (reference.kind !== 'exact') return false;
            return (fact.addressKey ??= sessionAddressKey(reference.address)) === trimmedTarget;
        };
    }
    let legacyMatchesTarget: boolean | undefined;
    const matchesLegacyTarget = (): boolean => {
        if (legacyMatchesTarget !== undefined) return legacyMatchesTarget;
        let singleScope: string | null = null;
        for (const address of knownSessionAddresses) {
            if (address.sessionId !== target.sessionId) continue;
            const scopeId = resolveServerProfileScopeIdForIdentifier(address.serverId);
            if (singleScope === null) singleScope = scopeId;
            else if (singleScope !== scopeId) {
                legacyMatchesTarget = false;
                return false;
            }
        }
        legacyMatchesTarget = singleScope !== null
            && singleScope === resolveServerProfileScopeIdForIdentifier(target.serverId);
        return legacyMatchesTarget;
    };
    return (fact) => {
        const reference = fact.reference;
        if (reference.kind === 'exact') {
            return reference.address.sessionId === target.sessionId
                && areServerProfileIdentifiersEquivalent(reference.address.serverId, target.serverId);
        }
        return reference.sessionId === target.sessionId && matchesLegacyTarget();
    };
}

/** Read demand only; admission still requires the strict body/header reader. */
export function listApprovalArtifactIdsNeedingHydrationForSession(
    artifacts: readonly DecryptedArtifact[],
    target: SessionAddress,
    knownSessionAddresses: readonly SessionAddress[],
    actionIds?: readonly string[],
    includeHydrated = false,
): string[] {
    const allowedActionIds = actionIds ? new Set(actionIds) : null;
    const matchesTarget = createTargetReferenceMatcher(target, knownSessionAddresses);
    const ids: string[] = [];
    for (const artifact of artifacts) {
        if (artifact.draft === true || !artifact.isDecrypted || artifact.embeddedPublicApproval) continue;
        if (allowedActionIds && (typeof artifact.header?.actionId !== 'string' || !allowedActionIds.has(artifact.header.actionId))) continue;
        // A contributed Action's settled failure is said from its body; a finished one says nothing more.
        const settledTargetFailure = artifact.header?.kind === APPROVAL_ARTIFACT_KINDS_V1.targetAction
            && (artifact.header.approvalStatus === 'failed' || artifact.header.approvalStatus === 'outcome_unknown');
        if ((artifact.header?.kind !== APPROVAL_ARTIFACT_KINDS_V1.builtIn && !settledTargetFailure)
            || (!includeHydrated && artifact.body !== undefined)) continue;
        if (readApprovalArtifactProjection(artifact)?.headerReferences.some(matchesTarget)) {
            ids.push(artifact.id);
        }
    }
    return ids;
}

/**
 * An approval body's declaration that its request keeps rendering in the transcript after it is
 * decided (its receipt, or its declined line). Contributed by the body owner; the projection never
 * reads Action ids.
 */
export type ApprovalSettledPresentation = (approval: ApprovalRequest, decidingHere?: boolean) => boolean;

export function listOpenApprovalArtifactsForSession(
    artifacts: readonly DecryptedArtifact[],
    target: SessionAddress | string,
    options?: Readonly<{ knownSessionAddresses?: readonly SessionAddress[] }>,
): OpenApprovalAttentionArtifactForSession[] {
    return listSessionApprovalArtifacts(artifacts, target, options?.knownSessionAddresses ?? [], null);
}

function readComposerPendingOperand(
    approval: ApprovalRequest,
    matchesTarget: ReturnType<typeof createTargetReferenceMatcher>,
): string | null {
    // Settlement discards the queued item ID. The admitted input binding can
    // still prove equality of the exact request, including its delivery intent.
    if (approval.actionId !== SESSION_PENDING_SEND_NOW_ACTION_ID_V1
        || approval.v !== 2 || !approval.requestInputDigest
        || approval.decision?.narrowedInput !== undefined) return null;
    const origin = approval.executionOriginV1;
    const sessionId = origin.target?.kind === 'session' ? origin.target.sessionId : origin.sessionId;
    const serverId = origin.serverIdentityId ?? origin.serverId;
    return sessionId && matchesTarget({ reference: { kind: 'exact', address: { serverId, sessionId } } })
        ? approval.requestInputDigest : null;
}

export function listComposerApprovalArtifactsForSession(
    artifacts: readonly DecryptedArtifact[],
    target: SessionAddress | string,
    options?: Readonly<{
        knownSessionAddresses?: readonly SessionAddress[];
        settledPresentations?: readonly ApprovalSettledPresentation[];
        /** Requests this App is still answering. */
        decidingHere?: Pick<ReadonlySet<string>, 'has'>;
    }>,
): OpenApprovalAttentionArtifactForSession[] {
    const presentations = options?.settledPresentations ?? [];
    const knownSessionAddresses = options?.knownSessionAddresses ?? [];
    if (presentations.length === 0) return listSessionApprovalArtifacts(artifacts, target, knownSessionAddresses, null);
    const matchesTarget = createTargetReferenceMatcher(target, knownSessionAddresses);
    const latestSuccessByOperand = new Map<string, number>();
    const visible = listSessionApprovalArtifacts(artifacts, target, knownSessionAddresses, (approval, artifactId) => {
        // The person approved a contributed Action here, so its settled failure is said here too. When its window was
        // gone or it was canceled, the press itself already said so.
        if ('kind' in approval) return approval.execution?.ok === false
            && approval.execution.errorCode !== 'approval_origin_unavailable' && approval.execution.errorCode !== 'approval_canceled';
        if (approval.actionId === SESSION_PENDING_SEND_NOW_ACTION_ID_V1 && approval.status === 'executed'
            && approval.execution?.ok === true) {
            const result = approval.execution.result;
            if (result && typeof result === 'object' && 'type' in result && result.type === 'committed') {
                const operand = readComposerPendingOperand(approval, matchesTarget);
                if (operand !== null) {
                    latestSuccessByOperand.set(operand, Math.max(latestSuccessByOperand.get(operand) ?? -Infinity, approval.createdAtMs));
                }
            }
        }
        return presentations.some(presents => presents(approval, options?.decidingHere?.has(artifactId)));
    });
    if (latestSuccessByOperand.size === 0) return visible;
    return visible.filter(({ approval }) => {
        if ('kind' in approval || approval.status !== 'failed' || approval.execution?.ok !== false
            || approval.execution.errorCode === 'approval_stale'
            || approval.execution.errorCode === 'approval_origin_unavailable') return true;
        const operand = readComposerPendingOperand(approval, matchesTarget);
        const latestSuccess = operand === null ? undefined : latestSuccessByOperand.get(operand);
        return latestSuccess === undefined || latestSuccess <= approval.createdAtMs;
    });
}

/**
 * The transcript's approvals: every open request, plus settled requests whose body declares a
 * settled presentation. Counts, badges and the composer keep the open projection above.
 */
export function listTranscriptApprovalArtifactsForSession(
    artifacts: readonly DecryptedArtifact[],
    target: SessionAddress | string,
    options?: Readonly<{
        knownSessionAddresses?: readonly SessionAddress[];
        settledPresentations?: readonly ApprovalSettledPresentation[];
        /** Requests this App is still answering. */
        decidingHere?: Pick<ReadonlySet<string>, 'has'>;
    }>,
): OpenApprovalArtifactForSession[] {
    const presentations = options?.settledPresentations ?? [];
    return listSessionApprovalArtifacts(artifacts, target, options?.knownSessionAddresses ?? [],
        presentations.length > 0 ? (approval, artifactId) => !('kind' in approval)
            && presentations.some((presents) => presents(approval, options?.decidingHere?.has(artifactId))) : null)
        .filter(isBuiltInOpenApprovalArtifactForSession);
}

function listSessionApprovalArtifacts(
    artifacts: readonly DecryptedArtifact[],
    target: SessionAddress | string,
    knownSessionAddresses: readonly SessionAddress[],
    keepsSettled: ((approval: OpenApprovalAttentionArtifactForSession['approval'], artifactId: string) => boolean) | null,
): OpenApprovalAttentionArtifactForSession[] {
    if (typeof target === 'string' && !target.trim()) return [];
    const matchesTarget = createTargetReferenceMatcher(target, knownSessionAddresses);

    return artifacts.flatMap((artifact) => {
        if (artifact.header?.kind !== APPROVAL_ARTIFACT_KINDS_V1.builtIn
            && artifact.header?.kind !== APPROVAL_ARTIFACT_KINDS_V1.targetAction) return [];
        const publicApproval = artifact.embeddedPublicApproval;
        if (!publicApproval && !hasOpenApprovalInboxCandidate(artifact) && !keepsSettled) return [];
        // The strict reader requires the body's Session binding to match this
        // index. Unrelated headers cannot admit a body for this Session; avoid
        // reparsing every Account approval when its inventory changes.
        const snapshot = readApprovalArtifactProjection(artifact);
        if (!snapshot?.headerReferences.some(matchesTarget)) return [];
        if (publicApproval) {
            // The common card view expects a subjects array. Public reads only
            // supply check presentation, so no private subjects reach the card.
            const approval: OpenApprovalAttentionArtifactForSession['approval'] = 'kind' in publicApproval || publicApproval.v === 2
                ? { ...publicApproval, automaticChecks: publicApproval.automaticChecks
                    ? { ...publicApproval.automaticChecks, subjects: [] } : undefined }
                : publicApproval;
            return [{ artifact: { id: artifact.id, header: artifact.header }, approval }];
        }
        const open = readOpenApprovalInboxArtifact(artifact);
        if (!open && !keepsSettled) return [];
        const admitted = readApprovalArtifactSnapshot(artifact);
        if (!admitted?.sessionEntry) return [];
        const entry = admitted.sessionEntry;
        if (!open && !keepsSettled?.(entry.approval, artifact.id)) return [];
        return [entry];
    });
}

export function collectOpenApprovalSessionReferences(
    artifacts: readonly DecryptedArtifact[],
    previousReferences: readonly OpenApprovalSessionReference[] = [],
): readonly OpenApprovalSessionReference[] {
    return collectOpenApprovalSessionReferenceFacts(artifacts.flatMap(artifact =>
        readOpenApprovalInboxArtifact(artifact) ? readApprovalArtifactSnapshot(artifact)?.references ?? [] : []), previousReferences);
}

/** Aggregate the changed-row admission facts without reopening retained Artifact content. */
export function collectOpenApprovalSessionReferenceFacts(
    facts: Iterable<SessionReferenceFact>,
    previousReferences: readonly OpenApprovalSessionReference[] = [],
): readonly OpenApprovalSessionReference[] {
    const referencesByKey = new Map<string, SessionReferenceFact>();
    // Reconcile the output facts at their producer, including removal of the first of several
    // approvals for one Session. This baseline contains references only, never Artifact inventory
    // or resolved Home authorization. It replaces the hook's whole-output signature comparison.
    const previousByHome = new Map<string | null, Map<string, OpenApprovalSessionReference>>();
    for (const reference of previousReferences) {
        const home = reference.kind === 'exact' ? reference.address.serverId : null;
        const sessionId = reference.kind === 'exact' ? reference.address.sessionId : reference.sessionId;
        const sessions = previousByHome.get(home) ?? new Map<string, OpenApprovalSessionReference>();
        sessions.set(sessionId, reference);
        previousByHome.set(home, sessions);
    }

    for (const fact of facts) if (!referencesByKey.has(fact.sortKey)) referencesByKey.set(fact.sortKey, fact);

    return [...referencesByKey.values()].sort((left, right) => left.sortKey.localeCompare(right.sortKey))
        .map(({ reference }) => {
            const home = reference.kind === 'exact' ? reference.address.serverId : null;
            const sessionId = reference.kind === 'exact' ? reference.address.sessionId : reference.sessionId;
            return previousByHome.get(home)?.get(sessionId) ?? reference;
        });
}

export function resolveOpenApprovalSessionKeys(
    references: readonly OpenApprovalSessionReference[],
    knownSessionAddresses: readonly SessionAddress[],
): ReadonlySet<string> {
    const keys = new Set<string>();
    const addressesBySessionId = new Map<string, Map<string, SessionAddress>>();
    for (const address of knownSessionAddresses) {
        const sessionId = address.sessionId;
        let candidates = addressesBySessionId.get(sessionId);
        if (!candidates) {
            candidates = new Map<string, SessionAddress>();
            addressesBySessionId.set(sessionId, candidates);
        }
        candidates.set(sessionAddressKey(address), address);
    }
    for (const reference of references) {
        if (reference.kind === 'exact') {
            const candidates = addressesBySessionId.get(reference.address.sessionId);
            let matchedAny = false;
            if (candidates) {
                for (const [candidateKey, address] of candidates) {
                    if (areServerProfileIdentifiersEquivalent(address.serverId, reference.address.serverId)) {
                        keys.add(candidateKey);
                        matchedAny = true;
                    }
                }
            }
            if (!matchedAny) keys.add(sessionAddressKey(reference.address));
            continue;
        }
        const candidates = addressesBySessionId.get(reference.sessionId);
        if (candidates?.size === 1) keys.add(candidates.keys().next().value!);
    }
    return keys;
}
