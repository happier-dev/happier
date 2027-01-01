import type { AskedRequest } from '@/components/questions/askSomebody/askedRequest';
import { buildTriageEntryPageV1, triageEntryRowKey } from '@happier-dev/triage-protocol/v1';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { readWorkflowRunFailureSeenInput } from '@/sync/domains/workflows/workflowRunDetailActions';
import type { InboxWorkGroup } from '@/activity/presentation/buildInboxWorkGroups';
import type { useManagedMachineDeletionAttention } from '@/activity/source/useManagedMachineDeletionSource';
import { t } from '@/text';
import { describeManagedProvisionerKind } from '@/components/settings/machines/managed/managedProvisionerKind';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { classifyInboxSessionCandidate, readInboxSessionTopRequest, type InboxSessionPresentation } from '@/activity/presentation/buildInboxSessionPresentation';
import { type AccountNoticeArtifact } from '@/sync/domains/artifacts/usageNoticeArtifacts';
import { buildTaskAddressKeyV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import { taskAskNoticeTitle } from './taskAskNoticeTitle';
import { sharedCheckNoticeText, type SharedCheckNotice } from './sharedCheckNoticeText';
import { isWorkSuggestionNoticeV1, projectAccountNoticeInboxItemV1, projectOpenUsageNoticeHeaderV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { rankPendingRequest, type PendingOccurrenceOrder, type PendingOccurrenceRank } from '@/activity/presentation/rankPendingOccurrences';
import { compareInboxNeedsYouRanks, inboxNeedsYouRank } from './inboxItemSelection';
import { shallow } from 'zustand/shallow';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { resolveInboxItemPageRoute, type InboxItemFocus } from './inboxItemFocus';
import { deploymentVersionAnswerNoticeText, deploymentVersionQuestionNoticeText } from './deploymentVersionQuestionNoticeText';
import { deploymentVersionResultNoticeText, type DeploymentVersionResultSubject } from './deploymentVersionResultNoticeText';
import { teamUsageBudgetNoticeText } from './teamUsageBudgetNoticeText';
import { readInboxWorkflowFailureReason, readInboxWorkflowRunTitle } from './workGroups/inboxWorkflowReason';
import { formatAutomationRunStateLabel } from '@/components/automations/list/automationListFormatting';
import { reviewAttentionByline } from '@/components/reviews/list/reviewSubjectLabel';
import { formatReviewRequesterByline, reviewRequesterPrincipal } from '@/components/reviews/reviewRequesterPresentation';
import { buildAgentRequestSemanticSummary } from '@happier-dev/protocol/activity/agentRequestSummary';
import type { SessionQuestionContextV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import type { PersonalFollowOnceOccurrenceV1, PersonalRunFollowOnceOccurrenceV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import type { DiscussionAnchorV1 } from '@happier-dev/protocol/discussions/replyTargets';
import { resolveAccountActorPresentation } from '@/sync/domains/account/accountActorPresentation';
import { readDiscussionForwardedGuest, readDiscussionMessagePreview } from '@/components/discussions/discussionTimelineProjection';
import { isInboxSessionStatusOnly, readInboxSessionTitle } from './sessionAttention/inboxSessionPrivacy';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';
import { resolveExecutionRunTitle } from '@/components/sessions/runs/resolveExecutionRunTitle';
import { isExecutionRunActive, type ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { readExecutionRunAttentionRequestIds } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { readExecutionRunAgentActivityStatus, resolveAgentActivityStatusPresentation } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import { describeWorkerUpdateHeadline, resolveWorkStatusTone, type WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import { admittedInboxDiscussionOccurrences, inboxItemView, type InboxDiscussionSource, type InboxItemView, type InboxItemType } from './inboxItemProjection';
import type { InboxPluginSessionRow } from './inboxItemProjection';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { resolveApprovalHomeServerId } from '@/components/approvals/approvalHomeServerId';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionAttentionStanding } from '@happier-dev/protocol/sessions/organization/standings';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { areSessionAppearanceColorsEqual, type SessionAppearanceColor } from '@/sync/domains/session/organization/appearanceColor';
import { readSessionInputAuthority } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { readStoredSessionTranscriptForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import type { StorageState } from '@/sync/store/types';
import { readSessionRecordingVisibility } from '@/sync/store/sessionRecordingVisibility';
import type { SessionRecordingVisibility } from '@/sync/domains/session/listing/recordingPrivacy';
import type { ManagedMachineSignInOccurrenceV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { selectSessionRelationRecords } from '@/components/sessions/work/reportSubtree';
import { readSessionPresentationRecord, readSessionPresentationInputDisplay, readSessionPresentationInputSource,
    type SessionPresentationRecord, type SessionRelationRecord,
    type SessionListPresentationSource } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
export { inboxItemView, type InboxDiscussionSource, type InboxItemView, type InboxItemType } from './inboxItemProjection';
export const INBOX_ITEM_VIEWS = ['needs_you', 'updates', 'mentions'] as const satisfies readonly InboxItemView[];
export function getInboxNeedsYouItemTypes() {
    return ['approval', 'decision', 'blocked'] as const;
}

export { INBOX_NEEDS_YOU_GROUPS, inboxNeedsYouGroupOf, selectInboxItemsForView, type InboxNeedsYouGroup } from './inboxItemSelection';

export type InboxMachineSignInTarget = Readonly<{
    kind: 'managed_machine_sign_in_approval';
    serverId: string;
    requesterAccountId: string;
    homeId: string;
    managedId: string;
    operationId: string;
    taskId: string;
}>;

// An explicit consumer opts in to this item. The generic Inbox row accepts only InboxItem.
export type InboxMachineSignInItem = Readonly<{
    key: string;
    type: 'confirm_machine_sign_in';
    view: Extract<InboxItemView, 'needs_you'>;
    machine: Readonly<{ homeId: string; id: string }>;
    openTarget: InboxMachineSignInTarget;
}>;

export function buildInboxMachineSignInItems(
    scope: ServerAccountScope,
    occurrences: readonly ManagedMachineSignInOccurrenceV1[],
    previous?: readonly InboxMachineSignInItem[],
): readonly InboxMachineSignInItem[] {
    const items: InboxMachineSignInItem[] = [];
    for (const occurrence of occurrences) {
        if (occurrence.state !== 'pending' || occurrence.requesterAccountId !== scope.accountId) continue;
        const { requesterAccountId, homeId, managedId, operationId, taskId } = occurrence;
        items.push({
            key: serverAccountScopedResourceKey(scope, 'managed-sign-in', homeId, managedId, operationId, taskId),
            type: 'confirm_machine_sign_in',
            view: 'needs_you',
            machine: { homeId, id: managedId },
            openTarget: { kind: 'managed_machine_sign_in_approval', serverId: scope.serverId,
                requesterAccountId, homeId, managedId, operationId, taskId },
        });
    }
    return retainKeyedRows(previous, items, item => item.key);
}

export type AccountNoticeInboxEntry = AccountNoticeArtifact;
export type InboxExecutionRunAddress = Readonly<{ serverId: string } & (
    { sessionId: string; machineId?: never } | { machineId: string; sessionId?: never }
)>;
export type InboxExecutionRun = Readonly<{ address: InboxExecutionRunAddress; run: ExecutionRunPublicState;
    unavailable?: 'target_unavailable'; persistent?: boolean; onceDeliveries?: readonly PersonalRunFollowOnceOccurrenceV1[] }>;
/** A fulfilled attention receipt is actionable only while its exact source request still exists. */
export function readInboxExecutionRunOnceDeliveries(entry: InboxExecutionRun): readonly PersonalRunFollowOnceOccurrenceV1[] {
    return (entry.onceDeliveries ?? []).filter(delivery => {
        const { original } = delivery;
        if (original.source.kind !== 'execution_run' || original.source.runId !== entry.run.runId) return false;
        if ('sessionId' in original.source ? original.source.sessionId !== entry.address.sessionId
            || entry.address.machineId !== undefined : original.source.machineId !== entry.address.machineId
                || entry.address.sessionId !== undefined) return false;
        if (delivery.event.kind !== 'needs_you') return true;
        if (!('permissionRequests' in original) || delivery.event.type === 'blocked') return false;
        const { attention } = entry.run;
        const requestIds = readExecutionRunAttentionRequestIds(attention, delivery.event.type);
        return original.permissionRequests.some(request => requestIds.includes(request.requestId)
            && (!attention?.requests || attention.requests.some(current => current.requestId === request.requestId
                && current.createdAt === request.createdAt)));
    });
}
export function classifyInboxExecutionRun(run: ExecutionRunPublicState): 'approval' | 'decision' | 'update' | null {
    if (run.status !== 'running') return null;
    if (run.attention?.kind === 'permission_required') return 'approval';
    if (run.attention?.kind === 'user_action_required') return 'decision';
    return isExecutionRunActive(run) ? 'update' : null;
}

function classifyInboxExecutionRunWithOnceDeliveries(
    entry: InboxExecutionRun,
    onceDeliveries: readonly PersonalRunFollowOnceOccurrenceV1[],
): InboxItemType | null {
    const event = onceDeliveries.find(delivery => delivery.event.kind === 'needs_you')?.event;
    return (entry.persistent !== false ? classifyInboxExecutionRun(entry.run) : null)
        ?? (event?.kind === 'needs_you' ? event.type : onceDeliveries.length ? 'update' : null);
}

/** A Run's row placement, shared with the closed Inbox summary. */
export function classifyInboxExecutionRunEntry(entry: InboxExecutionRun): InboxItemType | null {
    return classifyInboxExecutionRunWithOnceDeliveries(entry, readInboxExecutionRunOnceDeliveries(entry));
}
export type InboxItem = Readonly<SharedCheckNotice & {
    /** Exact readable operation explaining this existing health condition. */
    expectedDuring?: AccountNoticeArtifact['expectedDuring'];
    appearanceColor?: SessionAppearanceColor | null;
    key: string;
    producer: 'live' | 'notice';
    type: InboxItemType;
    view: InboxItemView;
    title: string;
    context: string | null;
    /** Row-only presentation; source.displayName remains the source's identity. */
    sourceLabel?: string;
    /** Keep an actionable notice's title and consequence readable in a narrow row. */
    wrapNoticeCopy?: true;
    createdAt: number;
    pending?: PendingOccurrenceRank;
    read: boolean;
    remindAt?: number;
    focus: Exclude<InboxItemFocus, { kind: 'cause' }>;
    pageRoute: string;
    taskReturnTargets?: readonly Readonly<{ id: string; title: string; pageRoute: string; owner?: string | null;
        worker: SessionAddress; report?: string }>[];
    workStatus?: WorkStatusPresentation;
    phase?: 'attention' | 'live';
    /** The owning record, never a mirrored Inbox lifecycle. */
    source: Readonly<{ kind: string; id: string; serverId: string; displayName?: string | null; pluginId?: string; onceDelivery?: PersonalFollowOnceOccurrenceV1;
        onceDeliveries?: readonly PersonalRunFollowOnceOccurrenceV1[];
        workflowFailureSeen?: NonNullable<ReturnType<typeof readWorkflowRunFailureSeenInput>>;
        /** The Session the row names this item from; the mounted row demands its content. */
        session?: SessionAddress }>;
    /** Account byline or producing Session name; never inferred from the source owner. */
    author?: Readonly<{ name: string; isSelf?: boolean; avatar?: ReturnType<typeof resolveAccountActorPresentation>['avatar'] }> | null;
    /** The Session whose Agent wrote it: the row leads with that Agent's mark. */
    producerSession?: SessionAddress;
    excerpt?: string | null;
    pluginSessionRows?: readonly InboxPluginSessionRow[];
    /** A pending machine sign-in's exact occurrence: the row answers this task, never a replacement. */
    machineSignIn?: InboxMachineSignInTarget;
    /** An approved step that failed: the receipt its row reads the title and the reason from. */
    failedReceipt?: DecryptedArtifact;
    /** The immediate lead; an unavailable or unreadable lead has no display title. */
    reportsTo?: Readonly<{ address: SessionAddress; title: string | null }>;
    /** Latest matching WorkerUpdate already held in the lead's readable transcript. */
    workerUpdateHeadline?: string;
    question?: SessionQuestionContextV1 & Readonly<{
        requestId: string;
        currentHandler: Readonly<{ kind: 'person' }> | Readonly<{ kind: 'session'; address: SessionAddress }>;
    }>;
    /** The exact admitted input named by an addressed Session row. */
    addressedInput?: Readonly<{ requestLocalId: string; text: string; recipientId: string }>;
    discussion?: Readonly<{
        accountId: string;
        messageRef: DiscussionOpenedMessageV1['messageRef'];
        seq: number;
        /** How many unread messages this row stands for; more than one only for a Discussion's updates. */
        newMessageCount: number;
        anchor: DiscussionAnchorV1 | null;
        replyTarget?: DiscussionOpenedMessageV1['replyTarget'];
        proposalDisposition?: DiscussionOpenedMessageV1['docEditProposalDispositionV1'];
        askedRequest?: AskedRequest;
    }>;
}>;
export type InboxItemsInput = Readonly<{
    order?: PendingOccurrenceOrder;
    isRecordingVisible?: SessionRecordingVisibility;
    workGroups: readonly InboxWorkGroup[];
    sessionPresentation: InboxSessionPresentation;
    workflowServerId: string | null;
    accountServerId: string | null;
    notices: readonly AccountNoticeInboxEntry[];
    tasksByAddress?: ReadonlyMap<string, Readonly<{ title: string }>>;
    managedComputerNoticeNames?: ReadonlyMap<AccountNoticeArtifact, string>;
    signInDescriptions?: ReadonlyMap<string, string>;
    executionRuns?: readonly InboxExecutionRun[];
    machineDeletionEntries?: ReturnType<typeof useManagedMachineDeletionAttention>;
    /** Pending sign-ins with the managed Machine's name from its inventory (null until read). */
    machineSignIns?: readonly Readonly<{ item: InboxMachineSignInItem; name: string | null }>[];
    workflowRunOnceDeliveries?: ReadonlyMap<string, readonly PersonalRunFollowOnceOccurrenceV1[]>;
    automationPresentation?: ReadonlyMap<string, { title?: string; causeLabel?: string }>;
    /** Already resolved package names from the app's Account-scoped plugin projection. */
    pluginDisplayNames?: ReadonlyMap<string, string>;
    /** People who asked for a review or a change, by principal. */
    reviewRequesterNames?: ReadonlyMap<string, string> | null;
    deploymentQuestionSubjects?: ReadonlyMap<string, DeploymentVersionResultSubject> | null;
    viewerAccountId?: string | null;
    /** Approved steps that failed and no Run's own row tells. */
    failedReceipts?: readonly DecryptedArtifact[];
    /** Each approval's own title (`useInboxApprovalTitles`), keyed by its Artifact. The stored sentence is not a title. */
    approvalTitles?: ReadonlyMap<string, string>;
    /** Loaded exact-Home requester names, keyed by their owning approval Artifact. */
    approvalSourceDisplayNames?: ReadonlyMap<string, string | null>;
    discussions?: InboxDiscussionSource | null;
    pluginSessionRows?: readonly InboxPluginSessionRow[];
    sessionsById?: Readonly<Record<string, Session>>;
    sessionListRowsByServerId?: StorageState['sessionListRowsByServerId'];
    /** Admitted transcript state only; projecting Inbox rows never hydrates message bodies. */
    sessionMessagesById?: StorageState['sessionMessages'];
    attentionStandings?: Readonly<Record<string, SessionAttentionStanding>>;
}>;


/** The Session a failed receipt's request came from: the one that asked, else the one it was made in. */
export function readFailedReceiptSession(artifact: DecryptedArtifact): SessionAddress | null {
    const header = artifact.header;
    const sessionId = [header?.askingSessionId, header?.sessionId].find((id): id is string => typeof id === 'string' && id.trim().length > 0);
    return normalizeSessionAddress(resolveApprovalHomeServerId(header, artifact.sourceServerId), sessionId ?? null);
}

/** One transient row projection over live owners and private Account notice Artifacts. */
function readApprovalRequesterSession(source: Readonly<Record<string, unknown>>): Readonly<{ session?: SessionAddress }> {
    const session = normalizeSessionAddress(resolveApprovalHomeServerId(source), typeof source.sessionId === 'string' ? source.sessionId : null);
    return session ? { session } : {};
}

export function buildInboxItems(input: InboxItemsInput, previous: readonly InboxItem[] = []): readonly InboxItem[] {
    const rows: InboxItem[] = [];
    const isRecordingVisible = input.isRecordingVisible ?? readSessionRecordingVisibility();
    for (const entry of input.machineDeletionEntries ?? []) {
        const focus = { kind: 'managed_machine', serverId: entry.serverId, id: entry.managedId } as const;
        rows.push({ key: `managed-machine:${entry.key}`, producer: 'live', type: 'blocked', view: 'needs_you',
            title: entry.name,
            context: t('managedRetention.consequence.deleteAt', { time: formatAsOfTime(entry.reminder.notice.at) }),
            createdAt: entry.reminder.remindAt, read: false, focus, pageRoute: resolveInboxItemPageRoute(focus),
            source: { kind: 'managed_machine', serverId: entry.serverId, id: entry.managedId } });
    }
    // A sign-in asks the person to approve: it reads with the approvals, and opens its Machine's page.
    for (const { item, name } of input.machineSignIns ?? []) {
        const { serverId, managedId } = item.openTarget;
        const focus = { kind: 'managed_machine', serverId, id: managedId } as const;
        rows.push({ key: item.key, producer: 'live', type: 'approval', view: 'needs_you',
            title: t('machineSignIn.inboxTitle'), context: null, sourceLabel: name ?? t('common.machine'),
            createdAt: 0, read: false, focus, pageRoute: resolveInboxItemPageRoute(focus), machineSignIn: item.openTarget,
            source: { kind: 'managed_machine_sign_in', serverId, id: item.key } });
    }
    for (const artifact of input.failedReceipts ?? []) {
        const session = readFailedReceiptSession(artifact);
        const focus = { kind: 'approval', id: artifact.id,
            serverId: resolveApprovalHomeServerId(artifact.header, artifact.sourceServerId ?? input.accountServerId) } as const;
        rows.push({ key: `approval-receipt:${JSON.stringify([focus.serverId, artifact.id])}`, producer: 'live', type: 'update', view: 'updates',
            title: input.approvalTitles?.get(artifact.id) ?? artifact.title ?? '', failedReceipt: artifact, context: t('approvals.status.failed'), createdAt: artifact.updatedAt, read: false, focus,
            // It opens where the request came from; a request no Session made opens itself.
            pageRoute: resolveInboxItemPageRoute(session ? { kind: 'session', id: session.sessionId, serverId: session.serverId } : focus),
            source: { kind: 'approval_receipt', id: artifact.id, serverId: focus.serverId,
                displayName: input.approvalSourceDisplayNames?.get(artifact.id) ?? null, ...(session ? { session } : {}) } });
    }
    // Resolve each Home once within this projection through the existing relation reader.
    const relationRecordsByHome = new Map<string, Readonly<Record<string, SessionRelationRecord>>>();
    const readRelationRecord = (sessionId: string, serverId: string) => {
        let records = relationRecordsByHome.get(serverId);
        if (!records) {
            records = selectSessionRelationRecords(input.sessionsById ?? {}, serverId, input.sessionListRowsByServerId);
            relationRecordsByHome.set(serverId, records);
        }
        return records[sessionId];
    };
    const readSessionFacts = (session: SessionPresentationRecord, serverId: string,
        source?: SessionListPresentationSource): Pick<InboxItem, 'reportsTo' | 'workerUpdateHeadline'> => {
        if (isInboxSessionStatusOnly(session, serverId)
            || session.serverId && !areServerProfileIdentifiersEquivalent(session.serverId, serverId)) return {};
        const managerSessionId = readSessionManagerSessionIdV1(source?.relations ?? session);
        if (!managerSessionId) return {};
        const address = { serverId, sessionId: managerSessionId };
        const candidate = readRelationRecord(managerSessionId, serverId);
        const lead = candidate?.serverId && areServerProfileIdentifiersEquivalent(candidate.serverId, serverId)
            && !isInboxSessionStatusOnly(readSessionPresentationInputDisplay(candidate), serverId) ? candidate : null;
        const reportsTo = { address, title: lead ? readInboxSessionTitle(readSessionPresentationInputDisplay(lead), serverId) : null };
        if (!lead || !input.sessionMessagesById) return { reportsTo };
        const transcript = readStoredSessionTranscriptForAddress({
            sessions: input.sessionsById, sessionMessages: input.sessionMessagesById,
        }, address);
        const update = transcript?.latestWorkerUpdates?.session?.[session.id];
        const workerUpdateHeadline = update ? describeWorkerUpdateHeadline(update, { title: readInboxSessionTitle(session, serverId) }) : undefined;
        return { reportsTo, ...(workerUpdateHeadline ? { workerUpdateHeadline } : {}) };
    };
    const readAddressedInput = (focus: Extract<InboxItemFocus, { kind: 'session' }>, currentInputLocalId?: string): Pick<InboxItem, 'addressedInput'> => {
        if (!currentInputLocalId) return {};
        const address = { serverId: focus.serverId, sessionId: focus.id };
        if (!isRecordingVisible(address)) return {};
        const transcript = readStoredSessionTranscriptForAddress({
            sessions: input.sessionsById, sessionMessages: input.sessionMessagesById,
        }, address);
        const messageId = transcript?.reducerState.localIds.get(currentInputLocalId);
        const message = messageId ? transcript?.messagesById[messageId] : undefined;
        if (message?.kind !== 'user-text' || message.seq === undefined || message.localId !== currentInputLocalId) return {};
        const authority = readSessionInputAuthority(message.meta, 'stored');
        if (!authority?.replyIntent || (authority.v === 1 && authority.returnedAnswer)) return {};
        const recipientId = authority.sourceSession?.sourceSessionId ?? authority.replyIntent.humanOrigin?.sessionId;
        if (!recipientId) return {};
        return { addressedInput: { requestLocalId: message.localId, text: message.displayText ?? message.text, recipientId } };
    };
    for (const group of input.workGroups) for (const item of group.items) {
        if (item.kind === 'session') {
            const candidate = item.entry.candidate;
            const serverId = candidate.address?.serverId ?? candidate.serverId;
            if (!serverId) continue;
            const pending = readInboxSessionTopRequest(item.entry);
            const { type, view, onceDelivery } = classifyInboxSessionCandidate(candidate, pending?.questionV1?.type);
            if (type === null || view === null) continue;
            const semantic = pending?.questionV1 ? buildAgentRequestSemanticSummary({
                kind: 'user_action', toolName: pending.tool, toolInput: pending.arguments, questionV1: pending.questionV1,
            }) : null;
            const questions = semantic?.questions ?? [];
            const proposalHeadline = semantic && semantic.questions.length === 0 ? semantic.firstQuestionText : null;
            const captions = questions.flatMap(({ question, pictureDescription, pageDescription, choices }) => {
                const descriptions = [
                    pictureDescription,
                    pageDescription,
                    ...choices.flatMap(choice => choice.pictureDescription ? [`${choice.label}: ${choice.pictureDescription}`] : []),
                ].filter(Boolean);
                return descriptions.length > 0 ? [question, ...descriptions] : [];
            });
            const focus = { kind: 'session', id: candidate.sessionId, serverId,
                ...(onceDelivery?.transcriptSeq ? { jumpSeq: onceDelivery.transcriptSeq } : {}) } as const;
            rows.push({ key: item.key, producer: 'live', type, view, title: candidate.title,
                appearanceColor: item.entry.appearanceColor ?? null,
                context: [candidate.subtitle, proposalHeadline, ...captions].filter(Boolean).join('\n') || null, read: false, focus,
                createdAt: pending?.createdAt ?? candidate.presentationSource?.lifecycle.updatedAt ?? candidate.session.updatedAt,
                ...(pending ? { pending: rankPendingRequest(pending) } : {}),
                workStatus: candidate.workStatus,
                ...readSessionFacts(candidate.session, serverId, candidate.presentationSource),
                ...readAddressedInput(focus, candidate.session.latestTurnAuthorityInput?.localId),
                ...(pending?.questionV1 ? { question: { ...pending.questionV1, requestId: pending.id,
                    currentHandler: pending.currentHandler?.kind === 'session'
                        ? { kind: 'session' as const, address: { serverId, sessionId: pending.currentHandler.sessionId } }
                        : { kind: 'person' as const } } } : {}),
                pageRoute: resolveInboxItemPageRoute(focus), source: { kind: 'session', id: candidate.sessionId, serverId, displayName: candidate.title,
                    ...(onceDelivery ? { onceDelivery } : {}) } });
        } else if (item.kind === 'workflow_run') {
            if (!input.workflowServerId) continue;
            const summary = item.row.summary;
            const held = summary?.heldStep;
            const focus = held?.kind === 'child_session_permission'
                ? { kind: 'session', id: held.sessionId, serverId: input.workflowServerId } as const
                : { kind: 'workflow_run', id: item.runId, serverId: input.workflowServerId } as const;
            const workStatus = summary ? resolveWorkStatusTone({ kind: 'workflow_run', facts: readWorkflowRunWorkStatusFacts(summary) }) : null;
            const type = workStatus?.attentionType ?? 'update';
            const view = inboxItemView(type);
            const onceDeliveries = input.workflowRunOnceDeliveries?.get(item.runId)?.filter(delivery =>
                delivery.event.kind !== 'needs_you' || type === delivery.event.type);
            const title = readInboxWorkflowRunTitle(item.row);
            const workflowFailureSeen = readWorkflowRunFailureSeenInput(summary, input.viewerAccountId);
            rows.push({ key: item.key, producer: 'live', type, view,
                title, context: item.heldStepLabel ?? readInboxWorkflowFailureReason(summary),
                createdAt: item.row.updatedAt, read: false, focus, pageRoute: resolveInboxItemPageRoute(focus),
                ...(workStatus ? { workStatus } : {}),
                source: { kind: 'workflow_run', id: item.runId, serverId: input.workflowServerId,
                    displayName: title,
                    ...(workflowFailureSeen ? { workflowFailureSeen } : {}),
                    ...(onceDeliveries?.length ? { onceDeliveries } : {}) } });
        } else if (item.kind === 'task_return') {
            const focus = { kind: 'task_return', id: item.key, serverId: item.serverId } as const;
            const type = item.reviewAt === undefined ? 'update' : 'decision';
            const view = inboxItemView(type);
            const { title, at } = item.returns[0];
            const targets = item.returns.map(row => ({
                id: triageEntryRowKey(row.task), title: row.title, owner: row.owner,
                worker: { serverId: row.serverId, sessionId: row.worker }, ...(row.report === undefined ? {} : { report: row.report }),
                pageRoute: buildPluginAppPageRoutePath(buildTriageEntryPageV1(row.task)),
            }));
            rows.push({ key: item.key, producer: 'live', type, view, title, context: null,
                createdAt: item.reviewAt ?? at ?? 0, read: type === 'update',
                ...(type === 'decision' ? { pending: { kind: 'other', createdAt: item.reviewAt ?? null, requestId: item.key } } : {}),
                // One Task opens itself; several about the same issue open the choice between them.
                focus, pageRoute: targets.length === 1 ? targets[0]!.pageRoute : resolveInboxItemPageRoute(focus, { view }),
                taskReturnTargets: targets,
                source: { kind: 'task_return', id: item.key, serverId: item.serverId } });
        } else if (item.kind === 'automation_run') {
            const run = item.row.automation;
            const serverId = group.root.kind === 'automation' ? group.root.serverId : null;
            if (!run || !serverId) continue;
            const focus = { kind: 'automation_run', id: run.id, automationId: run.automationId, serverId } as const;
            const presentation = input.automationPresentation?.get(item.key);
            const onceDeliveries = input.workflowRunOnceDeliveries?.get(run.id)?.filter(delivery => delivery.event.kind !== 'needs_you');
            rows.push({ key: item.key, producer: 'live', type: 'update', view: 'updates',
                title: presentation?.title ?? formatAutomationRunStateLabel(run),
                context: presentation?.causeLabel ?? null, createdAt: item.row.updatedAt, read: false, focus, pageRoute: resolveInboxItemPageRoute(focus),
                source: { kind: 'automation_run', id: run.id, serverId, displayName: presentation?.title ?? null,
                    ...(onceDeliveries?.length ? { onceDeliveries } : {}) } });
        } else if (item.kind === 'approval') {
            const focus = { kind: 'approval', id: item.artifact.id,
                serverId: resolveApprovalHomeServerId(item.approval.source, item.artifact.sourceServerId ?? input.accountServerId) } as const;
            // One-shot decisions are the mounted row's (ApprovalInboxCard, with requester authority), never derived per build.
            rows.push({ key: item.key, producer: 'live', type: 'approval', view: 'needs_you', title: input.approvalTitles?.get(item.artifact.id) ?? item.artifact.title ?? '',
                context: null, createdAt: item.artifact.createdAt, read: false, focus, pageRoute: resolveInboxItemPageRoute(focus),
                source: { kind: 'approval', id: item.artifact.id, serverId: focus.serverId,
                    displayName: input.approvalSourceDisplayNames?.get(item.artifact.id) ?? null,
                    ...readApprovalRequesterSession(item.approval.source) } });
        } else {
            const serverId = item.session.serverId;
            if (!serverId) continue;
            const title = readInboxSessionTitle(item.session, serverId);
            const focus = { kind: 'session', id: item.session.id, serverId } as const;
            rows.push({ key: item.key, producer: 'live', type: 'update', view: 'updates',
                title, context: null, createdAt: item.session.updatedAt,
                ...readSessionFacts(item.session, serverId),
                read: true, focus, pageRoute: resolveInboxItemPageRoute(focus),
                source: { kind: 'session', id: item.session.id, serverId, displayName: title } });
        }
    }
    const sessionItemsByServer = new Map<string, Map<string, number>>();
    const getSessionItemIndex = (serverId: string, sessionId: string): number | undefined =>
        sessionItemsByServer.get(serverId)?.get(sessionId);
    const setSessionItemIndex = (serverId: string, sessionId: string, index: number): void => {
        let bySession = sessionItemsByServer.get(serverId);
        if (!bySession) {
            bySession = new Map<string, number>();
            sessionItemsByServer.set(serverId, bySession);
        }
        bySession.set(sessionId, index);
    };
    for (let index = 0; index < rows.length; index += 1) {
        const row = rows[index]!;
        if (row.focus.kind === 'session') {
            setSessionItemIndex(row.focus.serverId, row.focus.id, index);
        }
    }
    for (const candidate of input.sessionPresentation.readySessions) {
        const serverId = candidate.address?.serverId ?? candidate.serverId;
        if (!serverId) continue;
        if (getSessionItemIndex(serverId, candidate.sessionId) !== undefined) continue;
        setSessionItemIndex(serverId, candidate.sessionId, rows.length);
        const { onceDelivery } = classifyInboxSessionCandidate(candidate);
        const focus = { kind: 'session', id: candidate.sessionId, serverId,
            ...(onceDelivery?.transcriptSeq ? { jumpSeq: onceDelivery.transcriptSeq } : {}) } as const;
        rows.push({ key: `session:${serverId}:${candidate.sessionId}`, producer: 'live', type: 'update', view: 'updates',
            appearanceColor: candidate.appearanceColor ?? null,
            title: candidate.title, context: candidate.subtitle || null, createdAt: candidate.lastTurnCompletedAt ?? candidate.presentationSource?.lifecycle.updatedAt ?? candidate.session.updatedAt,
            workStatus: candidate.workStatus,
            ...readSessionFacts(candidate.session, serverId, candidate.presentationSource),
            ...readAddressedInput(focus, candidate.session.latestTurnAuthorityInput?.localId),
            read: false, focus, pageRoute: resolveInboxItemPageRoute(focus), source: { kind: 'session', id: candidate.sessionId, serverId, displayName: candidate.title,
                ...(onceDelivery ? { onceDelivery } : {}) } });
    }
    for (const entry of input.executionRuns ?? []) {
        const { address, run } = entry;
        const onceDeliveries = readInboxExecutionRunOnceDeliveries(entry);
        const type = classifyInboxExecutionRunWithOnceDeliveries(entry, onceDeliveries);
        if (!type) continue;
        const focus = { kind: 'execution_run', id: run.runId, ...address } as const;
        const title = resolveExecutionRunTitle(run);
        const needsYou = type !== 'update';
        const activityStatus = needsYou ? 'waiting' : readExecutionRunAgentActivityStatus(run.status);
        rows.push({ key: `execution-run:${JSON.stringify([address.serverId, address.sessionId ?? null, address.machineId ?? null, run.runId])}`,
            producer: 'live', type, view: inboxItemView(type), title, context: null,
            createdAt: run.startedAtMs, read: false, focus, pageRoute: resolveInboxItemPageRoute(focus),
            // The question itself is its own row for whoever can answer it.
            phase: needsYou ? 'attention' : isExecutionRunActive(run) && !run.waitingFor ? 'live' : undefined,
            workStatus: resolveAgentActivityStatusPresentation(activityStatus, isExecutionRunActive(run),
                entry.unavailable ? false : undefined, !needsYou && run.waitingFor ? 'someone' : null).workStatus,
            source: { kind: 'execution_run', id: run.runId, serverId: address.serverId, displayName: title,
                ...(onceDeliveries.length ? { onceDeliveries } : {}) } });
    }
    for (const entry of input.notices) {
        const computer = entry.header.source.kind === 'host' && entry.header.source.topic === 'managed_computer'
            ? entry.header.source : null;
        const serverId = computer ? entry.artifact.sourceServerId : input.accountServerId;
        if (!serverId) continue;
        // An open usage notice (a connected service's usage, a Machine's resource alert) is drawn once, by its own
        // card from the same Artifact's usage projection; a generic row would repeat it with its raw payload.
        if (projectOpenUsageNoticeHeaderV1(entry.header)) continue;
        const focus = { kind: 'notice', id: entry.artifact.id, serverId } as const;
        const row = projectAccountNoticeInboxItemV1({ artifactId: entry.artifact.id, serverId,
            createdAt: entry.artifact.createdAt, header: entry.header,
            pageRoute: resolveInboxItemPageRoute(focus, { notice: entry.header }),
            pluginDisplayName: entry.header.source.kind === 'plugin' ? input.pluginDisplayNames?.get(entry.header.source.pluginId) : null });
        if (!row) continue;
        // An open health notice (failed deploy, failing service or backup) reads as failing; recovery stays quiet.
        const failing = entry.header.healthPhase === 'open' ? { workStatus: resolveWorkStatusTone({ kind: 'health_notice',
            facts: { word: t('inbox.work.healthNotice.failing') } }) } : {};
        const review = entry.header.reviewAttention;
        const reviewByline = review ? { sourceLabel: [
            reviewAttentionByline(review),
            formatReviewRequesterByline(reviewRequesterPrincipal(review.requestedBy, serverId),
                input.reviewRequesterNames, input.viewerAccountId),
        ].filter(label => label !== null).join(' · ') } : {};
        const signInDescription = entry.header.signInId ? input.signInDescriptions?.get(entry.header.signInId) ?? null : null;
        const signInPresentation = entry.header.signInId ? {
            title: t('settingsAccount.deviceSignIns.newSignIn'), context: signInDescription, excerpt: signInDescription,
        } : {};
        const copy = entry.header.teamUsageBudget ? teamUsageBudgetNoticeText(entry.header.teamUsageBudget)
            : deploymentVersionQuestionNoticeText(entry.header, input.reviewRequesterNames, input.deploymentQuestionSubjects)
                ?? deploymentVersionAnswerNoticeText(entry.header, input.reviewRequesterNames, input.deploymentQuestionSubjects)
                ?? deploymentVersionResultNoticeText(entry.header, input.deploymentQuestionSubjects)
                ?? sharedCheckNoticeText(row, input.reviewRequesterNames);
        const limit = computer?.cause === 'spending_limit' ? computer.target : null;
        // A provider's own limit, else that of the Team or the Home which pays for all of them.
        const limitCopy = limit === null ? null : limit.period === 'month' && limit.providerId !== undefined ? 'monthlyLimit'
            : limit.period === 'month' ? limit.teamId ? 'teamMonthlyLimit' : 'homeMonthlyLimit'
                : limit.teamId ? 'teamDailyLimit' : 'dailyLimit';
        const computerTitle = limitCopy ? t(`inbox.work.managedComputer.${limitCopy}Title`)
            : computer?.cause === 'stopped_files_delete'
                ? t('cloudComputers.filesDeletedOn', { date: formatAsOfTime(computer.deleteAt) })
                : computer && computer.cause !== 'spending_limit' ? t(`inbox.work.managedComputer.${computer.cause}`, { name: computer.target.kind === 'provider'
            ? describeManagedProvisionerKind(computer.target.provider)?.provider ?? null
            : input.managedComputerNoticeNames?.get(entry) ?? null }) : null;
        const computerContext = computer?.cause === 'stopped_files_delete'
            ? t('cloudComputers.startToKeepFiles')
            : limitCopy ? t(`inbox.work.managedComputer.${limitCopy}Body`)
                : computer?.cause === 'missed_restart' && entry.header.automaticRestartNowAsks
                    ? t('inbox.work.managedComputer.restartNowAsks') : null;
        const homeCheck = entry.header.homeCheck;
        const checkTitle = homeCheck ? t(entry.header.healthPhase === 'recovered'
            ? 'projects.deployments.monitoring.homeCheck.inboxRecovered'
            : 'projects.deployments.monitoring.homeCheck.inboxFailing', { name: homeCheck.name }) : null;
        const title = row.taskAsk ? taskAskNoticeTitle(row.taskAsk) : computerTitle ?? checkTitle;
        const taskTitle = row.taskAsk?.event === 'asked'
            ? input.tasksByAddress?.get(buildTaskAddressKeyV1(row.taskAsk.task))?.title : undefined;
        rows.push({ ...row, ...failing, ...reviewByline, ...signInPresentation,
            // A way to help asks for a choice, like a question.
            ...(isWorkSuggestionNoticeV1(entry.header) ? { type: 'decision' as const } : {}),
            ...(title ? { title } : {}),
            ...(taskTitle ? { context: taskTitle } : {}),
            ...(copy ? { title: copy.title, context: copy.body, excerpt: copy.body } : {}),
            ...(computerContext ? { context: computerContext, excerpt: computerContext } : {}),
            ...(computer || row.sharedChartCheckConsent ? { wrapNoticeCopy: true as const } : {}),
            ...(entry.expectedDuring ? { expectedDuring: entry.expectedDuring } : {}) });
    }
    if (input.discussions) {
        const { scope } = input.discussions;
        const participantMaps = new WeakMap<
            NonNullable<InboxDiscussionSource['entries'][number]['discussion']['participantAccounts']>,
            ReadonlyMap<string, NonNullable<InboxDiscussionSource['entries'][number]['discussion']['participantAccounts']>[number]>
        >();
        for (const { discussion, message, type, newMessageCount, askedRequest } of admittedInboxDiscussionOccurrences(input.discussions)) {
            const title = (discussion.anchor?.kind === 'doc'
                ? input.discussions.docDisplayNames?.get(discussion.anchor.doc.ref.artifactId)
                : input.discussions.taskDisplayNames?.get(discussion.id)) || discussion.title;
            const guest = readDiscussionForwardedGuest(message);
            const producerName = message.producerV1?.kind === 'agent'
                ? input.discussions.sessionDisplayNames?.get(message.producerV1.sessionId) : null;
            const focus = { kind: 'discussion', serverId: scope.serverId, id: discussion.id, messageId: message.id } as const;
            let participantsById: ReadonlyMap<string, NonNullable<typeof discussion.participantAccounts>[number]> | undefined;
            if (discussion.participantAccounts && discussion.participantAccounts.length > 0) {
                participantsById = participantMaps.get(discussion.participantAccounts);
                if (!participantsById) {
                    const indexedParticipants = new Map<string, NonNullable<typeof discussion.participantAccounts>[number]>();
                    for (const candidate of discussion.participantAccounts) {
                        if (!indexedParticipants.has(candidate.accountId)) {
                            indexedParticipants.set(candidate.accountId, candidate);
                        }
                    }
                    participantMaps.set(discussion.participantAccounts, indexedParticipants);
                    participantsById = indexedParticipants;
                }
            }
            rows.push({ key: `discussion:${scope.serverId}:${discussion.id}:${message.id}`, producer: 'live',
                type, view: inboxItemView(type), title: title ?? discussion.id, context: null,
                createdAt: message.createdAt, read: discussion.lastReadSeq !== null && message.seq <= discussion.lastReadSeq,
                focus, pageRoute: resolveInboxItemPageRoute(focus, { discussionAnchor: discussion.anchor }),
                source: { kind: 'discussion', id: discussion.id, serverId: scope.serverId, displayName: title },
                author: guest ? { name: guest.name ?? t('teams.role.guest') } : message.producerV1 ? producerName ? { name: producerName } : null
                    : message.accountActor && message.accountActor.accountId === message.authorAccountId
                        ? resolveAccountActorPresentation({ ...message.accountActor, serverId: scope.serverId }, scope) : null,
                excerpt: readDiscussionMessagePreview(message.content, {
                    account: accountId => {
                        const actor = participantsById?.get(accountId)
                            ?? (message.accountActor?.accountId === accountId ? message.accountActor : null);
                        return actor ? resolveAccountActorPresentation({ ...actor, serverId: scope.serverId }, scope).name : null;
                    },
                    session: sessionId => input.discussions?.sessionDisplayNames?.get(sessionId) ?? null,
                    isSessionVisible: sessionId => isRecordingVisible({ serverId: scope.serverId, sessionId }),
                }),
                ...(message.producerV1?.kind === 'agent' ? { producerSession: { serverId: scope.serverId, sessionId: message.producerV1.sessionId } } : {}),
                discussion: { accountId: scope.accountId, messageRef: message.messageRef, seq: message.seq, newMessageCount, anchor: discussion.anchor,
                    ...(askedRequest ? { askedRequest } : {}),
                    ...(message.replyTarget ? { replyTarget: message.replyTarget } : {}),
                    ...(message.docEditProposalDispositionV1 ? { proposalDisposition: message.docEditProposalDispositionV1 } : {}) } });
        }
    }
    const pluginRowsByServer = new Map<string, Map<string, InboxPluginSessionRow[]>>();
    for (const row of input.pluginSessionRows ?? []) {
        const { serverId, sessionId } = row.row.session;
        let bySession = pluginRowsByServer.get(serverId);
        if (!bySession) {
            bySession = new Map<string, InboxPluginSessionRow[]>();
            pluginRowsByServer.set(serverId, bySession);
        }
        let grouped = bySession.get(sessionId);
        if (!grouped) {
            grouped = [];
            bySession.set(sessionId, grouped);
        }
        grouped.push(row);
    }
    for (const [serverId, bySession] of pluginRowsByServer) {
        for (const [sessionId, grouped] of bySession) {
            const index = getSessionItemIndex(serverId, sessionId);
            if (index !== undefined) rows[index] = { ...rows[index]!, pluginSessionRows: grouped };
            else {
                const row = grouped[0]!.row;
                const standing = input.attentionStandings?.[buildSessionOrganizationSessionKey(row.session.serverId, row.session.sessionId)];
                if (standing?.standing === false) continue;
                const candidate = readRelationRecord(row.session.sessionId, row.session.serverId);
                const source = candidate?.serverId && areServerProfileIdentifiersEquivalent(candidate.serverId, row.session.serverId)
                    ? candidate : undefined;
                const session = source ? readSessionPresentationRecord(source) : undefined;
                const presentation = source ? readSessionPresentationInputSource(source) : undefined;
                const title = source ? readInboxSessionTitle(readSessionPresentationInputDisplay(source), row.session.serverId) : row.title;
                const focus = { kind: 'session' as const, serverId: row.session.serverId, id: row.session.sessionId };
                rows.push({ key: `session:${row.session.serverId}:${row.session.sessionId}`, producer: 'live', type: 'update',
                    view: 'updates', title, context: session ? null : row.detail, createdAt: presentation?.lifecycle.updatedAt ?? session?.updatedAt ?? 0, read: true, focus,
                    pageRoute: resolveInboxItemPageRoute(focus), pluginSessionRows: grouped,
                    ...(session ? readSessionFacts(session, row.session.serverId, presentation) : {}),
                    source: { kind: 'session', serverId: row.session.serverId, id: row.session.sessionId,
                        ...(session ? { displayName: title } : {}) } });
            }
        }
    }
    const visibleRows = rows.filter(row => row.focus.kind === 'session'
        ? isRecordingVisible({ serverId: row.focus.serverId, sessionId: row.focus.id })
        : row.focus.kind === 'execution_run' && row.focus.sessionId
            ? isRecordingVisible({ serverId: row.focus.serverId, sessionId: row.focus.sessionId }) : true);
    const ordered = visibleRows.map(item => ({ item, rank: item.view === 'needs_you' ? inboxNeedsYouRank(item) : null }));
    ordered.sort((left, right) => left.rank && right.rank
        ? compareInboxNeedsYouRanks(left.rank, right.rank, input.order)
        : left.rank ? -1 : right.rank ? 1 : right.item.createdAt - left.item.createdAt);
    const old = new Map(previous.map(row => [row.key, row]));
    const reconciled = ordered.map(({ item: row }) => {
        const before = old.get(row.key);
        return before && sameItem(before, row) ? before : row;
    });
    return previous.length === reconciled.length && reconciled.every((row, index) => row === previous[index]) ? previous : reconciled;
}

function sameOptionalJsonField(left: unknown, right: unknown): boolean {
    if (left === right) return true;
    if (left == null || right == null) return false;
    return sameStrictJsonValue(left, right, { omitUndefinedObjectMembers: true });
}

function sameOptionalArrayOfJson(left: readonly unknown[] | undefined, right: readonly unknown[] | undefined): boolean {
    if (left === right) return true;
    if (!left || !right || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
        if (!sameOptionalJsonField(left[i], right[i])) return false;
    }
    return true;
}

function sameDiscussionMessageRef(
    left: NonNullable<InboxItem['discussion']>['messageRef'],
    right: NonNullable<InboxItem['discussion']>['messageRef'],
): boolean {
    if (left === right) return true;
    return shallow(left, right);
}

function sameDiscussion(left: InboxItem['discussion'], right: InboxItem['discussion']): boolean {
    if (left === right) return true;
    if (left == null || right == null) return false;
    return left.accountId === right.accountId
        && left.seq === right.seq && left.newMessageCount === right.newMessageCount
        && sameDiscussionMessageRef(left.messageRef, right.messageRef)
        && left.askedRequest === right.askedRequest
        && sameOptionalJsonField(left.anchor, right.anchor)
        && sameOptionalJsonField(left.replyTarget, right.replyTarget)
        && sameOptionalJsonField(left.proposalDisposition, right.proposalDisposition);
}

function sameQuestionHandler(
    left: NonNullable<InboxItem['question']>['currentHandler'],
    right: NonNullable<InboxItem['question']>['currentHandler'],
): boolean {
    if (left === right) return true;
    if (left.kind !== right.kind) return false;
    if (left.kind === 'person') return true;
    const other = right as Extract<NonNullable<InboxItem['question']>['currentHandler'], { kind: 'session' }>;
    return left.address.serverId === other.address.serverId
        && left.address.sessionId === other.address.sessionId;
}

function sameQuestion(left: InboxItem['question'], right: InboxItem['question']): boolean {
    if (left === right) return true;
    if (left == null || right == null) return false;
    if (left.requestId !== right.requestId
        || left.type !== right.type
        || !sameQuestionHandler(left.currentHandler, right.currentHandler)) return false;
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    for (const key of leftKeys) {
        if (key === 'currentHandler') continue;
        if (!sameOptionalJsonField(
            (left as Readonly<Record<string, unknown>>)[key],
            (right as Readonly<Record<string, unknown>>)[key],
        )) return false;
    }
    return true;
}

function sameAuthor(left: InboxItem['author'], right: InboxItem['author']): boolean {
    if (left === right) return true;
    if (left == null || right == null) return false;
    return left.name === right.name && left.isSelf === right.isSelf && shallow(left.avatar, right.avatar);
}

function sameItem(left: InboxItem, right: InboxItem): boolean {
    return left.producer === right.producer && left.type === right.type && left.view === right.view && left.title === right.title
        && areSessionAppearanceColorsEqual(left.appearanceColor, right.appearanceColor)
        && left.context === right.context && left.createdAt === right.createdAt && left.read === right.read
        && shallow(left.pending, right.pending) && left.remindAt === right.remindAt
        && left.expectedDuring?.kind === right.expectedDuring?.kind
        && shallow(left.expectedDuring?.operation, right.expectedDuring?.operation)
        && left.pageRoute === right.pageRoute && shallow(left.focus, right.focus)
        && left.source.kind === right.source.kind && left.source.id === right.source.id && left.source.serverId === right.source.serverId
        && left.source.displayName === right.source.displayName && left.sourceLabel === right.sourceLabel && left.excerpt === right.excerpt
        && left.reportsTo?.address.serverId === right.reportsTo?.address.serverId
        && left.reportsTo?.address.sessionId === right.reportsTo?.address.sessionId
        && left.reportsTo?.title === right.reportsTo?.title && left.workerUpdateHeadline === right.workerUpdateHeadline
        && left.phase === right.phase && shallow(left.workStatus, right.workStatus)
        && sameOptionalJsonField(left.source.onceDelivery, right.source.onceDelivery)
        && sameOptionalArrayOfJson(left.source.onceDeliveries, right.source.onceDeliveries)
        && sameOptionalArrayOfJson(left.taskReturnTargets, right.taskReturnTargets)
        && shallow(left.source.workflowFailureSeen, right.source.workflowFailureSeen)
        && sameAuthor(left.author, right.author) && shallow(left.producerSession, right.producerSession)
        && shallow(left.addressedInput, right.addressedInput)
        && sameQuestion(left.question, right.question)
        && sameDiscussion(left.discussion, right.discussion)
        && left.machineSignIn === right.machineSignIn && left.failedReceipt === right.failedReceipt
        && (left.pluginSessionRows?.length ?? 0) === (right.pluginSessionRows?.length ?? 0)
        && (left.pluginSessionRows ?? []).every((row, index) => row === right.pluginSessionRows?.[index]);
}
