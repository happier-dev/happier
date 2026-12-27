import { isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { matchSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import type { FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import type { SessionFollowRulesSnapshot } from '@/sync/api/session/sessionFollowRulesApi';
import { normalizeSessionFollowDefaultRulesV1, SESSION_AUTO_FOLLOW_TRIGGERS_V1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { buildSessionListRowFilterFacts } from '@/sync/domains/session/listing/sessionListWorkFilter';
import { isSessionContentReadable, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readSessionListPresentationOwnerMetadata, readSessionListRenderableOwnerMetadataView,
    type SessionPresentationRecord, type SessionListPresentationSource } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { ActivityAttentionSource } from './activityAttentionSourceTypes';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization';
import type { SessionPersonalRuleMatch } from '@/sync/domains/session/readState/sessionViewerAttention';

const NO_RULE_POLICIES: readonly FollowPolicyV1[] = Object.freeze([]);
const NO_RULE_MATCHES: readonly SessionPersonalRuleMatch[] = Object.freeze([]);

type ReadyPersonalRuleSnapshot = Extract<
    NonNullable<NonNullable<ActivityAttentionSource['personalFollowRulesByServerId']>[string]>,
    { status: 'ready' }
>;

type PreparedPersonalRuleSnapshot = Readonly<{
    enabledAccountRules: ReadyPersonalRuleSnapshot['rules'];
    includeStatus: boolean;
    includeAgent: boolean;
    includeSource: boolean;
    hasActiveDefaultPreferences: boolean;
}>;

const preparedSnapshotCache = new WeakMap<ReadyPersonalRuleSnapshot, PreparedPersonalRuleSnapshot>();

function ruleNeedsStatus(rule: ReadyPersonalRuleSnapshot['rules'][number]): boolean {
    const statuses = rule.definition.filter.statuses;
    return Boolean(statuses && (statuses.include.length > 0 || statuses.exclude.length > 0));
}

function ruleNeedsAgent(rule: ReadyPersonalRuleSnapshot['rules'][number]): boolean {
    const agents = rule.definition.filter.agents;
    return Boolean(agents && agents.include.length + agents.exclude.length > 0);
}

function ruleNeedsSource(rule: ReadyPersonalRuleSnapshot['rules'][number]): boolean {
    return rule.definition.filter.source !== 'all';
}

function preparePersonalRuleSnapshot(snapshot: ReadyPersonalRuleSnapshot): PreparedPersonalRuleSnapshot {
    const cached = preparedSnapshotCache.get(snapshot);
    if (cached) return cached;
    const enabledAccountRules = snapshot.rules.filter(rule => rule.receiver.kind === 'account' && rule.definition.enabled);
    let includeStatus = false;
    let includeAgent = false;
    let includeSource = false;
    for (let i = 0; i < enabledAccountRules.length; i += 1) {
        const rule = enabledAccountRules[i]!;
        if (!includeStatus && ruleNeedsStatus(rule)) includeStatus = true;
        if (!includeAgent && ruleNeedsAgent(rule)) includeAgent = true;
        if (!includeSource && ruleNeedsSource(rule)) includeSource = true;
        if (includeStatus && includeAgent && includeSource) break;
    }
    const hasActiveDefaultPreferences = SESSION_AUTO_FOLLOW_TRIGGERS_V1.some(key => snapshot.defaultPreferences?.[key] === true);
    const prepared: PreparedPersonalRuleSnapshot = {
        enabledAccountRules,
        includeStatus,
        includeAgent,
        includeSource,
        hasActiveDefaultPreferences,
    };
    preparedSnapshotCache.set(snapshot, prepared);
    return prepared;
}

export function hasActiveActivityAuthoredFollowRule(snapshot: SessionFollowRulesSnapshot | null | undefined): boolean {
    return snapshot?.status === 'ready' && preparePersonalRuleSnapshot(snapshot).enabledAccountRules.length > 0;
}

/** Assignment already belongs to the personal list, even when its default is Important. */
export function hasActiveActivityFollowChoice(snapshot: SessionFollowRulesSnapshot | null | undefined): boolean {
    return hasActiveActivityAuthoredFollowRule(snapshot)
        || (snapshot?.status === 'ready' && SESSION_AUTO_FOLLOW_TRIGGERS_V1.some(key =>
            key !== 'assigned' && snapshot.defaultPreferences?.[key] === true));
}

export function readActivityPersonalRuleSnapshot(source: Pick<ActivityAttentionSource, 'personalFollowRulesByServerId'>, serverId: string) {
    const map = source.personalFollowRulesByServerId;
    if (!map) return undefined;
    if (Object.prototype.hasOwnProperty.call(map, serverId)) return map[serverId];
    for (const candidate in map) {
        if (Object.prototype.hasOwnProperty.call(map, candidate) && areServerProfileIdentifiersEquivalent(candidate, serverId)) {
            return map[candidate];
        }
    }
    return undefined;
}

export type ActivitySessionRuleMatchSource = Pick<ActivityAttentionSource,
    'personalFollowRulesByServerId' | 'followRuleWorkspaceRefsV1' | 'followRuleTagAssignmentsBySessionKey'
    | 'followRuleFolderAssignmentsBySessionKey'>;

/** Shared by attention and foreground read observation. */
export function readActivitySessionRuleMatches(source: ActivitySessionRuleMatchSource, address: SessionAddress, session: SessionPresentationRecord, nowMs: number,
    presentationSource?: SessionListPresentationSource): readonly SessionPersonalRuleMatch[] {
    const ownerMetadata = presentationSource ? readSessionListPresentationOwnerMetadata(presentationSource)
        : 'agentState' in session ? readSessionOwnerMetadataView(session) : readSessionListRenderableOwnerMetadataView(session);
    if (session.archivedAt != null || !isSessionContentReadable(readSessionContentAvailability(session))
        || (presentationSource?.metadataLayoutVersion ?? session.metadataLayoutVersion) === 1 && ownerMetadata == null
            // The person a Session is shared with never holds its owner's private facts.
            && !isSessionAccessRecipient(session.access, session.accessLevel)) return NO_RULE_MATCHES;
    const follow = session.viewer?.follow;
    // The existing Follow facts distinguish an absent row (null) from explicit Unfollow.
    if (follow?.follows === false && follow.notificationLevel === 'none') return NO_RULE_MATCHES;
    const snapshot = readActivityPersonalRuleSnapshot(source, address.serverId);
    if (snapshot?.status !== 'ready') return NO_RULE_MATCHES;
    const prepared = preparePersonalRuleSnapshot(snapshot);
    const defaults = prepared.hasActiveDefaultPreferences && snapshot.defaultPreferences
        ? normalizeSessionFollowDefaultRulesV1({ serverId: address.serverId,
            preferences: snapshot.defaultPreferences, relationships: follow?.defaultRelationships ?? {},
            hasPersistentFollow: follow == null ? undefined : follow.notificationLevel !== null }).rules
        : null;
    if (prepared.enabledAccountRules.length === 0 && (!defaults || defaults.length === 0)) return NO_RULE_MATCHES;

    const rules = defaults && defaults.length > 0
        ? [...prepared.enabledAccountRules, ...defaults]
        : prepared.enabledAccountRules;
    let includeStatus = prepared.includeStatus;
    let includeAgent = prepared.includeAgent;
    let includeSource = prepared.includeSource;
    if (defaults && defaults.length > 0 && (!includeStatus || !includeAgent || !includeSource)) {
        for (let i = 0; i < defaults.length; i += 1) {
            const rule = defaults[i]!;
            if (!includeStatus && Boolean(rule.definition.filter.statuses?.include.length || rule.definition.filter.statuses?.exclude.length)) includeStatus = true;
            if (!includeAgent && Boolean(rule.definition.filter.agents
                && rule.definition.filter.agents.include.length + rule.definition.filter.agents.exclude.length)) includeAgent = true;
            if (!includeSource && rule.definition.filter.source !== 'all') includeSource = true;
            if (includeStatus && includeAgent && includeSource) break;
        }
    }

    const organizationKey = buildSessionOrganizationSessionKey(address.serverId, session.id);
    const folderAssignment = source.followRuleFolderAssignmentsBySessionKey?.[organizationKey];
    const facts = buildSessionListRowFilterFacts(session, address.serverId, {
        nowMs, presentationSource, viewerAccountId: snapshot.accountId, workspaceRefs: source.followRuleWorkspaceRefsV1,
        tagIds: source.followRuleTagAssignmentsBySessionKey?.[organizationKey]?.tagIds,
        section: folderAssignment === undefined ? undefined : folderAssignment.folderId === null
            ? null : { serverId: address.serverId, sectionId: folderAssignment.folderId },
        includeStatus,
        includeAgent,
        includeSource,
    });
    const matches: SessionPersonalRuleMatch[] = [];
    for (let i = 0; i < rules.length; i += 1) {
        const rule = rules[i]!;
        if (matchSessionListFilterV1(rule.definition.filter, facts, 'daemonRule') !== 'match') continue;
        matches.push({
            policy: rule.definition.policy,
            ...('ruleId' in rule ? { rule: { ruleId: rule.ruleId, ruleVersion: rule.version } } : {}),
        });
    }
    return matches.length > 0 ? matches : NO_RULE_MATCHES;
}

export function readActivitySessionRulePolicies(source: ActivityAttentionSource, address: SessionAddress, session: SessionPresentationRecord, nowMs: number): readonly FollowPolicyV1[] {
    const matches = readActivitySessionRuleMatches(source, address, session, nowMs);
    return matches.length ? matches.map(match => match.policy) : NO_RULE_POLICIES;
}
