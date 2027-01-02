import { isDeepStrictEqual } from 'node:util';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { usesCapturedPromotionImages } from '../../storedPromotionCandidate';
import type { OpenedDeploymentEnvironmentDetailV1 } from '../../readEnvironmentForHost';
import { resolveOwnServerDeploymentIdentityForHost } from './paths';
import { createOwnServerExpectedDownPublisher } from './expectedDown';
import { projectDeploymentFailure, projectDeploymentReceiptFailure } from '../../deploymentFailure';
import { DeploymentExecutionFailureDetailsV1Schema, DeploymentReceiptFailureV1Schema, type DeploymentExecutionFailureDetailsV1, type DeploymentReceiptFailureV1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { projectDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { hasNativeDeploymentCommitStartedV1, isDeploymentSettledV1, type DeploymentMachineResultV1, type DeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import { projectDeploymentReviewRevisionV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import type { OwnServerDeploymentRequest, OwnServerDeploymentResult, OwnServerDeploymentTargetHostInput, OwnServerDeploymentReceipt } from './ownServerDeploymentTarget';
import { isOwnServerBuildReceiptComplete, requiresOwnServerBuildReceipt } from './buildReceipt';
import { normalizeNativeComposePlatform } from '@/daemon/local/services/launch/nativeComposeImageIdentity';
import { MIGRATION_STEP } from './migration';
import { settleRunningDeploymentSteps } from '@/daemon/local/services/launch/nativeComposeProgress';
import { createActionExecuteFailureError, ActionExecuteFailureSchema, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readRpcErrorCode, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { readDeploymentUniformTargetLinkRevisionV1 } from '../../deploymentUniformProof';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ROLLBACK_ACTION_ID_V1, DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { findOwnServerRetainedFolderSource } from './ownServerTargetAdmission';
import { settleDeploymentCleanup } from '@/deployments/settleDeploymentCleanup';

export const OWN_SERVER_CANDIDATE_CLEANUP_STEP_ID = 'own-server-candidate-cleanup';
export function recordOwnServerCandidateCleanup(row: DeploymentMachineResultV1, state: 'succeeded' | 'failed' | 'outcome_unknown'): DeploymentMachineResultV1 {
    return { ...row, steps: [...row.steps.filter(step => step.id !== OWN_SERVER_CANDIDATE_CLEANUP_STEP_ID),
        { id: OWN_SERVER_CANDIDATE_CLEANUP_STEP_ID, label: 'Remove first-deploy candidate', state }] };
}
export function projectOwnServerCandidateCleanupFailure(result: ActionExecuteFailure,
    log?: (message: string) => void): ActionExecuteFailure {
    const message = result.errorCode === 'deployment_generation_required'
        ? 'Candidate cleanup failed (deployment_generation_required).'
        : result.errorCode === 'native_service_control_unconfirmed'
            ? 'Candidate cleanup failed (native_service_control_unconfirmed).' : undefined;
    if (!message) return result;
    log?.(message);
    return { ...result, error: message };
}

function normalizeChildOutcome(outcome: OwnServerDeploymentResult): OwnServerDeploymentResult {
    return !outcome.ok && outcome.errorCode === RPC_ERROR_CODES.OUTCOME_UNKNOWN
        ? { ...outcome, errorCode: 'outcome_unknown' } : outcome;
}

export type OwnServerRolloutResult = OwnServerDeploymentResult & Readonly<{
    cleanupFailure?: NonNullable<DeploymentExecutionFailureDetailsV1['cleanupFailure']>;
    rollbackFailureCode?: DeploymentExecutionFailureDetailsV1['rollbackFailureCode'];
}>;

export function readOwnServerRolloutMembers(link: DeploymentTargetLinkHeaderV1, servingReceipt: OwnServerDeploymentReceipt | null) {
    const joining = servingReceipt ? link.members.filter(member => member.state === 'joining') : [];
    const servingMembers = link.members.filter(member => member.state !== 'joining');
    return { joining, servingMembers, enrollAfterActivate: joining.length > 0 && servingMembers.length === 0 };
}

/** Ordered reference dispatch only. Each receiving daemon owns its native
 * settlement and signed row; this owner alone settles the Environment receipt. */
export async function executeOwnServerRollout(host: OwnServerDeploymentTargetHostInput, request: OwnServerDeploymentRequest,
    initial: Readonly<{ environment: OpenedDeploymentEnvironmentDetailV1; link: DeploymentTargetLinkHeaderV1;
        receipt: OwnServerDeploymentReceipt; servingReceipt: OwnServerDeploymentReceipt | null;
        retainedSourceIntent: OwnServerDeploymentReceipt['content']['sourceIntent'] | null; signal: AbortSignal }>): Promise<OwnServerRolloutResult> {
    let receipt = initial.receipt;
    const backupRecovery = request.actionId === 'deployments.rollback' && 'restoreBackupId' in request.input
        && request.input.restoreBackupId !== undefined;
    const context = request.context;
    let executing = false;
    const load = async () => receipt = await host.readReceipt({ environmentId: receipt.deployment.environmentId,
        deploymentId: receipt.deployment.id, context });
    const read = async () => {
        await load();
        // Home stops waiting while this computer is out of reach. This run is still
        // going, so it takes the receipt up again; Home refuses once a newer one exists.
        if (executing && receipt.deployment.state === 'outcome_unknown' && receipt.deployment.cancelRequestedAtMs === undefined) {
            await write('running');
            await load();
        }
        return receipt;
    };
    const result = (): OwnServerDeploymentResult => ({ ok: true, environmentId: receipt.deployment.environmentId,
        revision: initial.environment.environment.revision, deploymentId: receipt.deployment.id,
        deploymentRevision: receipt.deployment.revision, state: receipt.deployment.state });
    const stopRequested = () => receipt.deployment.state === 'outcome_unknown'
        && receipt.deployment.cancelRequestedAtMs !== undefined;
    const finishCancelled = (phase: DeploymentReceiptFailureV1['phase']) =>
        write('cancelled', { ...receipt.content, failure: { code: 'cancelled', phase } });
    const finishChild = async (outcome: OwnServerDeploymentResult,
        phase: DeploymentReceiptFailureV1['phase'] = 'activate'): Promise<OwnServerDeploymentResult> => {
        // The cancel route cannot observe a running child. Once that finite
        // child returns, this controller can confirm no later stage will start.
        // A lost child outcome still cannot establish that boundary.
        if (!stopRequested()) return result();
        if (hasNativeDeploymentCommitStartedV1(receipt.content)) {
            // A late Stop does not erase the real result. The ordinary uniform
            // proof and Home's exact Link CAS still own any serving publication.
            const uniform = readDeploymentUniformTargetLinkRevisionV1({ deploymentId: receipt.deployment.id,
                actionOperationId: receipt.deployment.actionOperationId, targetLink: admitted.link, content: receipt.content });
            if (uniform && !enrollAfterActivate) return settle();
            if (!outcome.ok && outcome.errorCode !== 'outcome_unknown' && outcome.errorCode !== 'cancelled') {
                return write('failed', { ...receipt.content, failure: projectFailure(phase, outcome.errorCode, outcome) });
            }
            return result();
        }
        if (outcome.ok ? outcome.state !== 'outcome_unknown' : outcome.errorCode !== 'outcome_unknown') return finishCancelled(phase);
        return result();
    };
    const current = () => receipt.deployment.state === 'running';
    const write = (state: 'running' | 'succeeded' | 'running_unverified' | 'failed' | 'cancelled' | 'outcome_unknown',
        content = receipt.content, telemetry?: Pick<DeploymentMachineResultV1, 'telemetryMachineId' | 'telemetryTokenHash'>) => host.writeTransition({ environmentId: receipt.deployment.environmentId,
        deploymentId: receipt.deployment.id, receiptHeader: receipt.deployment, expectedRevision: receipt.deployment.revision, state,
        content: state === 'cancelled' ? { ...content, steps: settleRunningDeploymentSteps(content.steps, state) } : content, context, ...telemetry });
    let unresolvedTransitionWrite: ActionExecuteFailure | undefined;
    const applyRunningWrite = async (written: OwnServerDeploymentResult, content: OwnServerDeploymentReceipt['content']): Promise<OwnServerDeploymentResult> => {
        if (written.ok) {
            if (written.state === 'running') {
                receipt = { ...receipt, content, deployment: { ...receipt.deployment,
                    state: written.state, revision: written.deploymentRevision } };
                return written;
            }
            await read();
            return result();
        }
        if (written.errorCode !== 'outcome_unknown') return written;
        const beforeRevision = receipt.deployment.revision;
        try {
            await read();
        } catch {
            unresolvedTransitionWrite = written;
            return written;
        }
        if (receipt.deployment.revision > beforeRevision) return result();
        unresolvedTransitionWrite = written;
        return written;
    };
    const member = (machineId: string) => receipt.content.machineResults.find(row => row.machineId === machineId);
    const projectFailure = (phase: DeploymentReceiptFailureV1['phase'], code: string, error?: unknown): DeploymentReceiptFailureV1 => {
        const projected = error === undefined ? undefined : projectDeploymentReceiptFailure(projectDeploymentFailure(code, error), phase);
        const previous = receipt.content.failure;
        const authored = previous && (previous.code !== code || previous.phase !== phase) ? previous
            : { ...projected, ...previous, code, phase };
        return DeploymentReceiptFailureV1Schema.parse(projectDeploymentFailureRecoveryV1(authored));
    };
    const interruptedPreparation = (outcome: OwnServerDeploymentResult, machineId: string | undefined): DeploymentReceiptFailureV1 | undefined => {
        if (outcome.ok || outcome.errorCode !== RPC_ERROR_CODES.OUTCOME_UNKNOWN || initial.signal.aborted
            || backupRecovery || joining.length > 0 || reconcileTunnelConnectorsOnly
            || hasNativeDeploymentCommitStartedV1(receipt.content)) return;
        const building = receipt.content.ownServer?.stageLogs?.some(log => log.machineId === machineId
            && log.steps?.some(step => step.ref === 'build' && step.range.end === null));
        return { code: 'machine_unavailable', phase: building ? 'build' : 'source', effectAttempted: false,
            failureCause: outcome.failureCause ?? {
                phase: 'deployment.child', errorClass: 'RpcError', errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN, httpStatus: null,
            } };
    };
    const finishInterruptedPreparation = (failure: DeploymentReceiptFailureV1) =>
        // The child's signed activation marker uses this same receipt revision.
        // If it won the write, this transition cannot claim the incumbent was untouched.
        write('failed', { ...receipt.content, steps: settleRunningDeploymentSteps(receipt.content.steps, 'failed'), failure });
    const preserveFailure = async (machineId: string, installationId: string, phase: 'activate' | 'restore' | 'cleanup', dispatched: ActionExecuteFailure) => {
        const code = dispatched.errorCode;
        const previous = member(machineId);
        const unknown = code === 'outcome_unknown';
        let row: DeploymentMachineResultV1 = { ...previous, machineId, installationId, steps: previous?.steps ?? [],
            actionOperationId: receipt.deployment.actionOperationId,
            activation: phase !== 'activate' ? previous?.activation ?? 'pending' : unknown ? 'outcome_unknown' : code === 'cancelled' ? 'cancelled' : 'failed',
            health: previous?.health ?? 'unknown',
            ...(phase === 'restore' ? { restoration: unknown ? 'outcome_unknown' : code === 'machine_unavailable'
                || code === 'home_unreachable' ? 'unreachable' : 'failed' } : {}) };
        if (phase === 'cleanup') row = recordOwnServerCandidateCleanup(row, unknown ? 'outcome_unknown' : 'failed');
        const failure = projectFailure(phase, code, dispatched);
        if (isDeepStrictEqual(previous, row) && isDeepStrictEqual(receipt.content.failure, failure)) return result();
        const machineResults = previous ? receipt.content.machineResults.map(value => value.machineId === machineId ? row : value)
            : [...receipt.content.machineResults, row];
        const nextContent = { ...receipt.content, machineResults,
            // Preserve the originating failure across compensation's later refusals.
            failure };
        const written = await write('running', nextContent);
        return await applyRunningWrite(written, nextContent);
    };
    const localAdmitted = (target: DeploymentTargetLinkHeaderV1['members'][number]) => target.machineId === host.machineId
        ? { admitted: { environment: initial.environment, receipt,
            ...(admitted.selected !== undefined ? { servingReceipt: admitted.selected } : {}) } } : {};
    const dispatchObserveBatch = async (targets: readonly DeploymentTargetLinkHeaderV1['members'][number][], selectedDeploymentId: string) => {
        initial.signal.throwIfAborted();
        if (!targets.length) return [];
        const results = await Promise.all(targets.map(target => host.dispatchMember!({
            request, machineId: target.machineId, installationId: target.installationId, phase: 'observe', selectedDeploymentId,
            ...localAdmitted(target),
        })));
        await read();
        return results.map(normalizeChildOutcome);
    };
    const dispatch = async (target: DeploymentTargetLinkHeaderV1['members'][number], phase: 'activate' | 'restore' | 'observe' | 'cleanup', selectedDeploymentId: string) => {
        initial.signal.throwIfAborted();
        const before = member(target.machineId);
        const beforeRevision = receipt.deployment.revision;
        // Children retain their native job, not this controller's local operation
        // publisher. The admitted serial phase owns its interruption projection.
        const selected = selectedDeploymentId === receipt.deployment.id ? receipt : admitted.selected;
        const approval = selected?.content.ownServer?.approvedInputBasis;
        const identity = context.operationOwnerUpdate && (phase === 'activate' || phase === 'restore')
            && approval && approval.ownServer?.rollout !== 'startFirst'
            ? await resolveOwnServerDeploymentIdentityForHost({ happierHomeDir: configuration.happyHomeDir,
                serverId: host.serverId, environmentId: receipt.deployment.environmentId }).catch(() => undefined) : undefined;
        const expectation = identity ? createOwnServerExpectedDownPublisher({ serverId: host.serverId,
            environmentId: receipt.deployment.environmentId, targetLinkId: receipt.deployment.targetLinkId,
            deploymentId: receipt.deployment.id, machineId: target.machineId, installationId: target.installationId,
            environmentInstanceId: identity.environmentInstanceId, operation: 'deploy', context,
            readDomains: affectedServices => host.readExpectedDownDomains?.({ environmentId: receipt.deployment.environmentId,
                targetLinkId: receipt.deployment.targetLinkId, affectedServices, context, environmentOwner: admitted.environment.environment.owner }) ?? Promise.resolve(null) }) : undefined;
        if (expectation && approval) await expectation(approval.runtimeProjections?.find(projection =>
            projection.machineId === target.machineId && projection.installationId === target.installationId)?.services ?? approval.services);
        const childOutcome = await host.dispatchMember!({ request, machineId: target.machineId,
            installationId: target.installationId, phase, selectedDeploymentId, ...localAdmitted(target) });
        const dispatched = normalizeChildOutcome(childOutcome);
        await expectation?.([]);
        await read();
        if (!current()) return dispatched;
        const observed = member(target.machineId);
        const cleanup = observed?.steps.find(step => step.id === OWN_SERVER_CANDIDATE_CLEANUP_STEP_ID);
        const authored = observed !== undefined && observed.installationId === target.installationId
            && observed.actionOperationId === receipt.deployment.actionOperationId
            && receipt.deployment.revision > beforeRevision && !isDeepStrictEqual(before, observed);
        const settled = phase === 'activate' ? observed?.activation !== 'pending' && observed?.activation !== 'outcome_unknown'
            : phase === 'restore' ? observed?.restoration !== undefined && observed.restoration !== 'outcome_unknown'
                : phase === 'cleanup' ? cleanup !== undefined && cleanup.state !== 'pending' && cleanup.state !== 'outcome_unknown' : false;
        // A lost transport ACK cannot withdraw a newly signed native result.
        // Initial/preserved candidate rows alone are not new execution proof.
        // A known pre-effect refusal is not accepted dispatch, even when its
        // failed member row was persisted. Preserve the incumbent operation link.
        if (!backupRecovery && !dispatched.ok && authored && settled && dispatched.errorCode !== 'plan_changed'
            && dispatched.errorCode !== 'effect_in_progress' && (phase !== 'cleanup' || cleanup?.state === 'succeeded')) {
            // A matching authored failure may predate the child's diagnostic.
            // Enrich only that failure; a native success still wins over a lost ACK.
            if (receipt.content.failure) {
                const failure = projectFailure(phase, dispatched.errorCode, dispatched);
                if (!isDeepStrictEqual(receipt.content.failure, failure)) {
                    const nextContent = { ...receipt.content, failure };
                    const written = await applyRunningWrite(await write('running', nextContent), nextContent);
                    if (!written.ok) return written;
                }
            }
            // This failed activation authored its cleanup step, and the
            // child response carries the separate cleanup diagnostic.
            return phase === 'activate' && cleanup?.state === 'failed' ? dispatched : result();
        }
        if (phase === 'activate' && request.actionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1 && !dispatched.ok) {
            const interruption = interruptedPreparation(childOutcome, target.machineId);
            if (interruption) return { ...dispatched, interruption };
        }
        if (!dispatched.ok && phase !== 'observe') {
            const preserved = await preserveFailure(target.machineId, target.installationId, phase, dispatched);
            if (!preserved.ok && preserved.errorCode === 'outcome_unknown') return preserved;
        }
        return !dispatched.ok && phase === 'cleanup' ? projectOwnServerCandidateCleanupFailure(dispatched) : dispatched;
    };
    // Older Home versions wrote the same stop marker for queued and running
    // receipts. Home stamps startedAt on the transition that permits child dispatch.
    if (stopRequested() && receipt.deployment.startedAtMs === undefined) return finishCancelled('admission');
    if (isDeploymentSettledV1(receipt.deployment.state) || receipt.deployment.state === 'outcome_unknown') return result();
    if (!host.dispatchMember) return { ok: false, errorCode: 'deployment_executor_unavailable', error: 'deployment_executor_unavailable' };
    if (receipt.deployment.state !== 'queued') return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
    if (!receipt.content.ownServer?.approvedInputBasis) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
    const rejectBeforeEffects = async (errorCode: string, phase: DeploymentReceiptFailureV1['phase'] = 'admission'): Promise<OwnServerDeploymentResult> => {
        const beforeRevision = receipt.deployment.revision;
        const settled = await write('failed', { ...receipt.content, failure: { code: errorCode, phase } });
        if (settled.ok) return settled.state === 'failed' ? { ok: false, errorCode, error: errorCode } : settled;
        if (settled.errorCode !== 'outcome_unknown') return settled;
        try {
            await read();
        } catch {
            return settled;
        }
        if (receipt.deployment.revision <= beforeRevision && receipt.deployment.state === 'queued') return settled;
        return receipt.deployment.state === 'failed' ? { ok: false, errorCode, error: errorCode } : result();
    };
    const readRecovery = async () => {
        const environment = await host.readEnvironment({ environmentId: receipt.deployment.environmentId, context });
        const link = environment.targetLinks.find(value => value.targetLink.id === receipt.deployment.targetLinkId)?.targetLink;
        if (!link) {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' });
        }
        const selected = link.activeDeploymentId ? await host.readReceipt({ environmentId: receipt.deployment.environmentId,
            deploymentId: link.activeDeploymentId, context }) : null;
        assertRollbackAvailable(selected);
        return { link: { ...link, machines: initial.link.machines, members: initial.link.members }, selected };
    };
    const assertRollbackAvailable = (selected: OwnServerDeploymentReceipt | null) => {
        if (selected && (!selected.content.images.length || selected.deployment.environmentId !== receipt.deployment.environmentId
            || !['succeeded', 'running_unverified'].includes(selected.deployment.state))) {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'rollback_image_unavailable', error: 'rollback_image_unavailable' });
        }
        if (selected) {
            const baseline = selected.content.ownServer?.approvedInputBasis;
            const projections = receipt.content.ownServer?.approvedInputBasis.runtimeProjections;
            if (!baseline || projections?.some(projection => {
                const selectedProjection = baseline.runtimeProjections?.find(value => value.machineId === projection.machineId
                    && value.installationId === projection.installationId);
                // A newer member's U platform is established by its native U
                // render below, never by the first member's effective vector.
                if (!selectedProjection) return false;
                return selectedProjection.services.some(service => !selected.content.images.some(image => image.service === service
                    && normalizeNativeComposePlatform(image.platform) === normalizeNativeComposePlatform(
                        selectedProjection.servicePlatforms?.find(value => value.service === service)?.platform ?? projection.platform)));
            })) throw createActionExecuteFailureError({ ok: false, errorCode: 'rollback_image_unavailable', error: 'rollback_image_unavailable' });
        }
    };
    const admitted = { environment: initial.environment, link: initial.link,
        selected: initial.servingReceipt, retainedSourceIntent: initial.retainedSourceIntent };
    try { assertRollbackAvailable(admitted.selected); }
    catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'rollback_image_unavailable') {
            return rejectBeforeEffects('rollback_image_unavailable');
        }
        throw error;
    }
    const { joining, servingMembers, enrollAfterActivate: replacesAllMembers } = readOwnServerRolloutMembers(admitted.link, admitted.selected);
    const joinOnly = admitted.retainedSourceIntent !== null && servingMembers.length > 0;
    if (joinOnly) {
        const requested = receipt.content.ownServer!.approvedInputBasis;
        const serving = admitted.selected!.content.ownServer!.approvedInputBasis;
        // Membership, ingress, operational bindings and Environment revisions can change during Add;
        // the captured workload inputs must still describe serving U exactly.
        const workloadBindings = (basis: typeof requested) => basis.bindings.filter(binding => binding.purpose === 'variable');
        if (!isDeepStrictEqual(workloadBindings(requested), workloadBindings(serving))
            || !isDeepStrictEqual(requested.ownServer, serving.ownServer)
            || !isDeepStrictEqual(requested.services, serving.services)
            || !isDeepStrictEqual(requested.profiles, serving.profiles)
            || !isDeepStrictEqual(requested.health, serving.health)
            || !isDeepStrictEqual(requested.configInputDigests, serving.configInputDigests)
            || requested.manifestFingerprint !== serving.manifestFingerprint
            || !isDeepStrictEqual(receipt.content.services, admitted.selected!.content.services)) {
            return rejectBeforeEffects('deployment_conflict');
        }
    }
    // Keep the refusal until the deployed-current-image producer and ingress
    // owner are both mounted. Native success alone never commits membership.
    const desiredIngress = receipt.content.ingress;
    const servingIngress = admitted.selected?.content.ingress;
    const reconcileTunnelConnectorsOnly = joining.length === 0 && admitted.selected !== null
        && request.actionId !== 'deployments.rollback' && desiredIngress?.kind === 'cloudflareTunnel'
        && (desiredIngress.connectorsPerMachine !== undefined
            || servingIngress?.kind === 'cloudflareTunnel' && servingIngress.connectorsPerMachine !== undefined);
    if ((joining.length || reconcileTunnelConnectorsOnly) && !host.enrollMemberRoutes) {
        return rejectBeforeEffects('unsupported_action');
    }
    const versions = await host.readMemberVersions?.({ environmentId: receipt.deployment.environmentId,
        targetLinkId: initial.link.id, context }, admitted.environment);
    if (receipt.content.onFailure === 'rollbackAll' && !admitted.selected
        && (versions ?? receipt.content.machineResults).some(row => row.currentDeploymentId !== undefined)) {
        return rejectBeforeEffects('rollback_image_unavailable');
    }
    // A code rollback can start the selected folder release on a pending member
    // that has no incumbent. The serving release only needs recovery on its own members.
    const rollbackJoinsOnSelectedRelease = request.actionId === DEPLOYMENT_ROLLBACK_ACTION_ID_V1
        && !backupRecovery && receipt.content.sourceIntent.kind === 'folder' && joining.length > 0
        && joining.every(target => !(versions ?? receipt.content.machineResults).some(row =>
            row.machineId === target.machineId && row.installationId === target.installationId && row.currentDeploymentId));
    const enrollAfterActivate = replacesAllMembers || rollbackJoinsOnSelectedRelease;
    const recoveryMembers = rollbackJoinsOnSelectedRelease ? servingMembers : admitted.link.members;
    const accepted = receipt.deployment.acceptedExecution;
    const builder = accepted?.builder;
    const servingRelease = admitted.selected;
    let servingFolderSnapshot: OwnServerDeploymentReceipt['content']['servingFolderSnapshot'];
    if ((request.actionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1 || request.actionId === DEPLOYMENT_ROLLBACK_ACTION_ID_V1)
        && servingRelease?.content.sourceIntent.kind === 'folder'
        && recoveryMembers.some(member => !findOwnServerRetainedFolderSource(servingRelease.content, member))) {
        try {
            if (isDeepStrictEqual(receipt.content.sourceIntent, servingRelease.content.sourceIntent)) {
                servingFolderSnapshot = receipt.content.folderSnapshot;
            }
            if (!servingFolderSnapshot && builder?.machineId === host.machineId && builder.machineId === accepted?.controller.machineId
                && builder.installationId === accepted.controller.installationId
                && findOwnServerRetainedFolderSource(servingRelease.content, builder)) {
                servingFolderSnapshot = await host.runtime.publishRetainedFolderSnapshot?.({
                    retained: servingRelease, builder, contentArtifactId: receipt.deployment.contentArtifactId, context,
                });
            }
        } catch (error) {
            if (initial.signal.aborted) return finishCancelled('restore');
            const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'deployment_failed';
            // Only a joining server starts the serving release from this copy. Otherwise an app that rewrote
            // a shipped file would block every later rollout; a restore that needs it still fails visibly.
            if (joining.length && !enrollAfterActivate) return rejectBeforeEffects(code, 'restore');
            logger.warn('[deployments] Serving folder copy unavailable; continuing without it', { code });
        }
    }
    const runningContent: OwnServerDeploymentReceipt['content'] = { ...receipt.content,
        ...(servingFolderSnapshot ? { servingFolderSnapshot } : {}), ...(versions ? { machineResults: [...versions] } : {}),
        ownServer: { ...receipt.content.ownServer!, rollbackTarget: admitted.selected
            ? { deploymentId: admitted.selected.deployment.id, revision: projectDeploymentReviewRevisionV1(
                admitted.selected.content.sourceIntent, admitted.selected.content.commitSubject) } : null } };
    const started = await write('running', runningContent);
    if (!started.ok) {
        if (started.errorCode !== 'deployment_conflict') return started;
        const latest = await read();
        if (latest.deployment.state === 'cancelled') return result();
        if (stopRequested() && latest.deployment.startedAtMs === undefined) return finishCancelled('admission');
        return started;
    }
    receipt = { ...receipt, content: runningContent, deployment: { ...receipt.deployment,
        state: started.state, revision: started.deploymentRevision } };
    executing = true;
    const settle = async (content = receipt.content) => {
        const delivered = content.machineResults.find(row => row.activation === 'succeeded'
            && row.currentDeploymentId === receipt.deployment.id && row.telemetryMachineId && row.telemetryTokenHash);
        const settled = await write(content.machineResults.every(row => row.health === 'healthy') ? 'succeeded' : 'running_unverified', content,
            delivered ? { telemetryMachineId: delivered.telemetryMachineId, telemetryTokenHash: delivered.telemetryTokenHash } : undefined);
        if (settled.ok || settled.errorCode === 'outcome_unknown') return settled;
        throw Object.assign(createActionExecuteFailureError({ ok: false, errorCode: settled.errorCode, error: settled.errorCode }), { cause: settled });
    };
    const shouldRollbackActivation = () => !backupRecovery && receipt.content.onFailure === 'rollbackAll'
        && !receipt.content.steps.some(step => step.id === MIGRATION_STEP && step.state !== 'skipped');
    const failActivation = async (executed: OwnServerDeploymentResult, attempted: readonly DeploymentTargetLinkHeaderV1['members'][number][],
        failedTarget?: DeploymentTargetLinkHeaderV1['members'][number], failure?: DeploymentReceiptFailureV1): Promise<OwnServerRolloutResult> => {
        if (failure) {
            const nextContent = { ...receipt.content, failure };
            const recorded = await applyRunningWrite(await write('running', nextContent), nextContent);
            if (!recorded.ok) return recorded;
            if (!current()) return finishChild(recorded);
        }
        const details = !executed.ok ? executed.details : undefined;
        const nativeCleanup = details && typeof details === 'object' && 'cleanupFailure' in details
            ? DeploymentExecutionFailureDetailsV1Schema.shape.cleanupFailure.safeParse(details.cleanupFailure).data
            : undefined;
        let cleanupFailure: ActionExecuteFailure | undefined = nativeCleanup ? {
            ok: false, errorCode: nativeCleanup.code, error: nativeCleanup.code,
            ...(nativeCleanup.failureCause ? { failureCause: nativeCleanup.failureCause } : {}),
        } : undefined;
        // The migration runs before the serving version is touched: when it failed, there is no code to put back.
        const migrated = receipt.content.steps.some(step => step.id === MIGRATION_STEP && step.state === 'succeeded');
        const migrationSettled = migrated || receipt.content.steps.some(step => step.id === MIGRATION_STEP && step.state === 'failed');
        const migrationPolicy = receipt.content.ownServer?.approvedInputBasis.ownServer?.migrationFailurePolicy;
        const restoreBackupId = migrationPolicy === 'restoreBackupAndRollbackCode'
            ? receipt.content.ownServer?.preMigrationBackup?.source.snapshot.snapshotId : undefined;
        if (request.actionId !== DEPLOYMENT_ROLLBACK_ACTION_ID_V1
            && (migrated && migrationPolicy === 'rollbackCodeOnly' || migrationSettled && restoreBackupId)) {
            const recovery = await readRecovery();
            const settled = await write('failed');
            if (!settled.ok || settled.state !== 'failed' || !recovery.selected) return settled;
            const rolledBack = context.hostReviewedChild
                ? await context.hostReviewedChild.invoke({
                    action: DEPLOYMENT_ROLLBACK_ACTION_ID_V1, role: DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1,
                    input: { serverId: request.input.serverId, environmentId: receipt.deployment.environmentId,
                        deploymentId: recovery.selected.deployment.id, ...(restoreBackupId ? { restoreBackupId } : {}),
                        requestKey: `${DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1}:${receipt.deployment.id}` },
                })
                : { ok: false as const, errorCode: 'credential_scope_denied' };
            return { ...settled, ...(nativeCleanup ? { cleanupFailure: nativeCleanup } : {}),
                ...(rolledBack.ok ? {} : { rollbackFailureCode: rolledBack.errorCode }) };
        }
        if (shouldRollbackActivation()) {
            const recovery = await readRecovery();
            if (recovery.selected) {
                // A single-runtime no-migration rollout honors its reviewed
                // manual-recovery choice. Fleet rollbackAll restores the recovery members.
                if (recovery.link.members.length > 1
                    || initial.environment.content.ownServer?.autoRestorePreviousRelease !== false) {
                    for (const currentMember of recoveryMembers) {
                        const retained = member(currentMember.machineId);
                        // The native receiver has already settled this member on the recovery version.
                        if (retained?.restoration === 'succeeded' && retained.incumbentStopped === false
                            && retained.currentDeploymentId === recovery.selected.deployment.id
                            && retained.installationId === currentMember.installationId
                            && retained.actionOperationId === receipt.deployment.actionOperationId) continue;
                        const restored = await dispatch(currentMember, 'restore', recovery.selected.deployment.id);
                        if (unresolvedTransitionWrite) return unresolvedTransitionWrite;
                        if (!current()) return finishChild(restored);
                    }
                }
            }
            else for (const currentMember of attempted) {
                // A failed first activation has already tried removal
                // while it held the native generation witness.
                if (nativeCleanup && currentMember.machineId === failedTarget?.machineId) continue;
                const cleaned = await dispatch(currentMember, 'cleanup', receipt.deployment.id);
                if (unresolvedTransitionWrite) return unresolvedTransitionWrite;
                if (!cleaned.ok) cleanupFailure ??= cleaned;
                if (!current()) return finishChild(cleaned);
            }
        }
        const settled = await write('failed');
        let reportedCleanupFailure: NonNullable<DeploymentExecutionFailureDetailsV1['cleanupFailure']> | undefined;
        if (settled.ok && cleanupFailure) {
            reportedCleanupFailure = {
                code: cleanupFailure.errorCode, phase: 'cleanup',
                ...(cleanupFailure.failureCause ? { failureCause: cleanupFailure.failureCause } : {}),
            };
            await settleDeploymentCleanup('rollout_candidate_cleanup', () => {
                throw createActionExecuteFailureError(cleanupFailure);
            }, 'deployment.rollout.cleanup');
        }
        const outcome = settled.ok && !executed.ok && (backupRecovery || executed.errorCode === 'plan_changed'
            || executed.errorCode === 'effect_in_progress') ? executed : settled;
        return reportedCleanupFailure ? { ...outcome, cleanupFailure: reportedCleanupFailure } : outcome;
    };
    try {
        if (admitted.selected && !enrollAfterActivate) {
            for (const target of joining) {
                // Join with U's retained artifacts. A distinct requested B may
                // continue through ordinary build/rollout after enrollment.
                const restored = await dispatch(target, 'restore', admitted.selected.deployment.id);
                if (unresolvedTransitionWrite) return unresolvedTransitionWrite;
                if (!current()) return finishChild(restored);
                const row = member(target.machineId);
                if (!restored.ok && restored.errorCode === 'outcome_unknown' || row?.restoration === 'outcome_unknown') {
                    return await write('outcome_unknown');
                }
                if (!restored.ok || row?.restoration !== 'succeeded' || row.health !== 'healthy' && row.health !== 'unverified') {
                    return await write('failed', { ...receipt.content,
                        failure: projectFailure('restore', restored.ok ? 'deployment_health_failed' : restored.errorCode,
                            restored.ok ? undefined : restored) });
                }
            }
            if (joinOnly) {
                const observedBatch = await dispatchObserveBatch(
                    servingMembers,
                    admitted.selected.deployment.id,
                );
                if (!current()) return finishChild(observedBatch.find(item => !item.ok && item.errorCode === 'outcome_unknown') ?? observedBatch[0]!);
                for (const observed of observedBatch) {
                    if (!observed.ok) return await write(observed.errorCode === 'outcome_unknown' ? 'outcome_unknown' : 'failed',
                        { ...receipt.content, failure: projectFailure('restore', observed.errorCode, observed) });
                }
                const proof = readDeploymentUniformTargetLinkRevisionV1({ deploymentId: receipt.deployment.id,
                    actionOperationId: receipt.deployment.actionOperationId, targetLink: admitted.link, content: receipt.content });
                if (proof?.servingDeploymentId !== admitted.selected.deployment.id) return await write('failed', {
                    ...receipt.content, failure: projectFailure('restore', receipt.content.machineResults.some(row =>
                        row.health === 'unknown' || row.health === 'unhealthy') ? 'deployment_health_failed' : 'deployment_conflict') });
            }
            if (joining.length || reconcileTunnelConnectorsOnly) {
                // The ingress owner reconciles the complete admitted member set,
                // after every joining receiver has restored serving U.
                const enrolled = await host.enrollMemberRoutes!(request, { link: admitted.link,
                    signal: initial.signal, ...(reconcileTunnelConnectorsOnly ? { reconcileTunnelConnectorsOnly: true } : {}) });
                await read();
                if (!current()) return finishChild(enrolled);
                if (!enrolled.ok) return await write(enrolled.errorCode === 'outcome_unknown' ? 'outcome_unknown' : 'failed',
                    { ...receipt.content, failure: projectFailure('activate', enrolled.errorCode, enrolled) });
            }
            if (joinOnly) return await settle({ ...receipt.content, images: admitted.selected.content.images,
                ownServer: { ...receipt.content.ownServer!, imageArchives: admitted.selected.content.ownServer?.imageArchives } });
        }
        // Observe can stage and write a signed member proof to this same receipt.
        const membersToObserve = enrollAfterActivate ? servingMembers : admitted.link.members;
        if (admitted.selected && membersToObserve.length) {
            const observedBatch = await dispatchObserveBatch(membersToObserve, admitted.selected.deployment.id);
            if (!current()) return finishChild(observedBatch.find(item => !item.ok && item.errorCode === 'outcome_unknown') ?? observedBatch[0]!);
            for (const observed of observedBatch) {
                if (!observed.ok && observed.errorCode === 'outcome_unknown') return await write('outcome_unknown',
                    { ...receipt.content, failure: projectFailure('restore', observed.errorCode, observed) });
                if (!observed.ok && observed.errorCode === 'rollback_image_unavailable' && receipt.content.onFailure === 'rollbackAll') {
                    return rejectBeforeEffects('rollback_image_unavailable');
                }
            }
        }
        // These actions activate the recorded images, with any required
        // transfer admitted against the selected Receipt's image lineage.
        if (request.actionId !== 'deployments.rollback' && !usesCapturedPromotionImages(request.actionId, initial.environment.environment.protection, request.input)
            && requiresOwnServerBuildReceipt(receipt.content) && !isOwnServerBuildReceiptComplete(receipt.content)) {
            if (!host.dispatchBuild) return await write('failed', { ...receipt.content,
                failure: { code: 'deployment_executor_unavailable', phase: 'build' } });
            const beforeBuildRevision = receipt.deployment.revision;
            const buildOperationId = receipt.deployment.actionOperationId;
            const childOutcome = await host.dispatchBuild(request, receipt.deployment);
            const built = normalizeChildOutcome(childOutcome);
            await read();
            if (!current()) return finishChild(built, 'build');
            const complete = isOwnServerBuildReceiptComplete(receipt.content)
                && receipt.deployment.actionOperationId === buildOperationId && receipt.deployment.revision > beforeBuildRevision;
            if (!complete) {
                const interruption = interruptedPreparation(childOutcome, receipt.content.buildMachineId);
                if (interruption) return await finishInterruptedPreparation(interruption);
                return await write(!built.ok && built.errorCode === 'outcome_unknown' ? 'outcome_unknown' : 'failed',
                    { ...receipt.content, failure: projectFailure('build', built.ok ? 'deployment_image_unavailable' : built.errorCode,
                        built.ok ? undefined : built) });
            }
        }
        if (admitted.environment.environment.telemetryMachineId && host.reconcileTelemetryDomains) {
            // Reconcile any stale native telemetry Domain on the controller root
            // before activating members, so moved collectors never keep retired upstreams.
            const reconciled = await host.reconcileTelemetryDomains(request, { link: admitted.link, signal: initial.signal });
            await read();
            if (!current()) return finishChild(reconciled);
            if (!reconciled.ok) return await write(reconciled.errorCode === 'outcome_unknown' ? 'outcome_unknown' : 'failed',
                { ...receipt.content, failure: projectFailure('activate', reconciled.errorCode, reconciled) });
        }
        const attempted: DeploymentTargetLinkHeaderV1['members'][number][] = [];
        for (const target of initial.link.members) {
            attempted.push(target);
            const executed = await dispatch(target, 'activate', receipt.deployment.id);
            if (unresolvedTransitionWrite) return unresolvedTransitionWrite;
            if (!current()) return finishChild(executed);
            if ('interruption' in executed && executed.interruption) return await finishInterruptedPreparation(executed.interruption);
            const row = member(target.machineId);
            if (!executed.ok && executed.errorCode === 'outcome_unknown' || row?.activation === 'outcome_unknown') return await write('outcome_unknown');
            if (!executed.ok || row?.activation !== 'succeeded' || row.health === 'unhealthy' || row.health === 'unknown') {
                return await failActivation(executed, attempted, target, executed.ok && !receipt.content.failure
                    ? projectFailure('activate', 'deployment_health_failed') : undefined);
            }
        }
        if (enrollAfterActivate) {
            // Enroll joining members against their newly activated containers before settling.
            const enrolled = await host.enrollMemberRoutes!(request, { link: admitted.link, signal: initial.signal });
            await read();
            if (!current()) return finishChild(enrolled);
            if (!enrolled.ok) {
                const failure = projectFailure('activate', enrolled.errorCode, enrolled);
                if (enrolled.errorCode === 'outcome_unknown') return await write('outcome_unknown', { ...receipt.content, failure });
                if (!shouldRollbackActivation()) {
                    return await write('failed', { ...receipt.content, failure });
                }
                return await failActivation(enrolled, attempted, undefined, failure);
            }
        }
        // A known refused settlement is an execution failure, just like a
        // thrown native refusal. An uncertain transport outcome must retain
        // its existing recovery path rather than overwrite a possible commit.
        return await settle();
    } catch (error) {
        await read();
        const errorCode = readRpcErrorCode(error) ?? (error instanceof Error && 'code' in error ? error.code : undefined);
        const code = typeof errorCode === 'string' ? errorCode : 'deployment_failed';
        if (!current()) return finishChild({ ok: false, errorCode: code, error: code });
        const settled = await write(initial.signal.aborted ? 'cancelled' : code === 'outcome_unknown' ? 'outcome_unknown' : 'failed',
            { ...receipt.content, failure: projectFailure('activate', initial.signal.aborted ? 'cancelled' : code, error) });
        const original = error instanceof Error ? ActionExecuteFailureSchema.safeParse(error.cause) : null;
        return settled.ok && original?.success ? original.data : settled;
    }
}
