import { resolveSessionListRenderableMeaningfulActivityAt } from '@/sync/domains/session/listing/sessionListRenderableSorting';
import type { ActivityAttentionItem, ActivityOverviewSnapshot, BuildActivityOverviewSnapshotParams, SessionActivityAttention } from './activityAttentionTypes';
import { buildSessionActivityAttention } from './buildSessionActivityAttention';
import { isSessionAdmittedToPersonalActivity } from './isSessionAdmittedToPersonalActivity';
import { serializeFollowPolicyV1, type FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';

const serializedFollowPolicyCache = new WeakMap<FollowPolicyV1, string>();

function serializeFollowPolicyCached(policy: FollowPolicyV1): string {
    const cached = serializedFollowPolicyCache.get(policy);
    if (cached !== undefined) return cached;
    const serialized = serializeFollowPolicyV1(policy);
    serializedFollowPolicyCache.set(policy, serialized);
    return serialized;
}

function formatJsonStringFast(value: string): string {
    for (let i = 0; i < value.length; i += 1) {
        const code = value.charCodeAt(i);
        if (code < 0x20 || code === 0x22 || code === 0x5c) {
            return JSON.stringify(value);
        }
    }
    return `"${value}"`;
}

function candidateSortTieKey(candidate: SessionActivityAttention): string {
    // Matches `activityInstanceKey({ serverId: candidate.serverId ?? null, sessionId: candidate.sessionId }, candidate.activityName ?? "session")`
    // bit-for-bit without per-comparison JSON.stringify overhead.
    const serverPart = candidate.serverId == null ? 'null' : formatJsonStringFast(candidate.serverId);
    const sessionPart = formatJsonStringFast(candidate.sessionId);
    const activityPart = formatJsonStringFast(candidate.activityName ?? 'session');
    return `[${serverPart},${sessionPart},${activityPart}]`;
}

type SortEntry = {
    candidate: SessionActivityAttention;
    activityAt: number;
    tieKey: string | undefined;
};

function sortCandidatesEntries(left: SortEntry, right: SortEntry): number {
    if (left.candidate.priority !== right.candidate.priority) {
        return right.candidate.priority - left.candidate.priority;
    }
    // Recency is the session list's own notion of it: the last meaningful activity. `updatedAt`
    // also moves when the person merely opens the session (its read state is written), which
    // would reorder the list under their pointer.
    if (left.activityAt !== right.activityAt) {
        return right.activityAt - left.activityAt;
    }
    const leftKey = left.tieKey ?? (left.tieKey = candidateSortTieKey(left.candidate));
    const rightKey = right.tieKey ?? (right.tieKey = candidateSortTieKey(right.candidate));
    return leftKey.localeCompare(rightKey);
}

export function buildActivityOverviewSnapshot(params: BuildActivityOverviewSnapshotParams): ActivityOverviewSnapshot {
    const candidates = params.sessions
        .filter(session => isSessionAdmittedToPersonalActivity(session))
        .map((session) => buildSessionActivityAttention({
            session,
            sessionOptions: params.sessionOptions,
            nowMs: params.nowMs,
        }));

    return buildActivityOverviewFromCandidates(candidates);
}

export function buildActivityOverviewFromCandidates(
    input: readonly SessionActivityAttention[],
    items?: readonly ActivityAttentionItem[],
): ActivityOverviewSnapshot {
    // Callers supply candidates admitted by the source/attention owner, including its private rule interest.
    let candidates: SessionActivityAttention[];
    if (input.length <= 1) {
        candidates = input.length === 0 ? [] : [input[0]!];
    } else {
        const entries: SortEntry[] = new Array(input.length);
        for (let i = 0; i < input.length; i += 1) {
            const candidate = input[i]!;
            entries[i] = {
                candidate,
                activityAt: candidate.meaningfulActivityAt ?? resolveSessionListRenderableMeaningfulActivityAt(candidate.session),
                tieKey: undefined,
            };
        }
        entries.sort(sortCandidatesEntries);
        candidates = new Array(entries.length);
        for (let i = 0; i < entries.length; i += 1) {
            candidates[i] = entries[i]!.candidate;
        }
    }

    let unread = 0;
    let permissionRequired = 0;
    let actionRequired = 0;
    let thinking = 0;
    let totalAttention = 0;

    for (let i = 0; i < candidates.length; i += 1) {
        const candidate = candidates[i]!;
        if (candidate.reasons.hasUnread) unread += 1;
        if (candidate.reasons.hasPendingPermissionRequests) permissionRequired += 1;
        if (candidate.reasons.hasPendingUserActionRequests || candidate.reasons.hasBlockedPendingDelivery) actionRequired += 1;
        if (candidate.reasons.isThinking) thinking += 1;
        if (candidate.hasAttention) totalAttention += 1;
    }
    if (items) {
        for (let i = 0; i < items.length; i += 1) {
            const item = items[i]!;
            if (item.attentionState === 'permission_required') permissionRequired += 1;
            if (item.attentionState === 'action_required') actionRequired += 1;
            if (item.attentionState === 'thinking') thinking += 1;
            if (item.hasAttention) totalAttention += 1;
        }
    }

    const overview: ActivityOverviewSnapshot = {
        counts: {
            unread,
            permissionRequired,
            actionRequired,
            thinking,
            totalAttention,
        },
        candidates,
        ...(items?.length ? { items } : {}),
    };
    return { ...overview, fingerprint: buildStableActivityOverviewFingerprint(overview) };
}

function encodeStableValue(value: unknown): string {
    if (value === null) return 'n;';
    if (value === undefined) return 'u;';
    const kind = typeof value;
    if (kind === 'boolean') return value ? 'b1;' : 'b0;';
    if (kind === 'number') return `d${value};`;
    if (kind === 'string') return `s${(value as string).length}:${value};`;
    if (Array.isArray(value)) {
        let out = `[${value.length}:`;
        for (let i = 0; i < value.length; i += 1) out += encodeStableValue(value[i]);
        return `${out}]`;
    }
    if (kind === 'object') {
        let out = '{';
        const record = value as Record<string, unknown>;
        for (const key in record) {
            if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
            const entry = record[key];
            if (entry === undefined) continue;
            out += `${key.length}:${key}=${encodeStableValue(entry)}`;
        }
        return `${out}}`;
    }
    return 'u;';
}

export function buildStableActivityOverviewFingerprint(overview: ActivityOverviewSnapshot): string {
    let out = `v2|${overview.counts.unread},${overview.counts.permissionRequired},${overview.counts.actionRequired},${overview.counts.thinking},${overview.counts.totalAttention}|`;
    if (overview.items !== undefined) {
        out += `I${encodeStableValue(overview.items)}`;
    }
    const candidates = overview.candidates;
    out += `|C${candidates.length}:`;
    for (let i = 0; i < candidates.length; i += 1) {
        const c = candidates[i]!;
        const addr = c.address;
        const ctxLine = c.context?.contextLine ?? '';
        const serverId = c.serverId ?? '';
        const route = c.route ?? '';
        const target = c.target ?? '';
        const activityName = c.activityName ?? '';
        const instanceKey = c.activityInstanceKey ?? '';
        const st = c.surfaceTiming;
        const timingPart = st
            ? `T${st.desktopOverlay.staleAfterMs},${st.desktopOverlay.dwellMs},${st.liveActivity.staleAfterMs},${st.liveActivity.dwellMs},${st.homeWidget.staleAfterMs},${st.homeWidget.dwellMs};`
            : 't';
        const policies = c.followRulePolicies;
        let policiesPart = 'p';
        if (policies && policies.length > 0) {
            if (policies.length === 1) {
                const s = serializeFollowPolicyCached(policies[0]!);
                policiesPart = `P1:${s.length}:${s}`;
            } else {
                const serialized = policies.map(serializeFollowPolicyCached).sort();
                policiesPart = `P${serialized.length}:`;
                for (let j = 0; j < serialized.length; j += 1) {
                    const s = serialized[j]!;
                    policiesPart += `${s.length}:${s}`;
                }
            }
        }
        const pa = c.personalAttention;
        const paPart = `${pa.needsAttention ? 1 : 0},${pa.primary ?? ''},${pa.reasons.join(',')},${pa.presentation ?? ''}`;
        const encPart = c.awareness.encryption;
        const follow = c.session.viewer?.follow;
        const followPart = follow ? `F${encodeStableValue(follow)}` : 'f';
        const execRunPart = c.executionRun !== undefined ? `E${encodeStableValue(c.executionRun)}` : 'e';
        const presentation = c.session.viewer?.attention.presentation ?? 'full';
        const updatedAt = c.presentationSource?.lifecycle.updatedAt ?? c.session.updatedAt;
        const r = c.reasons;
        out += `${addr ? `A${addr.serverId.length}:${addr.serverId}${addr.sessionId.length}:${addr.sessionId}` : 'a'}`
            + `${ctxLine.length}:${ctxLine}`
            + `${c.sessionId.length}:${c.sessionId}`
            + `${serverId.length}:${serverId}`
            + `${route.length}:${route}`
            + `${target.length}:${target}`
            + `${activityName.length}:${activityName}`
            + `${instanceKey.length}:${instanceKey}`
            + `${c.directActionCapability?.canExecute ? '1' : '0'}`
            + timingPart
            + `${c.attentionState.length}:${c.attentionState}`
            + execRunPart
            + `${paPart.length}:${paPart}`
            + followPart
            + policiesPart
            + `${c.hasAttention ? '1' : '0'}`
            + `${c.title.length}:${c.title}`
            + `${c.subtitle.length}:${c.subtitle}`
            + `${presentation.length}:${presentation}`
            + `${encPart.length}:${encPart}`
            + `#${c.priority},${updatedAt},${c.lastTurnCompletedAt === null ? 'n' : c.lastTurnCompletedAt},`
            + `${r.hasUnread ? 1 : 0}${r.hasPendingPermissionRequests ? 1 : 0}${r.hasPendingUserActionRequests ? 1 : 0}${r.hasBlockedPendingDelivery ? 1 : 0}${r.hasQueuedUserInput ? 1 : 0}${r.isThinking ? 1 : 0}|`;
    }
    return out;
}
