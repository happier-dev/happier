import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { InboxWorkItem } from '@/activity/presentation/buildInboxWorkGroups';
import { buildDeploymentInsightsHref, deploymentInsightsPath } from '@/components/projects/deployments/deploymentInsightsNavigation';
import { buildDeploymentEnvironmentHref, buildServiceCheckHref } from '@/components/projects/deployments/deploymentNavigation';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { resolveApprovalHomeServerId } from '@/components/approvals/approvalHomeServerId';
import { createActivitySurfaceSessionRoute } from '@/activity/actions/activitySurfaceTargets';
import { createMachineExecutionRunRoute, createWorkflowInvocationRoute, createWorkflowRunRoute, createWorkflowRunUpdateRoute, readWorkflowInvocationAttempt, readWorkflowInvocationId, readWorkflowReviewOverviewIntent } from '@/sync/domains/workflows/workflowRunRoute';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import type { AccountNoticeListItemV1, AccountNoticeArtifactHeaderV1, UsageNoticeArtifactHeaderV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { inboxNoticeFocusKeyV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { machinePageHref, machineVitalsNoticeHref } from '@/components/machines/page/machinePageHref';
import { buildDiscussionRouteHref } from '@/components/discussions/discussionRoutes';
import { computeLimitRoute } from '@/components/settings/compute/computeLimitRoute';
import { homeAdministrationCommunityReportPath } from '@/components/settings/home/governance/homeAdministrationRoutes';
import { teamUsagePath, teamUsageSharingPath } from '@/components/settings/teams/teamsRoutes';
import type { InboxItemView } from './inboxItemProjection';
import { buildSessionExecutionRunRouteHref } from '@/components/sessions/agents/navigation/buildSessionExecutionRunRouteHref';
import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { readReviewTriageRouteV1 } from '@happier-dev/triage-protocol';
import { buildTriageEntryPageV1 } from '@happier-dev/triage-protocol/v1';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import type { DiscussionAnchorV1 } from '@happier-dev/protocol/discussions/replyTargets';
import { buildUsageSettingsRoutePath } from '@/components/settings/usage/usageRouteParams';
import { createChartNoticeRoute, createNotifyMeOpenRoute } from '@/activity/actions/notifyMeOpenRoute';
import { buildNumberCheckHref } from '@/components/workflows/checks/numberCheckRoute';

export function inboxViewHref(view: InboxItemView): `/inbox?view=${InboxItemView}` {
    return `/inbox?view=${view}`;
}

/** The selected Inbox view travels with its destination, including phone Back. */
export function readInboxView(raw: string | string[] | undefined): InboxItemView | null {
    const value = Array.isArray(raw) ? raw[0] : raw;
    return value === 'needs_you' || value === 'updates' || value === 'mentions' ? value : null;
}

/**
 * The Inbox route's one focus parameter (`session:<Home>:<id>`, `run:<Home>:<id>` or
 * `approval:<Home>:<artifact id>`, URI-encoded): the needs-you item that is selected. It is what a
 * person came to see from elsewhere (a Boards card, INT §5.1), and, beside the list on wide screens,
 * the item whose detail is open (lab `inbox-I1`). A bare legacy id is ambiguous across Homes. An
 * approval's Home may be empty: a request that names none is opened on the active Home, as its own
 * route does.
 */
export type InboxItemFocus = Readonly<{ serverId: string; id: string } & (
    | { kind: 'session'; jumpSeq?: number }
    | { kind: 'approval' | 'notice' }
    /** One computer or signed-out account that holds up several Sessions, by its cause key. */
    | { kind: 'cause' }
    | { kind: 'managed_machine' }
    | { kind: 'task_return' }
    | { kind: 'workflow_run'; invocationId?: string; invocationAttempt?: string; reviewOverview?: true }
    | { kind: 'execution_run'; sessionId: string; machineId?: never }
    | { kind: 'execution_run'; machineId: string; sessionId?: never }
    | { kind: 'automation_run'; automationId: string }
    | { kind: 'discussion'; messageId: string }
)>;

export type InboxItemDetailContext = Readonly<{
    notice?: AccountNoticeArtifactHeaderV1 | UsageNoticeArtifactHeaderV1 | null;
    /** A Discussion's anchor: a Task's comments open on that Task, where they live. */
    discussionAnchor?: DiscussionAnchorV1 | null;
    view?: InboxItemView;
}>;
type InboxNoticePageSource = Pick<AccountNoticeArtifactHeaderV1, 'kind' | 'source' | 'page' | 'notice' | 'communityIndexReportId' | 'teamUsageBudget' | 'homeCheck'>
    | Pick<UsageNoticeArtifactHeaderV1, 'kind' | 'notice'>;

/** Source kinds choose one detail adapter and their real page here; plugins use the existing page host. */
export const INBOX_ITEM_DETAIL_REGISTRY = {
    task_return: { prefix: 'task-return:', detail: 'task_return', openLabel: 'common.open',
        route: (focus: InboxItemFocus, context?: InboxItemDetailContext) => {
            const { params } = createInboxItemRoute(focus, context?.view);
            return `/inbox?item=${encodeURIComponent(params.item)}${params.view ? `&view=${params.view}` : ''}`;
        } },
    managed_machine: { prefix: 'managed-machine:', detail: 'page', openLabel: 'common.open',
        route: (focus: InboxItemFocus): `/settings/machines/managed/${string}?serverId=${string}` =>
            `/settings/machines/managed/${encodeURIComponent(focus.id)}?serverId=${encodeURIComponent(focus.serverId)}` },
    execution_run: { prefix: 'execution:', detail: 'page', openLabel: 'inbox.work.groups.openRun',
        route: (focus: InboxItemFocus) => focus.kind === 'execution_run' ? (focus.machineId !== undefined
            ? createMachineExecutionRunRoute(focus.serverId, focus.machineId, focus.id)
            : buildSessionExecutionRunRouteHref({ serverId: focus.serverId, sessionId: focus.sessionId, runId: focus.id })) ?? '/inbox' : '/inbox' },
    discussion: { prefix: 'discussion:', detail: 'page', openLabel: 'common.open',
        route: (focus: InboxItemFocus, context?: InboxItemDetailContext) => focus.kind !== 'discussion' ? '/inbox'
            : context?.discussionAnchor?.kind === 'task' ? buildPluginAppPageRoutePath({ ...buildTriageEntryPageV1(context.discussionAnchor.entry), commentId: focus.messageId })
            : buildDiscussionRouteHref({ target: {
                kind: 'discussion', address: { serverId: focus.serverId }, discussionId: focus.id, messageId: focus.messageId,
            }, ...(context?.discussionAnchor?.kind === 'canvas'
                && areServerProfileIdentifiersEquivalent(context.discussionAnchor.canvas.ref.serverId, focus.serverId)
                    ? { canvasArtifactId: context.discussionAnchor.canvas.ref.artifactId } : {}) }) },
    session: { prefix: 'session:', detail: 'session', openLabel: 'inbox.work.groups.openSession',
        route: (focus: InboxItemFocus) => createActivitySurfaceSessionRoute(focus.id, focus.serverId,
            focus.kind === 'session' && readInboxJumpSeq(focus.jumpSeq) !== null ? { jumpSeq: String(focus.jumpSeq) } : undefined) },
    workflow_run: { prefix: 'run:', detail: 'workflow_run', openLabel: 'inbox.work.groups.openRun',
        route: (focus: InboxItemFocus) => {
            if (focus.kind === 'workflow_run') {
                if (focus.invocationId) return createWorkflowInvocationRoute(focus.id, focus.invocationId, focus.serverId, focus.invocationAttempt);
                if (focus.reviewOverview) return createWorkflowRunUpdateRoute({ runId: focus.id, updateKind: 'review_required' }, focus.serverId);
            }
            return createWorkflowRunRoute(focus.id, focus.serverId);
        } },
    approval: { prefix: 'approval:', detail: 'approval', openLabel: 'inbox.work.detail.openApproval',
        route: (focus: InboxItemFocus) => `/inbox/approvals/${encodeURIComponent(focus.id)}${focus.serverId ? `?serverId=${encodeURIComponent(focus.serverId)}` : ''}` },
    notice: { prefix: 'notice:', detail: 'notice', openLabel: 'common.open',
        route: (focus: InboxItemFocus, context?: InboxItemDetailContext) => resolveInboxNoticePageRoute(focus.id, context?.notice, focus.serverId) },
    // It stands for its Sessions and has no page elsewhere: a phone pushes the same detail the wide pane shows.
    cause: { prefix: 'cause:', detail: 'cause', openLabel: 'common.open',
        route: (focus: InboxItemFocus) => `/inbox?item=${encodeURIComponent(`cause:${encodeURIComponent(focus.serverId)}:${encodeURIComponent(focus.id)}`)}` },
    automation_run: { prefix: 'automation:', detail: 'page', openLabel: 'inbox.work.groups.openRun',
        route: (focus: InboxItemFocus) => focus.kind === 'automation_run'
            ? createWorkflowRunRoute({ kind: 'occurrence', automationId: focus.automationId, runId: focus.id }, focus.serverId) : '/inbox' },
} as const;

/**
 * A notice that points nowhere is its own content, so its page is its Inbox item: a phone pushes the
 * same selected notice the wide pane shows, never the stored document page with its JSON.
 */
export function resolveInboxNoticePageRoute(id: string, notice?: InboxNoticePageSource | null, serverId?: string): string {
    return resolveInboxNoticeOwnPageRoute(notice, serverId)
        ?? `/inbox?item=${encodeURIComponent(inboxNoticeFocusKeyV1(serverId ?? '', id))}`;
}

/** The deployment receipt a host notice points at (a failed deploy), or null. */
function readInboxNoticeDeploymentId(notice?: InboxNoticePageSource | null): string | null {
    return notice?.kind === 'account_notice.v1' && notice.source.kind === 'host' && notice.page
        && 'kind' in notice.page && notice.page.page === 'environment' && notice.page.deploymentId
        ? notice.page.deploymentId : null;
}

/**
 * The notice whose recovery choices belong on this deployment's receipt: it points at that receipt and offers choices.
 * The receipt is the notice's one page, so its header draws them for every way in (Inbox row, push, link).
 */
export function findInboxDeploymentNotice<T extends Readonly<{ header: AccountNoticeArtifactHeaderV1 }>>(
    notices: readonly T[], deploymentId: string,
): T | null {
    return notices.find(entry => readInboxNoticeDeploymentId(entry.header) === deploymentId
        && (entry.header.recoveryChoices?.length ?? 0) > 0) ?? null;
}

/** The community report an operator's notice is about, or null for every other notice. */
export function readInboxNoticeCommunityReportId(notice?: InboxNoticePageSource | null): string | null {
    return notice?.kind === 'account_notice.v1' && notice.source.kind === 'host'
        && notice.source.topic === 'community_index_report' ? notice.communityIndexReportId ?? null : null;
}

/** The page a notice points at (a plugin page, usage or a machine), or null when the notice is its own content. */
export function resolveInboxNoticeOwnPageRoute(notice?: InboxNoticePageSource | null, serverId?: string): string | null {
    const communityReportId = readInboxNoticeCommunityReportId(notice);
    if (communityReportId && serverId) return homeAdministrationCommunityReportPath(serverId, communityReportId);
    const source = notice?.kind === 'account_notice.v1' ? notice.source : undefined;
    if (source?.kind === 'host' && source.topic === 'task_ask') {
        return buildPluginAppPageRoutePath(buildTriageEntryPageV1({ source: INTERNAL_TASK_SOURCE_V1,
            ...internalTaskLocalRefV1(source.task.taskId, source.task.ownerAccountId) }));
    }
    if (source?.kind === 'host' && source.topic === 'notify_me' && source.open) {
        return createNotifyMeOpenRoute(source.open, serverId);
    }
    // A number that is on no chart: its check is what there is to open, as its push does.
    if (source?.kind === 'host' && source.topic === 'notify_me' && source.check) {
        return buildNumberCheckHref({ ...source.check, serverId });
    }
    if (source?.kind === 'host' && source.topic === 'shared_chart_check') {
        return createChartNoticeRoute(source.chartRef.artifactId, serverId);
    }
    // Who asks stands on the check they ask about, with the same answers.
    if (source?.kind === 'host' && source.topic === 'shared_chart_check_consent' && source.event === 'asked') {
        return buildNumberCheckHref({ ...source.checkRef, serverId });
    }
    if (serverId && source?.kind === 'host' && source.topic === 'managed_computer') {
        if (source.cause === 'spending_limit' || source.cause === 'unmatched_provider_resource') {
            const target = source.target;
            const computeServerId = resolveServerProfileScopeIdForIdentifier(target.serverId) || serverId;
            const providerId = 'providerId' in target ? target.providerId : undefined;
            // The Home's own list says what doesn't match; its provider page doesn't.
            const listOnly = source.cause === 'unmatched_provider_resource' && !target.teamId;
            return computeLimitRoute({ serverId: computeServerId, ...(target.teamId ? { teamId: target.teamId } : {}),
                ...(providerId && !listOnly ? { providerId } : {}) });
        }
        if (source.cause === 'stopped_files_delete' && source.teamId) {
            return teamUsagePath({ serverId, teamId: source.teamId });
        }
        const target = source.cause === 'provider_sign_in' ? source.reconnect : source.target;
        switch (target.kind) {
            case 'machine': return machinePageHref({ door: 'rail', target: { machineId: target.id, serverId } });
            case 'managed_machine': return INBOX_ITEM_DETAIL_REGISTRY.managed_machine.route({ kind: target.kind, id: target.id, serverId });
        }
    }
    if (notice?.kind === 'account_notice.v1' && notice.homeCheck) return buildServiceCheckHref({ ...notice.homeCheck, serverId });
    const budget = notice?.kind === 'account_notice.v1' ? notice.teamUsageBudget : undefined;
    if (budget && serverId) return (budget.about === 'self' ? teamUsageSharingPath : teamUsagePath)({ serverId, teamId: budget.teamId });
    const page = notice?.kind === 'account_notice.v1' ? notice.page : undefined;
    if (source?.kind === 'host' && page && 'kind' in page
        && (page.page === 'deployment_version_result' || page.page === 'deployment_version_question' || page.page === 'deployment_version_answer')
        && page.page === source.topic && serverId
        && areServerProfileIdentifiersEquivalent(serverId, page.environment.serverId)) {
        const { environment, versionKey } = page;
        const address = { id: environment.environmentId, projectSourceId: environment.projectSourceId };
        // A step that went back by itself belongs to a flag; no test ran.
        const target = source.topic === 'deployment_version_result' && source.warning === 'stepGuardRestored' ? deploymentInsightsPath(address, 'flags', versionKey)
            : page.page === 'deployment_version_result'
            ? deploymentInsightsPath(address, 'tests', versionKey, page.round)
            : deploymentInsightsPath(address, page.page === 'deployment_version_question' ? 'flags' : 'tests', versionKey);
        return buildDeploymentInsightsHref({ ...environment, serverId }, target);
    }
    const deploymentId = readInboxNoticeDeploymentId(notice);
    if (deploymentId && notice?.kind === 'account_notice.v1' && notice.page && 'kind' in notice.page && notice.page.page === 'environment') {
        return buildDeploymentEnvironmentHref({ ...notice.page.environment, deploymentId });
    }
    if (notice?.kind === 'account_notice.v1' && notice.source.kind === 'plugin' && notice.page && !('kind' in notice.page)) {
        const reviewId = readReviewTriageRouteV1(notice.source.pluginId, notice.page.pageId, notice.page.subPath);
        if (reviewId !== null) return reviewViewRoute(reviewId, serverId ? { serverId } : undefined);
        return buildPluginAppPageRoutePath({ pluginId: notice.source.pluginId, localId: notice.page.pageId,
            ...(notice.page.subPath === undefined ? {} : { subPath: notice.page.subPath }) });
    }
    if (notice?.notice?.topic === 'connected_service_usage') {
        // Plans leads with the allowance the notice names (GO 344 RI D12, surf-NOTE).
        const { serviceId, profileId, evidence } = notice.notice;
        return buildUsageSettingsRoutePath({ layoutId: 'plans',
            allowance: { serviceId, profileId, ...('meterId' in evidence ? { meterId: evidence.meterId } : {}) } });
    }
    if (notice?.notice?.topic === 'resource_limit') return machineVitalsNoticeHref(notice.notice, serverId);
    return null;
}

/**
 * Where a service-health notice's cause lives (COR5B #162): its Environment, or its service on the Machine. The detail
 * links it; the notice itself stays the Inbox item. Null for every other notice.
 */
export function resolveInboxNoticeSubjectRoute(notice?: Pick<AccountNoticeArtifactHeaderV1, 'kind' | 'source' | 'page'> | null): string | null {
    if (notice?.kind !== 'account_notice.v1' || notice.source.kind !== 'host' || !notice.page || !('kind' in notice.page)) return null;
    const page = notice.page;
    if (page.page === 'environment') return buildDeploymentEnvironmentHref(page.environment);
    if (page.page !== 'machine_service') return null;
    return machinePageHref({ door: 'rail', target: { machineId: page.machine.machineId, serverId: page.machine.serverId },
        tab: { id: 'services', page: 'service', service: page.service.serviceId } });
}

export function resolveInboxWorkflowRunFocus(
    serverId: string,
    runId: string,
    hold: WorkflowRunSummaryV1['heldStep'],
    heldCount?: WorkflowRunSummaryV1['heldCount'],
): InboxItemFocus {
    if (heldCount !== undefined && heldCount > 1) return { kind: 'workflow_run', serverId, id: runId, reviewOverview: true };
    if (hold?.kind === 'child_session_permission') return { kind: 'session', serverId, id: hold.sessionId };
    return { kind: 'workflow_run', serverId, id: runId,
        ...(hold ? { invocationId: hold.invocationId, invocationAttempt: hold.attempt } : {}) };
}

export function createInboxNoticeListItemRoute({ open }: AccountNoticeListItemV1, view?: InboxItemView) {
    return createInboxItemRoute({ kind: 'discussion', serverId: open.discussion.serverId,
        id: open.discussion.discussionId, messageId: open.messageId }, view);
}

export function createInboxItemRoute(focus: InboxItemFocus, view?: InboxItemView) {
    return { pathname: '/inbox', params: {
        item: focus.kind === 'notice' ? inboxNoticeFocusKeyV1(focus.serverId, focus.id)
            : `${INBOX_ITEM_DETAIL_REGISTRY[focus.kind].prefix}${encodeURIComponent(focus.serverId)}:${encodeURIComponent(focus.id)}${focus.kind === 'automation_run' ? `:${encodeURIComponent(focus.automationId)}` : focus.kind === 'discussion' ? `:${encodeURIComponent(focus.messageId)}` : focus.kind === 'execution_run' ? focus.machineId !== undefined ? `:machine:${encodeURIComponent(focus.machineId)}` : `:${encodeURIComponent(focus.sessionId)}` : ''}`,
        ...(focus.kind === 'workflow_run' && focus.invocationId ? { invocationId: focus.invocationId } : {}),
        ...(focus.kind === 'workflow_run' && focus.invocationAttempt !== undefined ? { invocationAttempt: focus.invocationAttempt } : {}),
        ...(focus.kind === 'workflow_run' && focus.reviewOverview ? { review: 'overview' } : {}),
        ...(focus.kind === 'session' && readInboxJumpSeq(focus.jumpSeq) !== null ? { jumpSeq: String(focus.jumpSeq) } : {}),
        ...(view ? { view } : {}),
    } } as const;
}

/** The selected item's own page, which "open" leaves for: the same place a phone pushes. */
export function resolveInboxItemPageRoute(focus: InboxItemFocus, context?: InboxItemDetailContext): string {
    return INBOX_ITEM_DETAIL_REGISTRY[focus.kind].route(focus, context);
}

/** Whether "open" leaves for another page. Returned Tasks about one issue, a shared cause and a notice that points nowhere are their own content. */
export function hasInboxItemOwnPage(focus: InboxItemFocus, notice?: InboxItemDetailContext['notice']): boolean {
    return focus.kind !== 'task_return' && focus.kind !== 'cause'
        && (focus.kind !== 'notice' || resolveInboxNoticeOwnPageRoute(notice, focus.serverId) !== null);
}

function readInboxJumpSeq(raw: number | string | string[] | undefined): number | null {
    const value = Array.isArray(raw) ? raw[0] : raw;
    const seq = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
    return Number.isSafeInteger(seq) && seq > 0 ? seq : null;
}

export function readInboxItemFocus(raw: string | string[] | undefined, rawInvocationId?: string | string[], rawJumpSeq?: string | string[], rawInvocationAttempt?: string | string[], rawReview?: string | string[]): InboxItemFocus | null {
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (!value) return null;
    for (const kind of Object.keys(INBOX_ITEM_DETAIL_REGISTRY) as InboxItemFocus['kind'][]) {
        const prefix = INBOX_ITEM_DETAIL_REGISTRY[kind].prefix;
        if (!value.startsWith(prefix)) continue;
        const parts = value.slice(prefix.length).split(':');
        if (parts.length !== (kind === 'automation_run' || kind === 'discussion' || kind === 'execution_run' ? 3 : 2)
            && !(kind === 'execution_run' && parts.length === 4 && parts[2] === 'machine')) return null;
        try {
            const serverId = decodeURIComponent(parts[0]!).trim();
            const id = decodeURIComponent(parts[1]!).trim();
            if (!(serverId || kind === 'approval') || !id) return null;
            if (kind === 'automation_run') {
                const automationId = decodeURIComponent(parts[2]!).trim();
                return automationId ? { kind, serverId, id, automationId } : null;
            }
            if (kind === 'discussion') {
                const messageId = decodeURIComponent(parts[2]!).trim();
                return messageId ? { kind, serverId, id, messageId } : null;
            }
            if (kind === 'execution_run') {
                if (parts.length === 4) {
                    const machineId = decodeURIComponent(parts[3]!).trim();
                    return machineId ? { kind, serverId, id, machineId } : null;
                }
                const sessionId = decodeURIComponent(parts[2]!).trim();
                return sessionId ? { kind, serverId, id, sessionId } : null;
            }
            const invocationId = kind === 'workflow_run' ? readWorkflowInvocationId(rawInvocationId) : null;
            const invocationAttempt = invocationId ? readWorkflowInvocationAttempt(rawInvocationAttempt) : undefined;
            if (invocationAttempt === null) return null;
            const reviewOverview = kind === 'workflow_run' && !invocationId && readWorkflowReviewOverviewIntent({ review: rawReview });
            const jumpSeq = kind === 'session' ? readInboxJumpSeq(rawJumpSeq) : null;
            return { kind, serverId, id, ...(invocationId ? { invocationId } : {}),
                ...(invocationAttempt === undefined ? {} : { invocationAttempt }), ...(reviewOverview ? { reviewOverview: true } : {}),
                ...(jumpSeq === null ? {} : { jumpSeq }) };
        } catch { return null; }
    }
    return null;
}

/** Whether a needs-you row is the focused item: a Session's row in any of its forms, or the run's own row. */
export function isFocusedInboxWorkItem(item: InboxWorkItem, focus: InboxItemFocus | null, servedRunServerId?: string | null, servedAutomationServerId?: string | null): boolean {
    if (!focus) return false;
    const sameHome = (serverId: string | null | undefined) => Boolean(serverId)
        && areServerProfileIdentifiersEquivalent(serverId, focus.serverId);
    if (item.kind === 'approval') {
        return isFocusedInboxApproval(item.artifact.id,
            resolveApprovalHomeServerId(item.artifact.header, item.artifact.sourceServerId), focus);
    }
    if (item.kind === 'task_return') return focus.kind === 'task_return' && item.key === focus.id && sameHome(item.serverId);
    if (item.kind === 'automation_run') return focus.kind === 'automation_run' && item.row.id === focus.id
        && item.row.automation?.automationId === focus.automationId && sameHome(servedAutomationServerId);
    if (focus.kind === 'approval' || focus.kind === 'notice' || focus.kind === 'automation_run') return false;
    switch (item.kind) {
        case 'session':
            return focus.kind === 'session' && item.entry.candidate.sessionId === focus.id
                && sameHome(item.entry.candidate.address?.serverId ?? item.entry.candidate.serverId);
        case 'workflow_run':
            return focus.kind === 'workflow_run' && item.runId === focus.id && sameHome(servedRunServerId);
        case 'stalled':
        case 'landing':
        case 'snoozed':
            return focus.kind === 'session' && item.session.id === focus.id && sameHome(item.session.serverId);
    }
}

/** Whether an approval row is the selected item. */
export function isFocusedInboxApproval(artifactId: string, serverId: string, focus: InboxItemFocus | null): boolean {
    if (focus?.kind !== 'approval' || focus.id !== artifactId) return false;
    return focus.serverId === '' ? serverId === '' : areServerProfileIdentifiersEquivalent(serverId, focus.serverId);
}
