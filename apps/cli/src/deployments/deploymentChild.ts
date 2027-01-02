import { refuseDeploymentArtifactRead } from '@/deployments/deploymentFailure';
import { projectDeploymentFailure as failure } from './deploymentFailure';
import { requireOpenedDeploymentEnvironmentForHost } from './readEnvironmentForHost';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { deploymentAuthorizationFailure } from './deploymentAuthorizationFailure';
import { isDeepStrictEqual } from 'node:util';
import { DeploymentChildRpcV1Schema } from '@happier-dev/protocol/deployments/deploymentChildRpcV1';
import { DeploymentDeployIntentInputV1Schema, DeploymentReceiptGetResultV1Schema, DeploymentReceiptResultV1Schema,
    hasDeploymentReceiptContentV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentChildRpcV1, ActionExecutorContext, ActionExecutorDeps, DeploymentPromoteInputV1 } from '@happier-dev/protocol';
import { createActionExecuteFailureError, ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DEPLOYMENT_TEARDOWN_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readHostReviewedChildOperationV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { readDeploymentReceiptArtifactV1 } from '@happier-dev/deployment-protocol';
import { DeploymentOwnServerContentStoredReadV1Schema, type DeploymentContentV1 } from '@happier-dev/deployments/contracts/v1';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import type { AccountArtifact } from '@/api/artifacts/accountArtifactStore';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { isReviewedDeploymentChild, readReviewedDeploymentDeployInput } from '@/api/externalActionExecutionAuthorization';
import { assertReviewedDeploymentSource } from './reviewedSource';
import { matchesDeploymentRepositoryBuildSelection } from './deploymentSourceAdmission';
import type { DaemonDeploymentCandidateRequest, DaemonDeploymentCandidateResult } from './createDaemonDeploymentActionDeps';
import { buildOwnServerDeploymentReceipt } from './targets/ownServer/buildReceipt';
import { readStoredPromotionCandidateForHost, usesCapturedPromotionSource } from './storedPromotionCandidate';
import { projectDeploymentTransitionResultForHost } from './deploymentTransitionResult';
import type { OwnServerDeploymentRequest, OwnServerDeploymentTargetHostInput,
    OwnServerDeploymentTargetForHost, OwnServerDeploymentResult, OwnServerDeploymentMemberRequest } from './targets/ownServer/ownServerDeploymentTarget';

const errorCode = (error: unknown) => normalizeActionExecutorThrownError(error).errorCode;

/** Decode the native child transport result at its existing domain boundary. */
export function readDeploymentChildResult(result: unknown): OwnServerDeploymentResult {
    const parsed = DeploymentReceiptResultV1Schema.safeParse(result);
    if (parsed.success) {
        const projected = projectDeploymentTransitionResultForHost(parsed.data);
        if (projected) return projected;
    }
    const actionFailure = ActionExecuteFailureSchema.safeParse(result);
    if (actionFailure.success) return actionFailure.data;
    if (result && typeof result === 'object' && 'errorCode' in result && typeof result.errorCode === 'string') return failure(result.errorCode);
    return failure('invalid_action_transport_output');
}

/** Child jobs consume the existing receipt and native target, never another Action. */
export function createDaemonDeploymentChildExecutor(host: OwnServerDeploymentTargetHostInput, ports: Readonly<{
    target: OwnServerDeploymentTargetForHost;
    open(id: string, context: ActionExecutorContext): Promise<AccountArtifact | null>;
    storage: NonNullable<ActionExecutorDeps['deploymentAction']>;
    /** Fetch only the admitted Environment headers. Opening content still follows receipt admission. */
    prepareEnvironmentRead?(request: Parameters<OwnServerDeploymentTargetHostInput['readEnvironment']>[0]):
        Promise<() => ReturnType<OwnServerDeploymentTargetHostInput['readEnvironment']>>;
    domainNative: ReturnType<typeof import('./targets/ownServer/ownServerDomainNative').createOwnServerDomainNative>;
    teardown: ReturnType<typeof import('./targets/ownServer/teardown').createOwnServerTeardownForHost>['executeNative'];
    assertCurrent(context: ActionExecutorContext): Promise<void>;
    prepareCandidate(request: DaemonDeploymentCandidateRequest,
        observedEnvironment?: Awaited<ReturnType<OwnServerDeploymentTargetHostInput['readEnvironment']>>): Promise<DaemonDeploymentCandidateResult>;
    prepareBackupSourceChoices?(environmentId: string,
        context: ActionExecutorContext): Promise<unknown>;
    dataRole?(job: Extract<DeploymentChildRpcV1, { kind: 'dataRole' }>, context: ActionExecutorContext): Promise<unknown>;
    snapshot?(job: Extract<DeploymentChildRpcV1, { kind: 'snapshot' }>, context: ActionExecutorContext): Promise<unknown>;
}>) {
    const { target, open, storage, assertCurrent } = ports;
    async function readPromotion(input: DeploymentPromoteInputV1, context: ActionExecutorContext,
        content: DeploymentContentV1) {
        const opened = readDeploymentEnvironmentArtifactV1(input.destinationContent,
            await open(input.destinationContent.contentArtifactId, context));
        if (!opened.ok) return refuseDeploymentArtifactRead(opened);
        const promotion = await readStoredPromotionCandidateForHost({ input, context }, host);
        if (!promotion.candidateEnvironmentContent) {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'target_mismatch', error: 'target_mismatch' });
        }
        const expectedSourceIntent = usesCapturedPromotionSource('deployments.promote', promotion.destination.environment.protection)
            ? promotion.sourceReceipt.content.sourceIntent
            : promotion.candidateEnvironmentContent.definition;
        const expectedImageArchives = input.artifact === 'image' ? promotion.sourceReceipt.content.ownServer?.imageArchives : undefined;
        if (!isDeepStrictEqual(opened.content, promotion.candidateEnvironmentContent)
            || !isDeepStrictEqual(content.sourceIntent, expectedSourceIntent)
            || !isDeepStrictEqual(content.images, promotion.sourceReceipt.content.images)
            || !isDeepStrictEqual(content.machines, promotion.link.machines)
            || content.ownServer
                && !isDeepStrictEqual(content.ownServer.imageArchives, expectedImageArchives)
            || content.buildMachineId !== promotion.buildMachineId
            || !isDeepStrictEqual(content.ingress, promotion.destination.content.ingress)
            || content.steps.length || content.machineResults.length) {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'target_mismatch', error: 'target_mismatch' });
        }
        return opened.content;
    }
    return async function deploymentChild(raw: DeploymentChildRpcV1, context: ActionExecutorContext,
        homeVerifiedChild?: DeploymentChildRpcV1) {
        try {
            const parsed = DeploymentChildRpcV1Schema.safeParse(raw);
            if (!parsed.success) return failure('invalid_parameters');
            const job = parsed.data;
            if (homeVerifiedChild && !sameStrictJsonValue(homeVerifiedChild, job)) return deploymentAuthorizationFailure('child_root_derivation_refused');
            if (job.input.serverId !== host.serverId || job.machineId !== host.machineId) return failure('target_mismatch');
            await assertCurrent(context);
            if (job.kind === 'serviceCopies') return await ports.target.setServiceCopies(job, context);
            if (job.kind === 'snapshot') return ports.snapshot ? await ports.snapshot(job, context) : failure('unsupported_action');
            if (job.kind === 'dataRole') return ports.dataRole ? await ports.dataRole(job, context) : failure('unsupported_action');
            if (job.kind === 'domainTemporary') return failure('unsupported_action');
            if (job.kind === 'domain' || job.kind === 'domainDiscover' || job.kind === 'domainReview' || job.kind === 'domainDns') return await ports.domainNative(job, context);
            if (job.kind === 'teardown' || job.kind === 'prepare' && job.actionId === DEPLOYMENT_TEARDOWN_ACTION_ID_V1) {
                if (readInstallationIdentityIfExistsSync()?.installationId !== job.installationId) return failure('target_mismatch');
                return await ports.teardown(job, context);
            }
            if (job.kind === 'prepare' && job.actionId === 'deployments.environments.update') {
                if (!homeVerifiedChild) return deploymentAuthorizationFailure('child_root_derivation_refused');
                if (readInstallationIdentityIfExistsSync()?.installationId !== job.installationId) return failure('target_mismatch');
                return ports.prepareBackupSourceChoices ? await ports.prepareBackupSourceChoices(job.input.environmentId, context) : failure('unsupported_action');
            }
            const authorization = context.externalActionExecutionAuthorization;
            const templateRoot = authorization?.binding.actionId === 'deployments.templates.instantiate';
            const createRoot = authorization?.binding.actionId === 'deployments.environments.create'
                && readHostReviewedChildOperationV1(context, job.actionId, job.input)?.parent.actionId === 'deployments.environments.create';
            if (templateRoot && !homeVerifiedChild && !await isReviewedDeploymentChild({ authorization,
                envelope: context.originalActionEnvelope, actionId: job.actionId, machineId: job.machineId, params: job,
                ...(context.signal ? { signal: context.signal } : {}) })) return context.signal?.aborted ? failure('cancelled') : deploymentAuthorizationFailure('child_root_not_reviewed');
            const readsDeployRoot = job.actionId === 'deployments.deploy' && authorization && !templateRoot && !createRoot && !homeVerifiedChild;
            const root = readsDeployRoot ? await readReviewedDeploymentDeployInput({ authorization, envelope: context.originalActionEnvelope,
                ...(context.signal ? { signal: context.signal } : {}) }) : undefined;
            if (readsDeployRoot && !root) return context.signal?.aborted ? failure('cancelled') : deploymentAuthorizationFailure('child_root_not_reviewed');
            // Prepare still has the full private semantic operands in the
            // derived child. Issued jobs instead prove the stored candidate.
            const preparedIntent = homeVerifiedChild?.kind === 'prepare'
                && homeVerifiedChild.actionId === 'deployments.deploy' && authorization?.binding.actionId === 'deployments.deploy'
                ? DeploymentDeployIntentInputV1Schema.safeParse(job.input) : undefined;
            const semanticRoot = preparedIntent?.success ? preparedIntent.data
                : root && !('contentArtifactId' in root) && !('hostedCredential' in root) ? root : undefined;
            const admitSource = async (content: DeploymentContentV1, issued: boolean,
                suppliedEnvironment?: Awaited<ReturnType<typeof host.readEnvironment>>) => {
                if (!semanticRoot) return;
                assertReviewedDeploymentSource({ intent: semanticRoot, content });
                if (!semanticRoot.sha && (issued || semanticRoot.targetLinkId !== undefined)) return;
                const environment = requireOpenedDeploymentEnvironmentForHost(suppliedEnvironment ?? await host.readEnvironment({ environmentId: job.input.environmentId, context }));
                if (!issued && semanticRoot.targetLinkId === undefined
                    && environment.environment.runtimeTargetLinkId !== job.input.targetLinkId) throw createActionExecuteFailureError({ ok: false, errorCode: 'target_mismatch', error: 'target_mismatch' });
                const definition = environment.content.definition;
                if (semanticRoot.sha && (definition.kind !== 'repository' || content.sourceIntent?.kind !== 'repository'
                    || content.sourceIntent.projectSourceId !== environment.environment.projectSourceId
                    || !matchesDeploymentRepositoryBuildSelection(definition, content.sourceIntent))) throw createActionExecuteFailureError({ ok: false, errorCode: 'target_mismatch', error: 'target_mismatch' });
            };
            if (job.kind === 'prepare') {
                const environment = await host.readEnvironment({ environmentId: job.input.environmentId, context });
                const link = environment.targetLinks.find(item => item.targetLink.id === job.input.targetLinkId)?.targetLink;
                if (environment.environment.revision !== job.expectedRevision || link?.revision !== job.expectedTargetLinkRevision) return failure('deployment_conflict');
                if (environment.environment.buildMachineId !== host.machineId
                    || readInstallationIdentityIfExistsSync()?.installationId !== job.installationId) return failure('target_mismatch');
                if (semanticRoot && semanticRoot.targetLinkId === undefined
                    && environment.environment.runtimeTargetLinkId !== job.input.targetLinkId) return failure('target_mismatch');
                return await ports.prepareCandidate({ ...job.input, context }, environment);
            }
            if (job.kind === 'review') {
                if (readInstallationIdentityIfExistsSync()?.installationId !== job.installationId) return failure('target_mismatch');
                const candidate = readDeploymentReceiptArtifactV1(job.input, await open(job.input.contentArtifactId, context));
                if (!candidate.ok) return failure(candidate.error, candidate);
                await admitSource(candidate.content, false);
                const candidateEnvironmentContent = job.actionId === 'deployments.promote'
                    ? await readPromotion(job.input, context, candidate.content) : undefined;
                const common = { content: candidate.content, context, ...(candidateEnvironmentContent ? { candidateEnvironmentContent } : {}) };
                const request = job.actionId === 'deployments.deploy' ? { ...common, actionId: job.actionId, input: job.input }
                    : job.actionId === 'deployments.rollback' ? { ...common, actionId: job.actionId, input: job.input }
                        : { ...common, actionId: job.actionId, input: job.input };
                return await target.reviewMember({ request, machineId: job.machineId, installationId: job.installationId });
            }
            const environmentRequest = { environmentId: job.input.environmentId, context };
            const [receiptRead, environmentRead] = await Promise.allSettled([
                storage('deployments.receipts.get', { serverId: host.serverId,
                    environmentId: job.input.environmentId, deploymentId: job.deploymentId }, context),
                ports.prepareEnvironmentRead?.(environmentRequest),
            ]);
            if (receiptRead.status === 'rejected') throw receiptRead.reason;
            const loaded = receiptRead.value;
            if ('errorCode' in loaded) return loaded;
            const result = DeploymentReceiptGetResultV1Schema.parse(loaded);
            if (!result.ok) return result;
            const deployment = result.deployment;
            // The reference becomes an operation context only after this exact
            // canonical receipt proves the parent operation, never from the RPC.
            if (deployment.actionOperationId !== job.actionOperationId) return failure('operation_unavailable');
            if (readInstallationIdentityIfExistsSync()?.installationId !== job.installationId) return failure('target_mismatch');
            if (environmentRead.status === 'rejected') throw environmentRead.reason;
            const openEnvironment = environmentRead.value ?? (() => host.readEnvironment(environmentRequest));
            const needsReceipt = job.kind === 'build' || job.kind === 'member' || job.actionId === 'deployments.promote'
                || job.actionId === 'deployments.deploy' && semanticRoot !== undefined;
            const [openedEnvironment, openedReceipt] = await Promise.allSettled([
                openEnvironment(),
                needsReceipt && hasDeploymentReceiptContentV1(deployment) ? open(deployment.contentArtifactId, context) : null,
            ]);
            if (openedEnvironment.status === 'rejected') throw openedEnvironment.reason;
            const environment = openedEnvironment.value;
            const admittedContext: ActionExecutorContext = { ...context,
                operationAcceptance: { operationId: deployment.actionOperationId, actionId: job.actionId, accept() {} } };
            const receipt = { ok: true as const, environmentId: deployment.environmentId, revision: environment.environment.revision,
                deploymentId: deployment.id, deploymentRevision: deployment.revision, state: deployment.state };
            const request: OwnServerDeploymentRequest = job.actionId === 'deployments.deploy'
                ? { actionId: job.actionId, input: job.input, context: admittedContext, receipt }
                : job.actionId === 'deployments.rollback' ? { actionId: job.actionId, input: job.input, context: admittedContext, receipt }
                    : { actionId: job.actionId, input: job.input, context: admittedContext, receipt };
            let admitted: OwnServerDeploymentMemberRequest['admitted'];
            if (needsReceipt) {
                // Stages advance the Artifact versions but never its stable id.
                // Build consumes this same admitted header and opened content.
                if (!hasDeploymentReceiptContentV1(deployment)) return failure('deployment_content_unavailable');
                if (openedReceipt.status === 'rejected') throw openedReceipt.reason;
                const current = readDeploymentReceiptArtifactV1(deployment, openedReceipt.value);
                if (!current.ok) return failure(current.error, current);
                if (job.actionId === 'deployments.deploy') await admitSource(current.content, true, environment);
                if (job.actionId === 'deployments.promote' && (!deployment.acceptedExecution?.builder
                    || deployment.operation !== 'promote' || deployment.environmentId !== job.input.environmentId
                    || deployment.targetLinkId !== job.input.targetLinkId)) return failure('deployment_conflict');
                const content = current.content.platform === undefined ? current.content : DeploymentOwnServerContentStoredReadV1Schema.parse(current.content);
                admitted = { environment, receipt: { deployment, content } };
                if (job.kind === 'build') return await buildOwnServerDeploymentReceipt(host, request, admitted);
            }
            if (job.kind === 'retention') return await target.retain({ request, machineId: job.machineId, installationId: job.installationId,
                settledTargetLinkRevision: job.settledTargetLinkRevision, settledDeploymentRevision: job.settledDeploymentRevision,
                activeDeploymentId: job.activeDeploymentId });
            return await target.executeMember({ request, admitted, machineId: job.machineId, installationId: job.installationId,
                phase: job.phase, selectedDeploymentId: job.selectedDeploymentId });
        } catch (error) { return failure(context.signal?.aborted ? 'cancelled' : errorCode(error), error); }
    }
}
