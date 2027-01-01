import type { UiSessionManagedWakeFacts } from '../attention/runtimePresentation';
import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';
import { readSessionAuthoredDisplayV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import { projectSessionAwarenessForPresentationV1, projectSessionAwarenessV1 } from '@happier-dev/protocol/sessions/awareness/projectV1';
import { isSessionAwarenessContentReadableV1 } from '@happier-dev/protocol/sessions/awareness/availability';
import { readSessionRuntimeWorkStatusV1 } from '@happier-dev/protocol/sessions/awareness/projectionV1';
import { readSessionTerminalControlServiceabilityStateV1 } from '@happier-dev/protocol/sessions/metadata/terminalMetadata';
import { readSessionWorkStateV1FromMetadata } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { readSessionProviderBindingMetadataV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { resolveAwarenessCurrentnessV1 } from '@happier-dev/protocol/sessions/awareness/runtime';
import { SessionWorkflowActivityHeadlineV1Schema } from '@happier-dev/protocol/sessions/work/workflow/sessionWorkflowActivityHeadlineV1';
import type { ProjectSessionAwarenessV1Input, SessionContentAvailabilityInputV1 } from '@happier-dev/protocol/sessions/awareness/inputV1';
import type { SessionAwarenessProjectionV1 } from '@happier-dev/protocol/sessions/awareness/projectionV1';
import type { Session } from '@/sync/domains/state/storageTypes';
import { resolveAgentCatalogProjection } from '@/agents/backendCatalog/agentCatalogProjection';
import { presentProviderConnectionSnapshotSourceLabel } from '@/providers/connection/presentation';
import { readSessionDisplayTitleField } from '@/sync/state/selectors';
import { readSessionListRenderableSourceMetadata, type SessionListRenderableSession } from '../listing/sessionListRenderable';
import { derivePendingRequestFlagsFromSession } from '../pending/listPendingSessionRequests';
import { readSessionOwnerMetadataView } from '../readSessionOwnerMetadataView';
import { readSessionRowPresentationAgentId } from '../presentation/readSessionPresentationAgentId';
import { isOnlyOthersMessageWaiting } from '../readState/sessionViewerAttention';
import { toAwarenessRuntimeInput } from '../attention/runtimePresentation';
import { readSessionContentAvailability, type SessionContentAvailability, type SessionContentAvailabilitySubject } from '../encryptedContentAvailability';
import { createSessionListPresentationSource, readSessionListPresentationRuntime, readSessionListPresentationOwnerMetadata, readSessionListPresentationOwnerMetadataField, readSessionListPresentationDisplay, readSessionListPresentationPendingFlags, readSessionListRenderableOwnerMetadataView,
    type SessionListPresentationSource } from '../listing/sessionListRenderableSessionProjection';

export type UiSessionAwarenessOptions = UiSessionManagedWakeFacts & Readonly<{
    presentationSource?: SessionListPresentationSource;
    /** Status/count consumers need the same classification without constructing the display title. */
    includeTitle?: boolean;
    /** Summary consumers do not display or reuse the private folder. */
    includeWorkspace?: boolean;
    /** Chrome that only shows running work does not read the task list. */
    includeWork?: boolean;
    hasPendingUserMessages?: boolean;
    optimisticPendingUserMessageAt?: number | null;
    hasPendingPermissionRequests?: boolean;
    hasPendingUserActionRequests?: boolean;
}>;

/** UI recovery guidance for a blocked owner payload. Protocol still owns content readability. */
export type UiSessionAwarenessContentFacts = Readonly<{
    contentReadFailure?: Extract<SessionContentAvailability, 'update_required'>;
}>;

function toAwarenessContentAvailability(
    availability: SessionContentAvailability | null,
    encryptionMode: SessionContentAvailabilitySubject['encryptionMode'],
): SessionContentAvailabilityInputV1 {
    if (encryptionMode === 'plain' && availability === 'ready') return { mode: 'plain' };
    switch (availability) {
        case 'ready':
            return { mode: 'e2ee', keyState: 'opened' };
        case 'encrypted_access_pending':
            return { mode: 'e2ee', keyState: 'access_pending' };
        case 'encrypted_access_needs_repair':
            return { mode: 'e2ee', keyState: 'inconsistent' };
        case 'encrypted_content_unavailable':
        case 'update_required':
            return { mode: 'e2ee', keyState: 'content_unavailable' };
        case 'recipient_encryption_setup_required':
            return { mode: 'e2ee', keyState: 'setup_required' };
        case null:
            // Unsettled: no decryption owner has decided yet, so nothing content-derived shows.
            return { mode: 'e2ee', keyState: 'unknown' };
    }
}

/** Adapt already opened UI facts; Protocol owns every operational decision. */
export function createUiSessionAwarenessInput(
    session: Session | SessionListRenderableSession,
    nowMs: number,
    options: UiSessionAwarenessOptions = {},
): ProjectSessionAwarenessV1Input & UiSessionAwarenessContentFacts {
    const source = options.presentationSource;
    const contentSubject = source ? readSessionListPresentationDisplay(source) : session;
    const contentAvailability = readSessionContentAvailability(contentSubject);
    const hydrated = 'agentState' in session;
    const ownerMetadata = source ? readSessionListPresentationOwnerMetadata(source) : hydrated ? readSessionOwnerMetadataView(session) : null;
    const ownerWork = options.includeWork === false ? null : source && !source.metadataFromRow ? readSessionListPresentationOwnerMetadataField(source, 'work')
        : source ? readSessionListRenderableOwnerMetadataView(source.row)?.work
            : hydrated ? ownerMetadata?.work : readSessionListRenderableOwnerMetadataView(session)?.work;
    const presentationMetadata = hydrated ? readSessionListRenderableSourceMetadata(session) : null;
    const hasReadableMetadata = !('metadataUnavailable' in session && session.metadataUnavailable === true);
    const metadata = hasReadableMetadata
        ? source ? source.metadata : hydrated ? presentationMetadata : session.metadata
        : null;
    const pendingSource = source ?? (!('agentState' in session) ? createSessionListPresentationSource(session) : undefined);
    const hasPendingOptionsEvidence = options.hasPendingPermissionRequests !== undefined
        && options.hasPendingUserActionRequests !== undefined;
    const pending = hasPendingOptionsEvidence ? null
        : pendingSource ? readSessionListPresentationPendingFlags(pendingSource) : derivePendingRequestFlagsFromSession(session as Session, []);
    const hasPendingPermissionRequests = options.hasPendingPermissionRequests ?? pending?.hasPendingPermissionRequests ?? false;
    const hasPendingUserActionRequests = options.hasPendingUserActionRequests ?? pending?.hasPendingUserActionRequests ?? false;
    const hasPendingProjectionEvidence = source ? source.pendingObserved : hydrated
        ? (
            typeof session.pendingPermissionRequestCount === 'number'
            && typeof session.pendingUserActionRequestCount === 'number'
        ) || session.agentState !== null
        : typeof session.hasPendingPermissionRequests === 'boolean'
            && typeof session.hasPendingUserActionRequests === 'boolean';
    const controlState = readSessionTerminalControlServiceabilityStateV1(
        source ? source.metadataFromRow ? source.row.metadata?.terminalControlServiceabilityV1 ?? ownerMetadata?.terminal?.controlServiceabilityV1
            : ownerMetadata?.terminal?.controlServiceabilityV1
            : hydrated ? ownerMetadata?.terminal?.controlServiceabilityV1 : metadata?.terminalControlServiceabilityV1,
    );
    const workflowHeadline = options.includeWork === false ? null : source && !source.metadataFromRow ? ownerMetadata?.sessionWorkflowActivityHeadlineV1
        : hydrated ? ownerMetadata?.sessionWorkflowActivityHeadlineV1 : null;
    const workflow = workflowHeadline == null ? null : SessionWorkflowActivityHeadlineV1Schema.safeParse(workflowHeadline);
    const fork = hasReadableMetadata
        ? source ? source.metadataFromRow ? source.row.forkV1 : readSessionListPresentationOwnerMetadataField(source, 'forkV1')
            : hydrated ? presentationMetadata?.forkV1 : session.forkV1
        : undefined;
    const activation = source ? source.lifecycle.pendingActivationAuthorization : session.pendingActivationAuthorization;
    const components = toAwarenessRuntimeInput({
        ...(source ? readSessionListPresentationRuntime(source) : session),
        pendingInputWakeRequestedAt: activation?.status === 'waiting' ? activation.requestedAt : null,
        hasPendingPermissionRequests,
        hasPendingUserActionRequests,
        hasPendingUserMessages: options.hasPendingUserMessages ?? (source?.lifecycle.pendingCount ?? session.pendingCount ?? 0) > 0,
        optimisticThinkingAt: session.optimisticThinkingAt ?? options.optimisticPendingUserMessageAt,
        controlServiceability: controlState === 'unknown' ? null : controlState,
    });
    const agentState = source ? source.pending.agentState : hydrated ? session.agentState : null;
    const lifecycle = { ...components.lifecycle,
        latestReadyEventAtMs: source?.lifecycle.latestReadyEventAt ?? session.latestReadyEventAt,
        lifecycleStateReason: source ? source.lifecycle.lifecycleStateReason : session.lifecycleStateReason,
        metadataLifecycleState: typeof metadata?.lifecycleState === 'string' ? metadata.lifecycleState : undefined };
    return {
        sessionId: session.id,
        origin: session.origin,
        manager: source?.relations.manager ?? session.manager,
        managedSessions: source?.relations.managedSessions ?? session.managedSessions,
        nowMs,
        title: options.includeTitle === false ? undefined : readSessionDisplayTitleField({ metadata }).value ?? metadata?.name,
        ...components,
        runtime: { ...components.runtime, workStatus: readSessionRuntimeWorkStatusV1(agentState),
            hostStartedAtMs: ownerMetadata?.lifecycleState === 'running' && typeof ownerMetadata.lifecycleStateSince === 'number'
                ? ownerMetadata.lifecycleStateSince : null },
        lifecycle,
        runtimeIssue: session.lastRuntimeIssue,
        content: toAwarenessContentAvailability(contentAvailability, contentSubject.encryptionMode),
        ...(contentAvailability === 'update_required' ? { contentReadFailure: contentAvailability } : {}),
        ...readSessionAuthoredDisplayV1(ownerWork, options.includeWork === false ? null : agentState),
        turnRetry: (source ?? session).metadata?.sessionTurnProgressV1,
        work: options.includeWork === false ? null : source ? metadata ? source.metadataFromRow ? source.row.workDisplay
            : readSessionWorkStateV1FromMetadata(metadata) : null
            : hydrated ? metadata ? session.workDisplay !== undefined ? session.workDisplay : readSessionWorkStateV1FromMetadata(metadata) : null : session.workDisplay,
        workflowHeadline: options.includeWork === false ? null : source ? metadata ? source.metadataFromRow ? source.row.workflowHeadline : workflow?.success ? workflow.data : null : null
            : hydrated ? workflow?.success ? workflow.data : null : session.workflowHeadline,
        // A no-folder session's private folder is not a workspace to show or reuse.
        workspace: options.includeWorkspace !== false && metadata && readSessionDirectoryKind(metadata) !== 'managed'
            ? { path: metadata.path, machineId: metadata.machineId ?? undefined }
            : null,
        lineage: fork ? { relation: 'fork', sourceSessionId: fork.parentSessionId } : null,
        currentness: resolveAwarenessCurrentnessV1({
            lifecycle,
            runtime: components.runtime,
            pending: hasPendingOptionsEvidence || hasPendingProjectionEvidence ? 'observed' : 'unavailable',
            work: metadata ? 'observed' : 'unavailable',
        }),
    };
}

export type UiSessionAwarenessProjection = SessionAwarenessProjectionV1 & UiSessionManagedWakeFacts
    & UiSessionAwarenessContentFacts & Readonly<{ asksTopic?: string;
        /** Only somebody else's message is held, for the owner's Resume: its words, not a failure's. */
        othersMessageWaiting?: true;
        /** A request waits that only the Session's owner (or an approver) may answer, not this person. */
        waitsForOwner?: true;
        /** Display identity of the service involved in the turn retry. */
        turnRetryServiceLabel?: string;
        startingInput?: true;
        toolServersStarting?: readonly string[] }>;

/**
 * The awareness an Action result publishes: the Protocol projection with every UI-only key excluded,
 * so assigning a `UiSessionAwarenessProjection` to it fails to compile.
 */
export type ProtocolSessionAwarenessResult = SessionAwarenessProjectionV1
    & Readonly<{ [K in Exclude<keyof UiSessionAwarenessProjection, keyof SessionAwarenessProjectionV1>]?: never }>;

/**
 * The exact Protocol projection, for Action results that publish `SessionAwarenessProjectionV1`.
 * UI-only facts (`contentReadFailure`, `asksTopic`, managed wake) stay out: the Protocol schema is strict.
 */
export function projectProtocolSessionAwareness(
    session: Session | SessionListRenderableSession,
    nowMs: number,
    options?: UiSessionAwarenessOptions,
): ProtocolSessionAwarenessResult {
    return projectSessionAwarenessV1(createUiSessionAwarenessInput(session, nowMs, options));
}

export function projectUiSessionAwareness(
    session: (Session & Pick<SessionListRenderableSession, 'openApprovalObservedAt'>) | SessionListRenderableSession,
    nowMs: number,
    options?: UiSessionAwarenessOptions,
): UiSessionAwarenessProjection {
    const input = createUiSessionAwarenessInput(session, nowMs, options);
    const { awareness, toolServersStarting, startingInput } = projectSessionAwarenessForPresentationV1(input);
    if (awareness.progress?.complete && !session.viewer?.attention.reasons.includes('unread')) {
        delete awareness.progress;
    }
    const row = options?.presentationSource?.row ?? (!('agentState' in session) ? session : undefined);
    const asksTopic = isSessionAwarenessContentReadableV1(awareness.encryption) && awareness.operational.reasons.includes('action_required')
        ? row?.asksTopic : undefined;
    const othersMessageWaiting = isOnlyOthersMessageWaiting(options?.presentationSource?.lifecycle ?? session, session.archivedAt);
    const waitsForOwner = (row ?? session).access?.capabilities.approveRuntimePermissions === false
        && (row ?? session).openApprovalObservedAt == null
        && awareness.operational.reasons.some(reason => reason === 'permission_required' || reason === 'action_required');
    const retryReason = awareness.turnRetry?.reason;
    let turnRetryServiceLabel: string | undefined;
    if (retryReason === 'connection_failed' || retryReason === 'server_error' || retryReason === 'authentication_required') {
        const source = options?.presentationSource;
        const ownerMetadata = source ? readSessionListPresentationOwnerMetadata(source)
            : row ? readSessionListRenderableOwnerMetadataView(row) : readSessionOwnerMetadataView(session);
        const binding = retryReason === 'authentication_required' ? null : readSessionProviderBindingMetadataV1(ownerMetadata);
        if (binding) {
            turnRetryServiceLabel = presentProviderConnectionSnapshotSourceLabel(binding.displaySnapshot);
        } else {
            const agentId = readSessionRowPresentationAgentId(row ?? session);
            if (agentId) turnRetryServiceLabel = resolveAgentCatalogProjection(agentId, { enabledAgentIds: [] }).title;
        }
    }
    if (!input.contentReadFailure && !asksTopic && !othersMessageWaiting && !waitsForOwner && !turnRetryServiceLabel && !toolServersStarting && !startingInput && !options?.managedWakeProjection && !options?.managedWakeMachine) return awareness;
    return { ...awareness,
        ...(input.contentReadFailure ? { contentReadFailure: input.contentReadFailure } : {}),
        ...(asksTopic ? { asksTopic } : {}),
        ...(othersMessageWaiting ? { othersMessageWaiting } : {}),
        ...(waitsForOwner ? { waitsForOwner } : {}),
        ...(turnRetryServiceLabel ? { turnRetryServiceLabel } : {}),
        ...(toolServersStarting ? { toolServersStarting } : {}),
        ...(startingInput ? { startingInput: true } : {}),
        ...(options?.managedWakeProjection || options?.managedWakeMachine ? {
            managedWakeProjection: options.managedWakeProjection, managedWakeMachine: options.managedWakeMachine,
        } : {}),
    };
}
