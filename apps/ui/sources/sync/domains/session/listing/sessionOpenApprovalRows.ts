import { addSessionPersonalAttentionReasonV1 } from '@happier-dev/protocol/sessions/personal/attention';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ListedOpenApproval } from '@/sync/domains/artifacts/approvalArtifactAdmission';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { actionOperationSelectors, readActionOperationIntervention, readActionOperationStartedSessionId } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { resolveServerProfileScopeIdForIdentifier, type ProfileScopeResolver } from '../../server/serverProfiles';
import { normalizeSessionAddress, type SessionAddress } from '../sessionAddress';
import { createSessionListRowOverlay } from './sessionArchiveState';
import type { SessionListRenderableSession } from './sessionListRenderable';

/** A request the Inbox lists (a secret, an Action, a Project's setup) that this Session asked and still waits for. */
export type SessionOpenApproval = SessionAddress & Readonly<{ observedAt: number; waitingForRunSetupAnswer?: true }>;
/** The open request itself, for a page that leads to it. */
export type SessionOpenRequest = Readonly<{ artifactId: string; serverId: string; actionId: string | null }>;
type ListedSessionApproval = SessionOpenApproval & Pick<SessionOpenRequest, 'artifactId' | 'actionId'>;
type ListedApprovals = Readonly<Record<string, ListedOpenApproval>>;
type ApprovalState = Readonly<{ artifactListedOpenApprovals?: ListedApprovals }>;

const NO_OPEN_APPROVALS: readonly ListedSessionApproval[] = Object.freeze([]);
export const NO_SESSION_OPEN_REQUESTS: ReadonlyMap<string, SessionOpenRequest> = new Map();
const approvalByArtifact = new WeakMap<DecryptedArtifact, ListedSessionApproval | null>();
const approvalsByListing = new WeakMap<ListedApprovals, readonly ListedSessionApproval[]>();

function readAskingSession(entry: ListedOpenApproval): ListedSessionApproval | null {
    const known = approvalByArtifact.get(entry.artifact);
    if (known !== undefined) return known;
    const header = entry.artifact.header;
    // A request about another Session names the one that asked on its own.
    const sessionId = typeof header?.askingSessionId === 'string' ? header.askingSessionId : entry.source.sessionId;
    const serverId = [entry.artifact.sourceServerId, entry.source.serverIdentityId, entry.source.serverId]
        .find((value): value is string => typeof value === 'string' && value.trim().length > 0);
    const address = serverId && sessionId ? normalizeSessionAddress(serverId, sessionId) : null;
    const approval = address ? { ...address, observedAt: entry.artifact.createdAt, artifactId: entry.artifact.id,
        actionId: typeof header?.actionId === 'string' ? header.actionId : null } : null;
    approvalByArtifact.set(entry.artifact, approval);
    return approval;
}

let heldReviews: readonly SessionOpenApproval[] = NO_OPEN_APPROVALS;

/** Sessions whose own work, or whose start, a computer holds for its person. Unchanged while the same Sessions wait. */
export function readSessionsWithHeldReview(): readonly SessionOpenApproval[] {
    const next = actionOperationSelectors.selectActive(actionOperationStore.getSnapshot()).flatMap(({ serverId, snapshot }) =>
        readActionOperationIntervention(snapshot) !== 'review' || !serverId ? []
            : [...new Set([snapshot.scope.sessionId, readActionOperationStartedSessionId(snapshot)])].flatMap(sessionId => {
                const address = sessionId ? normalizeSessionAddress(serverId, sessionId) : null;
                return address ? [{ ...address, observedAt: snapshot.createdAt,
                    ...(snapshot.actionId === EXECUTION_RUN_START_ACTION_ID_V1 && snapshot.setupReview
                        ? { waitingForRunSetupAnswer: true as const } : {}),
                }] : [];
            }));
    if (next.length !== heldReviews.length || next.some((entry, index) => {
        const known = heldReviews[index]!;
        return known.serverId !== entry.serverId || known.sessionId !== entry.sessionId || known.observedAt !== entry.observedAt
            || known.waitingForRunSetupAnswer !== entry.waitingForRunSetupAnswer;
    })) heldReviews = next.length > 0 ? next : NO_OPEN_APPROVALS;
    return heldReviews;
}

let joined: Readonly<{ listed: readonly SessionOpenApproval[]; held: readonly SessionOpenApproval[]; all: readonly SessionOpenApproval[] }> | null = null;

export function readSessionOpenApprovals(state: ApprovalState): readonly SessionOpenApproval[] {
    const listed = readListedApprovals(state);
    const held = readSessionsWithHeldReview();
    if (held.length === 0) return listed;
    if (listed.length === 0) return held;
    if (joined?.listed !== listed || joined.held !== held) joined = { listed, held, all: [...listed, ...held] };
    return joined.all;
}

function readListedApprovals(state: ApprovalState): readonly ListedSessionApproval[] {
    const listed = state.artifactListedOpenApprovals;
    if (!listed) return NO_OPEN_APPROVALS;
    let approvals = approvalsByListing.get(listed);
    if (!approvals) {
        const found = Object.values(listed).flatMap(entry => readAskingSession(entry) ?? []);
        approvals = found.length > 0 ? found : NO_OPEN_APPROVALS;
        approvalsByListing.set(listed, approvals);
    }
    return approvals;
}

export function readSessionOpenApproval(
    state: ApprovalState,
    address: SessionAddress,
    resolveScopeId: ProfileScopeResolver = resolveServerProfileScopeIdForIdentifier,
): SessionOpenApproval | null {
    return readSessionOpenApprovals(state).find(approval => approval.sessionId === address.sessionId
        && resolveScopeId(approval.serverId) === resolveScopeId(address.serverId)) ?? null;
}

/**
 * The oldest open request each of these Sessions waits on, by Session id. Work a computer only holds has no request to open.
 */
export function readSessionOpenRequests(
    state: ApprovalState,
    serverId: string,
    sessionIds: ReadonlySet<string>,
    resolveScopeId: ProfileScopeResolver = resolveServerProfileScopeIdForIdentifier,
): ReadonlyMap<string, SessionOpenRequest> {
    const oldest = new Map<string, ListedSessionApproval>();
    for (const approval of readListedApprovals(state)) {
        if (!sessionIds.has(approval.sessionId) || resolveScopeId(approval.serverId) !== resolveScopeId(serverId)) continue;
        const known = oldest.get(approval.sessionId);
        if (!known || approval.observedAt < known.observedAt) oldest.set(approval.sessionId, approval);
    }
    return oldest.size === 0 ? NO_SESSION_OPEN_REQUESTS
        : new Map([...oldest].map(([sessionId, { artifactId, actionId }]) => [sessionId, { artifactId, serverId, actionId }] as const));
}

const waitingRows = new WeakMap<SessionListRenderableSession, SessionListRenderableSession>();

/** Such a Session waits exactly as it does for a permission, so its row carries the permission's own facts. */
export function projectSessionOpenApprovalRow<T extends SessionListRenderableSession | null>(
    row: T,
    approval: SessionOpenApproval | null,
): T | SessionListRenderableSession {
    if (!row || !approval || row.archivedAt != null) return row;
    let projected = waitingRows.get(row);
    if (!projected) {
        projected = {
            ...row,
            hasPendingPermissionRequests: true,
            openApprovalObservedAt: approval.observedAt,
            hasPendingUserActionRequests: row.hasPendingUserActionRequests ?? false,
            pendingRequestObservedAt: row.pendingRequestObservedAt ?? approval.observedAt,
            ...(row.viewer ? { viewer: { ...row.viewer,
                attention: addSessionPersonalAttentionReasonV1(row.viewer.attention, 'permission_required') } } : {}),
        };
        waitingRows.set(row, projected);
    }
    return projected;
}

export const projectSessionOpenApprovalRowsByServerId = createSessionListRowOverlay<SessionOpenApproval>(projectSessionOpenApprovalRow);
