import { describe, expect, it } from 'vitest';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { t } from '@/text';

import {
    formatWorkspaceSyncRelationshipTitle,
    presentWorkspaceSyncFailure,
    readWorkspaceSyncErrorCode,
    resolveWorkspaceSyncErrorTranslationKey,
    resolveWorkspaceSyncModeTranslationKey,
    resolveWorkspaceSyncRelationshipStateLabel,
    resolveWorkspaceSyncStateTranslationKey,
} from './workspaceSyncPresentation';

/** The house rule: the sentence ends at its full stop; the typed code sits under Technical details. */
function failure(message: string, code: string) {
    return { message, code, technicalDetails: [{ key: 'code', label: t('workflows.run.technical.failureCode'), value: code }] };
}

describe('workspaceSyncPresentation', () => {
    it.each([
        ['workspace_sync_topology_invalid', 'workspaceSync.error.topologyInvalid'],
        ['endpoint_unavailable', 'workspaceSync.error.machineCarrierUnavailable'],
        ['grant_endpoint_mismatch', 'workspaceSync.error.machineCarrierUnavailable'],
        ['grant_unknown_key', 'workspaceSync.error.machineCarrierUnavailable'],
        ['home_binding_missing', 'workspaceSync.error.machineCarrierUnavailable'],
        ['machines_unreachable_no_relay', 'workspaceSync.error.machinesUnreachableNoRelay'],
    ] as const)('shows existing handoff copy for %s and puts its code in Details', (code, key) => {
        expect(presentWorkspaceSyncFailure({ ok: false, errorCode: code })).toMatchObject(failure(t(key), code));
    });

    it('keeps the redacted originating create message under Technical details', () => {
        const error = { code: 'workspace_sync_unavailable', error: 'Native create failed: no space left on device; token=fixture-sync-secret',
            requestId: 'private-request-reference', failureCause: { phase: 'dispatch', errorClass: 'Error',
                errorCode: 'workspace_sync_unavailable', httpStatus: null } };
        const presented = presentWorkspaceSyncFailure(error, 'source_relationship');
        expect(presented?.technicalDetails).toContainEqual(expect.objectContaining({ key: 'reason',
            value: expect.stringContaining('no space left on device') }));
        expect(JSON.stringify(presented)).not.toContain('fixture-sync-secret');
        expect(presented?.message).not.toContain('private-request-reference');
        expect(presented?.technicalDetails).toContainEqual(expect.objectContaining({ key: 'requestId', value: 'private-request-reference' }));
    });

    it('shows how to repair a computer whose endpoint proof could not be verified', () => {
        const code = 'machine_endpoint_proof_required';
        expect(presentWorkspaceSyncFailure({ ok: false, errorCode: code })).toMatchObject(failure(
            expect.stringMatching(/update Happier.*add.*again/iu), code,
        ));
    });

    it('names the refused nested repository in the copy failure', () => {
        const code = 'workspace_file_unsupported';
        const message = 'packages/inner is a separate Git repository inside this folder. Copy it separately.';
        for (const error of [new RpcError(message, code), { ok: false, errorCode: code, error: message }]) {
            expect(presentWorkspaceSyncFailure(error)).toMatchObject(failure(message, code));
        }
    });

    it('says that earlier files wait beside the folder and names it under Technical details', () => {
        const sentence = 'The folders are linked. Some files that were in /target before could not be put back. Nothing was deleted: they are in /.before.1.';
        const code = 'workspace_previous_files_set_aside';
        for (const error of [new RpcError(sentence, code), { ok: false, errorCode: code, error: sentence }]) {
            const presented = presentWorkspaceSyncFailure(error, 'source_relationship');
            expect(presented).toMatchObject({ message: t('workspaceSync.error.previousFilesSetAside'), code });
            // Only the computer knows the folder's name, and it says it in its own language.
            expect(presented?.technicalDetails).toContainEqual(expect.objectContaining({ key: 'reason', value: sentence }));
        }
    });

    it('explains unavailable requester access while preserving the original relationship refusal', () => {
        const code = 'relationship_not_owned';
        expect(resolveWorkspaceSyncErrorTranslationKey(code)).toBe('workspaceSync.error.requesterAccessUnavailable');
        expect(presentWorkspaceSyncFailure(new RpcError('Private requester diagnostic', code))).toEqual(failure(
            t('workspaceSync.error.requesterAccessUnavailable'), code,
        ));
    });

    it('shows the original RPC failure code even when it has no translated explanation', () => {
        const error = new RpcError('Untranslated diagnostic', 'project_requester_authority_unavailable');
        expect(readWorkspaceSyncErrorCode(error)).toBe('project_requester_authority_unavailable');
        expect(presentWorkspaceSyncFailure(error)?.code).toBe('project_requester_authority_unavailable');
        expect(presentWorkspaceSyncFailure(error)?.message).not.toContain('project_requester_authority_unavailable');
        expect(presentWorkspaceSyncFailure({ code: 'relationship_not_ready' })?.technicalDetails)
            .toEqual(failure('', 'relationship_not_ready').technicalDetails);
    });
    // R126S3: a Manage owner got Can use guidance plus raw "false · dispatch · Error" diagnostics.
    const nativeRefusal = { code: 'workspace_private_checkout_review_required', effectAttempted: false, requestId: 'request-r126s3',
        failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: 'workspace_private_checkout_review_required', httpStatus: null } };
    it('never gives a Manage placement the Can use own-folder guidance', () => {
        expect(presentWorkspaceSyncFailure(nativeRefusal, 'source_relationship'))
            .toMatchObject({ message: t('workspaceSync.error.needsAttention'), code: 'workspace_private_checkout_review_required' });
        expect(presentWorkspaceSyncFailure(nativeRefusal, 'destination_open'))
            .toMatchObject({ message: t('workspaceSync.error.ownFolderOnly'), code: 'workspace_private_checkout_review_required' });
    });

    it('shows the human message for the typed cause and keeps diagnostics and the request id off the screen', () => {
        const homeRefusal = { code: 'credential_scope_denied', requestId: 'request-home', details: { reason: 'target_not_authorized' },
            failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: 'machine_manage_required', httpStatus: null } };
        expect(presentWorkspaceSyncFailure(homeRefusal, 'destination_open'))
            .toMatchObject({ message: t('workspaceSync.error.manageRequired'), code: 'machine_manage_required', technicalDetails: expect.arrayContaining([expect.objectContaining({ key: 'requestId', value: 'request-home' }), expect.objectContaining({ key: 'causePhase', value: 'execution_authorization' })]) });
        expect(presentWorkspaceSyncFailure(nativeRefusal, 'destination_open')?.technicalDetails).toContainEqual(expect.objectContaining({ key: 'effectAttempted', value: 'false' }));
        const message = presentWorkspaceSyncFailure(nativeRefusal, 'destination_open')?.message ?? '';
        for (const diagnostic of ['dispatch', ' · ', 'Error', 'request-r126s3', 'false']) expect(message).not.toContain(diagnostic);
    });

    it('uses directional relationship titles for immutable one-way and two-way modes', () => {
        expect(formatWorkspaceSyncRelationshipTitle({
            alphaLabel: 'Source',
            betaLabel: 'Destination',
            mode: 'keep_synced',
        })).toBe('Source → Destination');
        expect(formatWorkspaceSyncRelationshipTitle({
            alphaLabel: 'Alpha',
            betaLabel: 'Beta',
            mode: 'keep_both_in_sync',
        })).toBe('Alpha ↔ Beta');
    });

    it('keeps every released mode distinct and fails closed for unknown modes', () => {
        expect([
            'copy_once',
            'keep_synced',
            'mirror_exactly',
            'keep_both_in_sync',
        ].map(resolveWorkspaceSyncModeTranslationKey)).toEqual([
            'workspaceSync.mode.copyOnce',
            'workspaceSync.mode.keepSynced',
            'workspaceSync.mode.mirrorExactly',
            'workspaceSync.mode.keepBothInSync',
        ]);
        expect(resolveWorkspaceSyncModeTranslationKey('future-mode')).toBeNull();
    });

    it('does not reinterpret unavailable or unknown daemon state as healthy', () => {
        expect(resolveWorkspaceSyncStateTranslationKey('controller_unavailable')).toBe('workspaceSync.state.controllerUnavailable');
        expect(resolveWorkspaceSyncStateTranslationKey('disconnected')).toBe('workspaceSync.state.peerOffline');
        expect(resolveWorkspaceSyncStateTranslationKey('future-state')).toBeNull();
    });

    it('maps actionable daemon failures without exposing implementation vocabulary', () => {
        expect(resolveWorkspaceSyncErrorTranslationKey('engine_unavailable')).toBe('workspaceSync.error.componentUnavailable');
        expect(resolveWorkspaceSyncErrorTranslationKey('machine_carrier_unavailable')).toBe('workspaceSync.error.machineCarrierUnavailable');
        expect(resolveWorkspaceSyncErrorTranslationKey('machines_unreachable')).toBe('workspaceSync.error.machinesUnreachable');
        expect(resolveWorkspaceSyncErrorTranslationKey('machines_unreachable_no_relay')).toBe('workspaceSync.error.machinesUnreachableNoRelay');
        expect(resolveWorkspaceSyncErrorTranslationKey('target_bootstrap_required')).toBe('workspaceSync.error.destinationNeedsPreparation');
        expect(resolveWorkspaceSyncErrorTranslationKey('git_selection_unavailable')).toBe('workspaceSync.error.gitPreparationFailed');
        expect(resolveWorkspaceSyncErrorTranslationKey('root_changed')).toBe('workspaceSync.error.rootNoLongerAuthorized');
        expect(resolveWorkspaceSyncErrorTranslationKey('workspace_root_unsafe')).toBe('workspaceSync.error.rootNoLongerAuthorized');
        expect(resolveWorkspaceSyncErrorTranslationKey('workspace_sync_update_required')).toBe('workspaceSync.error.updateRequired');
        expect(resolveWorkspaceSyncErrorTranslationKey('workspace_sync_partial_route_blocked')).toBe('sessionHandoff.failure.partialLinked');
        expect(resolveWorkspaceSyncErrorTranslationKey('engine_problems')).toBe('workspaceSync.error.needsAttention');
        // A pause or resume refused while the controller is still settling the link (observed live on nl3).
        expect(resolveWorkspaceSyncErrorTranslationKey('relationship_not_ready')).toBe('workspaceSync.error.needsAttention');
        expect(resolveWorkspaceSyncErrorTranslationKey('workspace_root_in_use')).toBe('workspaceSync.error.rootInUse');
        expect(resolveWorkspaceSyncErrorTranslationKey('peer_unavailable')).toBe('workspaceSync.error.machineOffline');
        expect(resolveWorkspaceSyncErrorTranslationKey('future-error')).toBeNull();
        expect(resolveWorkspaceSyncErrorTranslationKey(null)).toBeNull();
    });

    it('reads a retained disabled relationship as Paused — resumable — never as the terminal Stopped', () => {
        // A retained disabled relationship without live daemon status is pause
        // intent, so it stays resumable; the terminal Stopped label is reserved
        // for a daemon-projected `stopped` state.
        expect(resolveWorkspaceSyncRelationshipStateLabel({
            enabled: false,
            statusState: undefined,
            errorCode: undefined,
            statusPhase: 'idle',
        })).toBe('workspaceSync.state.paused');
        expect(resolveWorkspaceSyncRelationshipStateLabel({
            enabled: false,
            statusState: null,
            errorCode: null,
            statusPhase: 'idle',
        })).toBe('workspaceSync.state.paused');
        // Live daemon projection owns the row state whenever it carries one.
        expect(resolveWorkspaceSyncRelationshipStateLabel({
            enabled: false,
            statusState: 'watching',
            errorCode: undefined,
            statusPhase: 'idle',
        })).toBe('workspaceSync.state.watching');
        expect(resolveWorkspaceSyncRelationshipStateLabel({
            enabled: false,
            statusState: 'stopped',
            errorCode: undefined,
            statusPhase: 'idle',
        })).toBe('workspaceSync.state.stopped');
        expect(resolveWorkspaceSyncRelationshipStateLabel({
            enabled: false,
            statusState: 'paused',
            errorCode: undefined,
            statusPhase: 'idle',
        })).toBe('workspaceSync.state.paused');
        // An enabled relationship with no readable state is still loading, not paused.
        expect(resolveWorkspaceSyncRelationshipStateLabel({
            enabled: true,
            statusState: undefined,
            errorCode: undefined,
            statusPhase: 'idle',
        })).toBe('workspaceSync.state.loading');
    });

    // The relationship owner's carried refusals (51a0fa64abf) each say what happened and the one thing to do.
    it.each([
        ['project_workspace_changed', 'workspaceSync.error.projectWorkspaceChanged'],
        ['relationship_provenance_conflict', 'workspaceSync.error.provenanceConflict'],
        ['workspace_copy_not_worker', 'workspaceSync.error.notWorkerCopy'],
        ['workspace_copy_not_owned', 'workspaceSync.error.copyNotOwned'],
        ['workspace_unavailable', 'workspaceSync.error.workspaceUnavailable'],
    ] as const)('explains the carried %s refusal in words', (code, key) => {
        const presented = presentWorkspaceSyncFailure(new RpcError('Private owner diagnostic', code));
        expect(presented).toEqual(failure(t(key), code));
        expect(JSON.stringify(presented)).not.toContain('Private owner diagnostic');
    });

    it('tells a person whose reviewed folder changed to review it again, keeping the reason out of the sentence', () => {
        const error = Object.assign(new RpcError('approval stale', 'approval_stale'), { failureCause: {
            phase: 'workspace_sync.target_bootstrap', errorClass: 'Error', errorCode: 'approval_stale', httpStatus: null,
            nativeErrorReason: 'root_fingerprint.absence_vs_presence',
        } });
        const presented = presentWorkspaceSyncFailure(error);
        expect(presented).toMatchObject({ message: t('workspaceSync.error.reviewedFolderChanged'), code: 'approval_stale' });
        expect(presented?.technicalDetails).toContainEqual(expect.objectContaining({ key: 'causePhase', value: 'workspace_sync.target_bootstrap' }));
        expect(presented?.message).not.toContain('root_fingerprint');
        expect(presented?.technicalDetails).toContainEqual(expect.objectContaining({ key: 'nativeErrorReason', value: 'root_fingerprint.absence_vs_presence' }));
    });

    it('names the missing Manage access, not a disconnected machine, when Home refused the destination', () => {
        const refusal = { code: 'peer_unavailable', failureCause: { phase: 'workspace_sync.target_preflight.home_admission', errorClass: 'Error',
            errorCode: 'peer_unavailable', httpStatus: 403, nativeErrorReason: 'home_admission_denied' } };
        expect(presentWorkspaceSyncFailure(refusal)).toMatchObject({ message: t('workspaceSync.error.manageRequired'), code: 'peer_unavailable' });
        // A 401 is about the computer's own sign-in, not about this person's access.
        expect(presentWorkspaceSyncFailure({ ...refusal, failureCause: { ...refusal.failureCause, httpStatus: 401 } }))
            .toMatchObject({ message: t('workspaceSync.error.machineOffline') });
    });

    // The computer answered: it has no folder for this sync. Reconnecting it would change nothing.
    it.each(['endpoint_unavailable', 'workspace_placement_mismatch'])(
        'names the folder, not a disconnected machine, when the computer refused with %s', nativeErrorReason => {
            const refusal = { code: 'peer_unavailable', failureCause: { phase: 'workspace_sync.endpoint.resolve', errorClass: 'Error',
                errorCode: 'peer_unavailable', httpStatus: null, nativeErrorReason } };
            expect(presentWorkspaceSyncFailure(refusal)).toMatchObject({ message: t('workspaceSync.error.workspaceUnavailable'), code: 'peer_unavailable' });
            expect(presentWorkspaceSyncFailure({ ...refusal, failureCause: { ...refusal.failureCause, nativeErrorReason: 'authority_closing' } }))
                .toMatchObject({ message: t('workspaceSync.error.machineOffline') });
        });

    it('says how to bring a copy when the handoff link owner refused it, from its carried cause', () => {
        const refusal = { code: 'RPC_FORBIDDEN', failureCause: { phase: 'workspace_sync.relationship_owner.select', errorClass: 'Error',
            errorCode: 'workspace_sync_requester_link_unavailable', httpStatus: null } };
        expect(presentWorkspaceSyncFailure(refusal))
            .toMatchObject({ message: t('workspaceSync.error.requesterLinkUnavailable'), code: 'workspace_sync_requester_link_unavailable' });
        expect(presentWorkspaceSyncFailure(refusal)?.technicalDetails).toContainEqual(expect.objectContaining({ key: 'code', value: 'RPC_FORBIDDEN' }));
    });

    it('says a Fresh copy was kept when its dependency check was refused, and keeps the surface fallback for unknown codes', () => {
        const refusal = { code: 'workspace_sync_dependencies_unavailable', failureCause: { phase: 'workspace_sync.retirement.dependencies',
            errorClass: 'Error', errorCode: 'workspace_sync_dependencies_unavailable', httpStatus: null, nativeErrorCode: 'RPC_FORBIDDEN' } };
        expect(presentWorkspaceSyncFailure(refusal, undefined, 'fallback')?.message).toBe(t('workspaceSync.error.dependenciesUnavailable'));
        expect(presentWorkspaceSyncFailure(refusal)?.technicalDetails).toContainEqual(expect.objectContaining({ key: 'nativeErrorCode', value: 'RPC_FORBIDDEN' }));
        expect(presentWorkspaceSyncFailure({ code: 'something_new' }, undefined, 'fallback')?.message).toBe('fallback');
    });

    it('settles a completed observation with no engine session as unavailable', () => {
        expect(resolveWorkspaceSyncRelationshipStateLabel({
            enabled: true, statusState: null, errorCode: null,
            statusPhase: 'ready',
        })).toBe('workspaceSync.state.controllerUnavailable');
    });
});
