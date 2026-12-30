import { t } from '@/text';
import { WORKSPACE_FILE_UNSUPPORTED } from '@happier-dev/protocol/workspaces/manifestSchema';
import { MACHINE_ENDPOINT_PROOF_REQUIRED, MACHINE_ENDPOINT_PROOF_REQUIRED_MESSAGE } from '@happier-dev/protocol/connectivity/iroh/endpointDescriptorV1';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { isMachineUnreachableFailureCode, presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { isInstallationKeyRefusalV1 } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import type { PluginUiActionFailurePresentationV1 } from '@happier-dev/protocol/plugins/ui/client';
import type { WorkspaceSyncSetAttention } from './workspaceSyncRelationshipModel';
import type { WorkspaceSyncStatusSnapshot } from './workspaceSyncStatusStore';
import type { WorkspaceSyncDestinationPlacement } from '@/sync/ops/workspaceSyncRelationshipCreate';

/** Keep known conflicts distinct from links whose current status needs checking. */
export function formatWorkspaceSyncSetAttention(attention: WorkspaceSyncSetAttention): string | null {
    const parts = [
        attention.conflictedLinkCount > 0
            ? t('workspaceSync.attention.conflictedLinks', { count: attention.conflictedLinkCount })
            : null,
        attention.unknownLinkCount > 0
            ? t('workspaceSync.attention.unavailableLinks', { count: attention.unknownLinkCount })
            : null,
    ].filter((part): part is string => part !== null);
    return parts.length > 0 ? parts.join(' · ') : null;
}

export type WorkspaceSyncModeTranslationKey =
    | 'workspaceSync.mode.copyOnce'
    | 'workspaceSync.mode.keepSynced'
    | 'workspaceSync.mode.mirrorExactly'
    | 'workspaceSync.mode.keepBothInSync';

export type WorkspaceSyncStateTranslationKey =
    | 'workspaceSync.state.starting'
    | 'workspaceSync.state.watching'
    | 'workspaceSync.state.flushing'
    | 'workspaceSync.state.paused'
    | 'workspaceSync.state.peerOffline'
    | 'workspaceSync.state.conflicted'
    | 'workspaceSync.state.controllerUnavailable'
    | 'workspaceSync.state.error'
    | 'workspaceSync.state.stopped';

export type WorkspaceSyncErrorTranslationKey =
    | 'deploymentRecovery.remedy.installation_key_unbound'
    | 'workspaceSync.error.componentUnavailable'
    | 'workspaceSync.error.machineOffline'
    | 'workspaceSync.error.machineCarrierUnavailable'
    | 'workspaceSync.error.machinesUnreachable'
    | 'workspaceSync.error.machinesUnreachableNoRelay'
    | 'workspaceSync.error.destinationNeedsPreparation'
    | 'workspaceSync.error.gitPreparationFailed'
    | 'workspaceSync.error.authorizationExpired'
    | 'workspaceSync.error.rootNoLongerAuthorized'
    | 'workspaceSync.error.rootUnusable'
    | 'workspaceSync.error.rootInUse'
    | 'workspaceSync.error.conflictRecoveryNeeded'
    | 'workspaceSync.error.conflictNeedsAttention'
    | 'workspaceSync.error.updateRequired'
    | 'workspaceSync.error.requesterAccessUnavailable'
    | 'workspaceSync.error.ownFolderOnly'
    | 'workspaceSync.error.manageRequired'
    | 'workspaceSync.error.projectWorkspaceChanged'
    | 'workspaceSync.error.provenanceConflict'
    | 'workspaceSync.error.copyNotOwned'
    | 'workspaceSync.error.notWorkerCopy'
    | 'workspaceSync.error.workspaceUnavailable'
    | 'workspaceSync.error.reviewedFolderChanged'
    | 'workspaceSync.error.previousFilesSetAside'
    | 'workspaceSync.error.requesterLinkUnavailable'
    | 'workspaceSync.error.seedFromSharedMachineRefused'
    | 'workspaceSync.error.topologyInvalid'
    | 'workspaceSync.error.dependenciesUnavailable'
    | 'sessionHandoff.failure.partialLinked'
    | 'files.pane.workspaceUnavailableReason'
    | 'workspaceSync.error.needsAttention';

/**
 * One reader for the daemon-supplied typed failure code. Workspace sync
 * failures arrive as thrown transport/daemon errors, and every surface must
 * read the same field rather than parsing messages.
 */
export function readWorkspaceSyncErrorCode(error: unknown): string | null {
    const failure = readActionFailureEnvelope(error);
    if (failure) return failure.errorCode;
    const rpcCode = readRpcErrorCode(error);
    if (rpcCode) return rpcCode;
    if (!error || typeof error !== 'object') return null;
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' && code.length > 0 ? code : null;
}

export type WorkspaceSyncFailurePresentation = Readonly<{
    /** One sentence for the typed cause, ending at its full stop; never a code. */
    message: string;
    /** The exact code for diagnosis, which the surface's Technical details disclosure shows. */
    code: string;
    /** The computer that was asked did not answer; a surface that knows its name says so instead of `message`. */
    machineUnreachable?: true;
    technicalDetails: PluginUiActionFailurePresentationV1['technicalDetails'];
}>;

/**
 * The refusal copy for a failed Workspace Sync Action: the human message for its typed cause, with the
 * exact code under Technical details (UI refinements ruling, Board B 2026-11-22 17:42Z). Request ids and
 * other diagnostics stay on the carried error. A dispatch failure's safe originating reason stays in that disclosure.
 * Own-folder guidance is for the Can use route only; `placement` is Add Machine's decided route.
 */
export function presentWorkspaceSyncFailure(error: unknown, placement?: WorkspaceSyncDestinationPlacement,
    /** The surface's own sentence when no owner knows the code (otherwise the generic request failure). */
    fallbackMessage?: string): WorkspaceSyncFailurePresentation | null {
    const received = readActionFailureEnvelope(error);
    const code = received?.errorCode ?? readWorkspaceSyncErrorCode(error);
    if (!code) return null;
    const record = error as Readonly<Record<string, unknown>>;
    const failure = received ?? readActionFailureEnvelope({ ...record, ok: false, errorCode: code })!;
    const failureCause = failure.failureCause;
    const presentation = presentActionExecutionFailure(failure, fallbackMessage, { closedCodesOnly: true });
    // Transport closure details belong in the disclosure. The transport refusal owns the message.
    // Home's Manage refusal arrives as credential_scope_denied with the typed machine_manage_required cause.
    const causeKey = code !== 'transport_unavailable' && failureCause?.errorCode
        ? resolveWorkspaceSyncErrorTranslationKey(failureCause.errorCode) : null;
    const shownCode = causeKey && failureCause?.errorCode ? failureCause.errorCode : code;
    let key = causeKey ?? resolveWorkspaceSyncErrorTranslationKey(code);
    if (failureCause?.phase === 'rpc.handler' && failureCause.errorCode === 'peer_unavailable'
        && !('kind' in failureCause) && failureCause.nativeErrorReason === 'route_unavailable') {
        key = 'workspaceSync.error.seedFromSharedMachineRefused';
    }
    // These computers answered: they hold no such folder for this sync, so reconnecting them would change nothing.
    if (code === 'peer_unavailable' && failureCause && !('kind' in failureCause)
        && (failureCause.nativeErrorReason === 'endpoint_unavailable' || failureCause.nativeErrorReason === 'workspace_placement_mismatch')) {
        key = 'workspaceSync.error.workspaceUnavailable';
    }
    // Home refused this person on the destination, which needs Manage; the computer itself may well be connected.
    if (code === 'peer_unavailable' && failureCause && !('kind' in failureCause)
        && failureCause.nativeErrorReason === 'home_admission_denied' && failureCause.httpStatus === 403) {
        key = 'workspaceSync.error.manageRequired';
    }
    // A reviewed target that no longer matches what the person reviewed names why in its native reason; the
    // reason stays on the carried error, and reviewing again is what fixes it.
    if (!key && code === 'approval_stale' && failureCause && !('kind' in failureCause) && failureCause.nativeErrorReason) {
        key = 'workspaceSync.error.reviewedFolderChanged';
    }
    if (key === 'workspaceSync.error.ownFolderOnly' && placement !== 'destination_open') key = 'workspaceSync.error.needsAttention';
    const folderRefusal = code === WORKSPACE_FILE_UNSUPPORTED
        ? received?.error ?? (error instanceof Error ? error.message : failure.error)
        : undefined;
    const message = folderRefusal && folderRefusal !== code
        ? redactBugReportSensitiveText(folderRefusal)
        : shownCode === MACHINE_ENDPOINT_PROOF_REQUIRED ? MACHINE_ENDPOINT_PROOF_REQUIRED_MESSAGE
            : key ? t(key) : presentation.reason;
    // Only the computer's own sentence names the folder where earlier files wait.
    const ownSentence = code === 'workspace_previous_files_set_aside'
        ? received?.error ?? (error instanceof Error ? error.message : failure.error)
        : failureCause?.phase === 'dispatch' || failureCause?.phase === 'session_handoff.source_export' ? record.error : undefined;
    const reason = typeof ownSentence === 'string' ? redactBugReportSensitiveText(ownSentence).trim() : '';
    // Home refuses an offline computer as target_unavailable; the machine fact is in the carried cause.
    const machineUnreachable = isMachineUnreachableFailureCode(code) || isMachineUnreachableFailureCode(failureCause?.errorCode);
    return { message, code: shownCode, ...(machineUnreachable ? { machineUnreachable } : {}),
        technicalDetails: [...presentation.technicalDetails,
            ...(reason && reason !== shownCode ? [{ key: 'reason', label: t('approvals.failureTechnicalLabels.reason'), value: reason }] : [])] };
}

export function resolveWorkspaceSyncModeTranslationKey(value: unknown): WorkspaceSyncModeTranslationKey | null {
    switch (value) {
        case 'copy_once': return 'workspaceSync.mode.copyOnce';
        case 'keep_synced': return 'workspaceSync.mode.keepSynced';
        case 'mirror_exactly': return 'workspaceSync.mode.mirrorExactly';
        case 'keep_both_in_sync': return 'workspaceSync.mode.keepBothInSync';
        default: return null;
    }
}

export function formatWorkspaceSyncRelationshipTitle(input: Readonly<{
    alphaLabel: string;
    betaLabel: string;
    mode: unknown;
}>): string {
    const separator = input.mode === 'keep_both_in_sync' ? ' ↔ ' : ' → ';
    return `${input.alphaLabel}${separator}${input.betaLabel}`;
}

export function resolveWorkspaceSyncStateTranslationKey(value: unknown): WorkspaceSyncStateTranslationKey | null {
    switch (value) {
        case 'starting': return 'workspaceSync.state.starting';
        case 'watching': return 'workspaceSync.state.watching';
        case 'flushing': return 'workspaceSync.state.flushing';
        case 'paused': return 'workspaceSync.state.paused';
        case 'disconnected': return 'workspaceSync.state.peerOffline';
        case 'conflicted': return 'workspaceSync.state.conflicted';
        case 'controller_unavailable': return 'workspaceSync.state.controllerUnavailable';
        case 'error': return 'workspaceSync.state.error';
        case 'stopped': return 'workspaceSync.state.stopped';
        default: return null;
    }
}

/** Keep daemon diagnostics behind the UI boundary and present the next useful action. */
export function resolveWorkspaceSyncErrorTranslationKey(value: unknown): WorkspaceSyncErrorTranslationKey | null {
    if (typeof value !== 'string' || value.length === 0) return null;
    if (isInstallationKeyRefusalV1(value)) return 'deploymentRecovery.remedy.installation_key_unbound';
    switch (value) {
        case 'engine_unavailable':
        case 'mutagen_fork_release_commit_required':
            return 'workspaceSync.error.componentUnavailable';
        case 'endpoint_unavailable':
        case 'grant_endpoint_mismatch':
        case 'grant_unknown_key':
        case 'home_binding_missing':
        case 'machine_carrier_unavailable':
        case 'transport_identity_mismatch':
            return 'workspaceSync.error.machineCarrierUnavailable';
        case 'controller_unavailable':
        case 'peer_unavailable':
            return 'workspaceSync.error.machineOffline';
        case 'workspace_target_unavailable': return 'files.pane.workspaceUnavailableReason';
        case 'workspace_previous_files_set_aside': return 'workspaceSync.error.previousFilesSetAside';
        case 'machines_unreachable': return 'workspaceSync.error.machinesUnreachable';
        case 'machines_unreachable_no_relay': return 'workspaceSync.error.machinesUnreachableNoRelay';
        case 'target_bootstrap_required':
        case 'target_not_empty':
            return 'workspaceSync.error.destinationNeedsPreparation';
        case 'git_selection_unavailable':
            return 'workspaceSync.error.gitPreparationFailed';
        case 'authorization_expired':
        case 'grant_expired':
            return 'workspaceSync.error.authorizationExpired';
        case 'root_changed':
        case 'root_not_authorized':
        case 'workspace_root_ownership_lost':
            return 'workspaceSync.error.rootNoLongerAuthorized';
        case 'workspace_root_unsafe':
            return 'workspaceSync.error.rootUnusable';
        case 'workspace_root_in_use':
            return 'workspaceSync.error.rootInUse';
        case 'workspace_sync_topology_invalid': return 'workspaceSync.error.topologyInvalid';
        case 'workspace_sync_recovery_needed': return 'workspaceSync.error.conflictRecoveryNeeded';
        case 'conflict_changed':
            return 'workspaceSync.error.conflictNeedsAttention';
        case 'workspace_sync_update_required':
            return 'workspaceSync.error.updateRequired';
        case 'workspace_sync_partial_route_blocked':
            return 'sessionHandoff.failure.partialLinked';
        case 'relationship_not_owned':
            return 'workspaceSync.error.requesterAccessUnavailable';
        // A Can use destination opens only into the person's own member folder.
        case 'workspace_private_checkout_review_required':
            return 'workspaceSync.error.ownFolderOnly';
        case 'machine_manage_required':
            return 'workspaceSync.error.manageRequired';
        // The relationship owner's refusals, carried by the RPC mapping since 51a0fa64abf.
        case 'project_workspace_changed':
            return 'workspaceSync.error.projectWorkspaceChanged';
        case 'relationship_provenance_conflict':
            return 'workspaceSync.error.provenanceConflict';
        // The copy's computer no longer admits this person, or the link's record is gone.
        case 'workspace_copy_not_owned':
            return 'workspaceSync.error.copyNotOwned';
        case 'workspace_copy_not_worker':
            return 'workspaceSync.error.notWorkerCopy';
        case 'workspace_unavailable':
            return 'workspaceSync.error.workspaceUnavailable';
        // Until a person's own link owner exists for a handoff, a copy cannot come from another person's SOURCE
        // (phase workspace_sync.relationship_owner.select; Sync owner's ruling 2026-11-24 23:16Z).
        case 'workspace_sync_requester_link_unavailable':
            return 'workspaceSync.error.requesterLinkUnavailable';
        // A Fresh copy's removal could not ask the other Machine about work that depends on it (b23dbc684a9).
        case 'workspace_sync_dependencies_unavailable':
            return 'workspaceSync.error.dependenciesUnavailable';
        case 'engine_problems':
        case 'relationship_not_ready':
            return 'workspaceSync.error.needsAttention';
        default:
            return null;
    }
}

export type WorkspaceSyncRelationshipStateLabelKey =
    | WorkspaceSyncStateTranslationKey
    | 'workspaceSync.state.engineUnavailable'
    | 'workspaceSync.state.loading';

/**
 * One presentation for the relationship human state. Daemon status is the
 * live execution owner and wins whenever it carries a readable state; the
 * durable `enabled` bit is only the pause intent, so a retained disabled
 * relationship without live status reads as Paused — resumable — never as
 * the terminal Stopped.
 */
export function resolveWorkspaceSyncRelationshipStateLabel(input: Readonly<{
    enabled: boolean;
    statusState: unknown;
    errorCode: unknown;
    statusPhase: WorkspaceSyncStatusSnapshot['phase'];
}>): WorkspaceSyncRelationshipStateLabelKey {
    if (input.errorCode === 'engine_unavailable') return 'workspaceSync.state.engineUnavailable';
    if (input.statusPhase === 'error' || (input.enabled && input.statusPhase === 'ready' && !input.statusState)) {
        return 'workspaceSync.state.controllerUnavailable';
    }
    const statusStateKey = resolveWorkspaceSyncStateTranslationKey(input.statusState);
    if (statusStateKey) return statusStateKey;
    if (!input.enabled) return 'workspaceSync.state.paused';
    return 'workspaceSync.state.loading';
}
