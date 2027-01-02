import { randomBytes } from 'node:crypto';
import { log } from '@/utils/logging/log';
import { BROKER_BUILD_LOG_ANSWER_KIND_V1, BROKER_PERSON_JOB_ANSWER_KIND_V1, BrokerBuildLogAnswerKeyV1Schema, computeBrokerBuildLogAnswerBindingV1,
    createBrokerBuildLogSealContextV1, createBrokerBuildLogSigningInputV1, readBrokerBuildLogReaderAddressV1,
    type BrokerBuildLogReadV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { hasValidBrokerPressTime, readBrokerOwnerV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { sealBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { DeploymentHostedStopIntentV1Schema, projectHostedDeploymentOperationV1, projectHostedDeploymentSourceIntentV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod/mini';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { isPluginError, PluginError } from '@happier-dev/cli-common/plugins/errors';
import { readDeploymentTargetInspectionV1 } from '@happier-dev/deployments';
import { bindPlatformDeploymentReceipt } from '@happier-dev/deployments/platform';
import { ActionExecuteFailureSchema, isActionOutcomeUnknownErrorCodeV1, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1, readBrokerSavedSecretConsentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { derivePrivateBrokerOccurrenceIdV1 } from '@happier-dev/protocol/deployments/privateBrokerOccurrenceIdV1';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { APPROVAL_REQUEST_CREATE_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createBrokerPersonPressSigningInputV1, type BrokerEventPermissionV1, type BrokerPersonJobV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { ScmCommitOidSchema } from '@happier-dev/protocol/scm/commitPublication';
import { ScmBranchSourceRefSchema } from '@happier-dev/protocol/scm/remoteNormalization';
import { admitPrivateBrokerPersonPermission, admitPrivateBrokerWebhookEvent, openPrivateBrokerPersonInput } from './privateBrokerPermissions';
import { SharedSavedSecretReferenceSelectionV1Schema, parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { createBrokerPressSealContextV1, type BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { DeploymentBrokerVariablesInputV1Schema, DeploymentBrokerVariablesSealedInputV1Schema } from '@happier-dev/protocol/deployments/deploymentBrokerVariablesV1';
import {
    DeploymentTargetLinkProviderContentV1Schema, DeploymentTargetVariablesReadResultV1Schema, DeploymentTargetVariablesSyncResultV1Schema, projectDeploymentTargetVariableChangesV1,
} from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { isPrivateBrokerEffectPendingV1 } from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';
import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_CANCEL_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1, DEPLOYMENT_LOGS_READ_ACTION_ID_V1, DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1, DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
    DeploymentNativePreviewBrokerInputV1Schema,
    DeploymentTargetHostedOptionsResultV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';

import { normalizeScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { brokerDigestSchemaV1 } from '@happier-dev/protocol/broker/brokerEntryV1';
import { BrokerHostedPushAdmissionV1Schema, type BrokerHostedPushApprovalV1, type BrokerHostedPushJobV1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';

import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import type { OutboundIdentityFetch } from '@/app/net/outboundIdentityFetch';
import { createHostedDeploymentHttp, prepareHostedDeploymentTargetRead, runHostedDeploymentBuildLogs, runHostedDeploymentLifecycle } from '@/app/workers/hostedDeploymentTargetRead';
import { isPlatformDeploymentTargetKey, platformTargetSupportsRole, readPlatformDeploymentContributionKey, readPlatformDeploymentTarget, runPlatformTargetRole } from '@/app/workers/platformTargetRole';
import { brokerDeploymentCancelRequestV1, brokerDeploymentEffectAction, brokerDeploymentEffectInputV1, brokerDeploymentEffectResultV1, canObserveHostedDeploymentWithoutProviderId, hostedDeploymentTargetKeyV1, projectHostedDeploymentLifecycleOperands } from '../hostedDeploymentOperationContract';
import { DeploymentHostedBrokerTargetReadV1Schema } from '@happier-dev/protocol/deployments/deploymentTargetInspectionV1';
import { lookupHostedNativePreviewCandidates } from '../hostedDeploymentPreviewLookup';
import { brokerSavedSecretValue, openBrokerEntrySecret, openBrokerStoredEntrySecret, readBrokerEntryWrappingKey, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import type { BrokerEntryRow, connectPrivateBrokerStore } from './privateBrokerStore';
import { admitBrokerPress, computeBrokerPressSignatureDigest, readBrokerSignedPressDigest, verifyBrokerEntryPressSignature } from './privateBrokerJobs';
import { brokerFailure, brokerUnavailable, brokerUncertain, runConsumedPrivateBrokerOperation } from './runPrivateBrokerOperation';

const variableSecret = z.string();
const variablesSyncSuccess = z.strictObject({ ok: z.literal(true), result: DeploymentTargetVariablesSyncResultV1Schema });
const variableSecretKey = (ref: string, revision: number | undefined) => JSON.stringify([ref, revision]);

function matchesSavedSecretPin(entry: BrokerEntryRow | undefined, resourceId: string): entry is BrokerEntryRow {
    const ref = entry?.scope.ref;
    return !!ref && 'savedSecret' in ref && ref.savedSecret === resourceId
        && readBrokerSavedSecretConsentV1(ref).purpose === HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1.purpose;
}

const pushDeploymentTarget = z.strictObject({
    target: hostedDeploymentTargetKeyV1, environmentId: DeploymentIdentifierV1Schema, environmentRevision: DeploymentRevisionV1Schema,
    targetLinkId: DeploymentIdentifierV1Schema, targetLinkRevision: DeploymentRevisionV1Schema,
    source: z.strictObject({ id: DeploymentIdentifierV1Schema, revision: DeploymentRevisionV1Schema }),
    repositoryId: DeploymentIdentifierV1Schema, claim: DeploymentTargetLinkProviderContentV1Schema,
    targetArtifactId: z.optional(DeploymentIdentifierV1Schema),
});

function hostedPushOccurrence(
    reference: Parameters<typeof admitPrivateBrokerWebhookEvent>[1],
    occurrenceId: string,
    target: Pick<z.output<typeof pushDeploymentTarget>, 'environmentId' | 'targetLinkId'>,
) {
    // Verified occurrences belong to their webhook endpoint. A trigger re-save can replace the grant for the same target.
    const source = [reference.endpoint.endpointId, occurrenceId, target.environmentId, target.targetLinkId];
    return {
        operationId: derivePrivateBrokerOccurrenceIdV1('happier:deployment:hosted-push:v1',
            reference.homeId, reference.accountId, JSON.stringify(source), 0),
        digest: computeCanonicalDomainSeparatedDigest('happier:deployment:hosted-push-body:v1', source),
    };
}

const hostedPushEffectOutcome = z.union([brokerDeploymentEffectResultV1, ActionExecuteFailureSchema]);
function isFinalDeploymentOutcome(state: z.output<typeof brokerDeploymentEffectResultV1>['result']['state']): boolean {
    return state === 'succeeded' || state === 'failed' || state === 'cancelled';
}

function isUncertainDeploymentFailure(failure: z.output<typeof ActionExecuteFailureSchema> | undefined): boolean {
    return failure !== undefined && failure.effectAttempted !== false
        && (isActionOutcomeUnknownErrorCodeV1(failure.errorCode) || failure.errorCode === brokerUncertain().errorCode);
}

const retainedHostedPushEffect = z.strictObject({
    kind: z.literal('hostedDeploymentPush'),
    admission: BrokerHostedPushAdmissionV1Schema,
    effect: brokerDeploymentEffectInputV1,
    entryDigest: brokerDigestSchemaV1,
    permissionResourceId: z.string(),
    outcome: z.optional(hostedPushEffectOutcome),
});

const pushEventFacts = z.object({
    repository: z.object({ repositoryId: z.string(), nameWithOwner: z.string(), baseUrl: z.optional(z.string()), kind: z.optional(z.string()) }),
    ref: z.string(), after: ScmCommitOidSchema,
});

export function supportsPrivatePushDeployment(permission: BrokerEventPermissionV1, target: unknown,
    grant?: Readonly<{ ownerAccountId: string; subject: { savedSecret?: { resourceId: string; resourceRevision: number } } }>,
): boolean {
    const { subject, ownerAccountId, actions: [{ actionId }] } = permission;
    if ((actionId !== brokerDeploymentEffectAction.deploy && actionId !== APPROVAL_REQUEST_CREATE_ACTION_ID_V1)
        || (actionId === APPROVAL_REQUEST_CREATE_ACTION_ID_V1 && !subject.trigger)
        || subject.events.length !== 1 || subject.events[0] !== 'push') return false;
    const branch = subject.filter.ref;
    const filterSize = Object.keys(subject.filter).length;
    if (!(filterSize === 1 && typeof branch === 'string' && branch.startsWith('refs/heads/'))
        && !(filterSize === 0 && (subject.trigger || subject.githubInstallationId !== undefined))) return false;
    const input = pushDeploymentTarget.safeParse(target);
    if (!input.success) return false;
    const { claim } = input.data;
    const principal = claim.credentialPrincipal;
    if (claim.sourceMethod !== 'gitIntegration' || claim.repositoryAccess?.status !== 'ready'
        || principal.kind !== 'account' || principal.target.kind !== 'hosted') return false;
    if (!subject.teamDeployment) return principal.accountId === ownerAccountId;
    const { resourceId, repositoryId } = subject.teamDeployment;
    const pin = principal.target.hostedCredential;
    const saved = grant?.subject.savedSecret;
    return actionId === brokerDeploymentEffectAction.deploy && grant !== undefined && saved !== undefined
        && input.data.repositoryId === repositoryId && principal.accountId === grant.ownerAccountId
        && pin.teamCredentialResourceId === resourceId
        && saved.resourceId === pin.resourceId && saved.resourceRevision === pin.resourceRevision;
}

type DeploymentJobSettings = Parameters<typeof admitBrokerPress>[0]['settings'] & BrokerEntryKeyring & Readonly<{
    authenticatedHome: (request: FastifyRequest) => string | undefined;
}>;

type AdmittedDeploymentPerson = Extract<Awaited<ReturnType<typeof admitPrivateBrokerPersonPermission>>, { ok: true }>
    & Readonly<{ teamCredentialResourceId: string }>;

export function createPrivateDeploymentPress(store: Awaited<ReturnType<typeof connectPrivateBrokerStore>>, settings: DeploymentJobSettings) {
    const originalJobs = new WeakMap<FastifyRequest, BrokerJobV1>();
    const press = (job: BrokerJobV1, request: FastifyRequest, reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch']) => {
        if (job.press.request.actionId === DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1
            || job.press.request.actionId === DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1) {
            return runVariables(job, request, reply, fetchProvider);
        }
        if (job.press.request.actionId === DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1) {
            return readTarget(job, request, reply, fetchProvider);
        }
        if (job.press.request.actionId === DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1) {
            return readPreviews(job, request, reply, fetchProvider);
        }
        if (job.press.request.actionId === DEPLOYMENT_CANCEL_ACTION_ID_V1) {
            return cancel(job, request, reply, fetchProvider);
        }
        if (job.press.request.actionId === brokerDeploymentEffectAction.deploy
            || job.press.request.actionId === brokerDeploymentEffectAction.rollback) {
            return (request.query as { observe?: unknown }).observe === '1'
                ? observe(job, reply, fetchProvider) : deploy(job, request, reply, fetchProvider);
        }
    };

    function unwrapStop(request: FastifyRequest) {
        const parsed = brokerDeploymentCancelRequestV1.safeParse(request.body);
        if (!parsed.success || parsed.data.job.press.request.actionId !== DEPLOYMENT_CANCEL_ACTION_ID_V1) return;
        originalJobs.set(request, parsed.data.original);
        request.body = parsed.data.job;
    }

    const activeCreates = new Set<string>();
    const activeWebhookEffects = new Set<Promise<unknown>>();
    const drainWebhookEffects = () => Promise.allSettled(activeWebhookEffects);
    return { press, personPress, unwrapStop, dispatchWebhook, runHostedPush, readBuildLogs, drainWebhookEffects, supportsWebhookEvent: supportsPrivatePushDeployment };

    async function dispatchWebhook(
        reference: Parameters<typeof admitPrivateBrokerWebhookEvent>[1],
        ref: Parameters<typeof admitPrivateBrokerWebhookEvent>[2],
        event: Parameters<typeof admitPrivateBrokerWebhookEvent>[4],
        evidence: Parameters<typeof admitPrivateBrokerWebhookEvent>[3],
        now: number, signal: AbortSignal, fetchProvider: OutboundIdentityFetch['fetch'],
    ) {
        const authority = await admitPrivateBrokerWebhookEvent(store, reference, ref, evidence, event, now, settings);
        if (!authority) return;
        if ('occurrence' in authority || 'filterRejectedTrigger' in authority) return authority;
        if ('hostedPushRefusal' in authority) {
            const target = pushDeploymentTarget.safeParse(authority.target).data;
            const { operationId, digest } = target ? hostedPushOccurrence(reference, evidence.occurrenceId, target) : authority;
            const previous = await store.readOutcome(operationId);
            if (previous?.digest === digest) {
                const admission = retainedHostedPushEffect.safeParse(previous.result).data?.admission;
                if (admission) return { ...admission, trigger: authority.hostedPushRefusal.trigger };
                return;
            }
            return { hostedPushRefusal: authority.hostedPushRefusal };
        }
        const { subject, actions: [{ actionId }] } = authority.permission;
        // The Home's Workflow admission owner receives exactly the trigger the Broker admitted.
        if (actionId === WORKFLOW_RUN_START_ACTION_ID_V1) return subject.trigger;
        if (actionId !== brokerDeploymentEffectAction.deploy && actionId !== APPROVAL_REQUEST_CREATE_ACTION_ID_V1) return;
        const target = pushDeploymentTarget.safeParse(authority.target);
        const facts = pushEventFacts.safeParse(event.facts);
        if (!target.success || !facts.success) return;
        const { claim, repositoryId, source } = target.data;
        const { ref: branchRef, after: commitSha, repository } = facts.data;
        const branch = branchRef.startsWith('refs/heads/') && ScmBranchSourceRefSchema.safeParse(branchRef.slice('refs/heads/'.length));
        const principal = claim.credentialPrincipal;
        const repositoryAccess = claim.repositoryAccess;
        if (!branch || !branch.success || /^0+$/u.test(commitSha) || repository.repositoryId !== repositoryId
            || repositoryAccess?.status !== 'ready'
            || !sameScmHostingRepositoryIdentity(repositoryAccess.repository, normalizeScmHostingRepositoryIdentity({
                kind: repository.kind ?? 'github', deployment: repository.baseUrl ?? repositoryAccess.repository.deployment,
                repository: repository.nameWithOwner,
            }))
            || principal.kind !== 'account' || principal.target.kind !== 'hosted') return;
        const { digests, permissionResourceId, sharePermissionResourceId } = authority;
        const credential = principal.target.hostedCredential;
        const deploymentDigests = digests.filter(entryDigest => entryDigest !== subject.verifierEntryDigest);
        if (actionId === APPROVAL_REQUEST_CREATE_ACTION_ID_V1) {
            // The keyed Account entry authenticates the permission. An Ask never consumes or opens it.
            const [credentialDigest] = deploymentDigests;
            const { targetArtifactId } = target.data;
            if (deploymentDigests.length !== 1 || !credentialDigest || !subject.trigger || !targetArtifactId) return;
            const approvalId = derivePrivateBrokerOccurrenceIdV1('happier:deployment:push-approval:v1',
                reference.homeId, reference.accountId, JSON.stringify([subject.trigger.triggerId, evidence.occurrenceId]), 0);
            return { operationId: approvalId, repositoryId, accountId: reference.accountId, endpointId: reference.endpoint.endpointId,
                trigger: subject.trigger, environmentId: target.data.environmentId, targetLinkId: target.data.targetLinkId,
                targetArtifactId, branch: branch.data, commitSha, credential, credentialDigest,
            } satisfies BrokerHostedPushApprovalV1;
        }
        const { trigger } = subject;
        const { operationId, digest } = trigger ? hostedPushOccurrence(reference, evidence.occurrenceId, target.data) : authority;
        const sourceIntent = projectHostedDeploymentSourceIntentV1({
            source, target: target.data.target, branch: branch.data, commitSha,
        });
        const effect = brokerDeploymentEffectInputV1.safeParse({
            target: target.data.target, ...projectHostedDeploymentOperationV1({
                ...target.data, role: 'deploy', serverId: reference.homeId, actionOperationId: operationId, sourceIntent,
            }),
        });
        if (!effect.success || !await platformTargetSupportsRole(effect.data.target, 'deploy')) return;
        // The Home records a receipt before running the admitted hosted trigger.
        if (trigger || subject.githubInstallationId !== undefined) {
            const [entryDigest] = deploymentDigests;
            const { targetLinkId, environmentId, claim } = target.data;
            if (!trigger || deploymentDigests.length !== 1 || !entryDigest) return;
            const admission = { operationId, accountId: reference.accountId, environmentId, targetLinkId, claim,
                source: { id: source.id }, branch: branch.data, commitSha, credential,
                ...(subject.teamDeployment ? { teamId: subject.teamDeployment.teamId } : {}) };
            const initialResult = { kind: 'hostedDeploymentPush', admission, effect: effect.data, entryDigest, permissionResourceId } as const;
            // A push still signed for a replaced key gets a failed receipt. Execution
            // checks the exact signed key before opening it.
            const consumed = await store.consumeJobEntries(digests, operationId, digest, {
                permissionResourceId, sharePermissionResourceId, initialResult, recordReplacedCredentialRefusal: true,
            });
            if (Array.isArray(consumed)) return { ...admission, trigger };
            const previous = await store.readOutcome(operationId);
            if (previous?.digest === digest) {
                const retained = retainedHostedPushEffect.safeParse(previous.result).data?.admission;
                if (retained) return { ...retained, trigger };
                return;
            }
            if (sharePermissionResourceId && consumed?.errorCode === 'broker_credential_withdrawn') {
                return { hostedPushRefusal: { trigger, accountId: reference.accountId,
                    endpointId: reference.endpoint.endpointId, failure: brokerFailure(consumed.errorCode) } };
            }
            return;
        }
        const admitted = Promise.withResolvers<void>();
        let admissionFailure: ReturnType<typeof brokerUnavailable> | undefined;
        const finished = runConsumedPrivateBrokerOperation({
            store, operationId, digest, signal, success: brokerDeploymentEffectResultV1,
            consume: () => store.consumeJobEntries(digests, operationId, digest, { permissionResourceId }),
            readOutcome: () => store.readOutcome(operationId),
            preInvocationFailure: () => {
                admissionFailure = brokerUnavailable();
                return admissionFailure;
            },
            run: entries => {
                admitted.resolve();
                return runEffect(effect.data, entries.find(entry => matchesSavedSecretPin(entry, credential.resourceId)
                    && 'savedSecret' in entry.scope.ref && entry.scope.ref.revision === credential.resourceRevision),
                operationId, signal, fetchProvider);
            },
        }).finally(() => { activeWebhookEffects.delete(finished); });
        activeWebhookEffects.add(finished);
        // The consume is durable by the time ingress acknowledges. Settlement stays with the Broker.
        await Promise.race([admitted.promise, finished]);
        return admissionFailure;
    }

    async function readHostedPushEffect(operationId: string, homeId: string | undefined) {
        if (!homeId) return;
        const row = await store.readOutcome(operationId);
        const retained = row && retainedHostedPushEffect.safeParse(row.result).data;
        if (row && retained?.effect.operands.serverId === homeId) return { row, retained };
    }

    async function readBuildLogs({ original, reader, selection }: BrokerBuildLogReadV1, request: FastifyRequest,
        reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch'],
    ) {
        const address = readBrokerBuildLogReaderAddressV1(reader);
        const homeId = settings.authenticatedHome(request);
        const signerUnavailable = () => reply.code(403).send(brokerFailure('broker_signer_unavailable'));
        if (!homeId || !address || address.homeId !== homeId || selection.serverId !== homeId) return signerUnavailable();
        const operationId = 'press' in original ? original.press.request.operationId : original.operationId;
        if (selection.deploymentId !== operationId) return signerUnavailable();
        const accepted = 'press' in original ? await readAcceptedEffect(original, 'logs.build')
            : await readHostedPushEffect(operationId, homeId).then(pushed => {
                const retained = pushed?.retained;
                const outcome = retained?.outcome;
                if (!retained || !outcome?.ok || !outcome.result.providerDeploymentId) return brokerUnavailable();
                return { ok: true as const, effect: retained.effect, entryDigest: retained.entryDigest,
                    providerDeploymentId: outcome.result.providerDeploymentId };
            });
        if (!accepted.ok) return reply.code(403).send(accepted);
        const { effect, entryDigest, providerDeploymentId } = accepted;
        const { operands } = effect;
        if (operands.serverId !== homeId || operands.environmentId !== selection.environmentId
            || (selection.targetLinkId !== undefined && operands.targetLinkId !== selection.targetLinkId)) return signerUnavailable();

        let answerKey: Uint8Array | null | undefined;
        let signature: string;
        let entry: BrokerEntryRow | undefined;
        if (reader.kind === 'person') {
            const { job } = reader;
            if (job.press.request.entries.length !== 1 || job.press.request.entries[0]?.entryDigest !== entryDigest) return signerUnavailable();
            const admitted = await admitPrivateBrokerPersonPermission(store, job, settings);
            if (!admitted.ok) return reply.code(403).send(admitted);
            answerKey = admitted.answerKey;
            signature = job.press.signature;
            const authority = await admitBrokerPress({
                job: { press: job.press, input: admitted.input },
                store: { readEntries: digests => store.readEntries(digests, { exactEntry: true }) },
                settings, authenticatedHome: homeId, operation: { actionId: DEPLOYMENT_LOGS_READ_ACTION_ID_V1 }, admittedPermission: admitted,
            }).catch(error => {
                admitted.answerKey.fill(0);
                throw error;
            });
            if (!authority.ok || !sameStrictJsonValue(admitted.input, selection)
                || operands.credentialPrincipal?.kind !== 'account'
                || operands.credentialPrincipal.target.kind !== 'hosted'
                || operands.credentialPrincipal.target.hostedCredential.teamCredentialResourceId !== job.resourceId) {
                answerKey.fill(0);
                return authority.ok ? signerUnavailable() : reply.code(403).send(authority);
            }
            [entry] = authority.entries;
        } else {
            const { request: proof, sealedInput } = reader;
            signature = reader.signature;
            if (proof.brokerId !== settings.brokerId || !sameStrictJsonValue(proof.selection, selection)
                || !hasValidBrokerPressTime(proof, Date.now(), settings)) return signerUnavailable();
            [entry] = await store.readEntries([entryDigest], { exactEntry: true });
            if (!entry || entry.withdrawn) return reply.code(403).send(brokerFailure('broker_credential_withdrawn'));
            const owner = readBrokerOwnerV1(entry.scope);
            if (owner.kind !== 'account' || owner.accountId !== proof.accountId || entry.scope.homeId !== homeId
                || entry.scope.brokerId !== proof.brokerId || !await verifyBrokerEntryPressSignature([entry], signature,
                    createBrokerBuildLogSigningInputV1(proof, sealedInput))) return signerUnavailable();
            const wrapping = readBrokerEntryWrappingKey(settings, sealedInput.keyId);
            const opened = wrapping && await openBrokerEntrySecret(wrapping, createBrokerBuildLogSealContextV1(proof, wrapping.keyId),
                sealedInput, BrokerBuildLogAnswerKeyV1Schema).catch(() => null);
            answerKey = opened && decodeCanonicalBase64UrlFixedLength(opened.answerKey, 32);
        }
        if (!answerKey) return signerUnavailable();
        try {
            if (!entry || entry.withdrawn) return reply.code(403).send(brokerFailure('broker_credential_withdrawn'));
            const secret = await openBrokerStoredEntrySecret(settings, entry.scope, entry.envelope, brokerSavedSecretValue).catch(() => null);
            if (!secret) return reply.code(403).send(brokerFailure('broker_credential_withdrawn'));
            const { cursor, ref, tail } = selection;
            const { credentialRef: _credentialRef, ...address } = projectHostedDeploymentLifecycleOperands(effect,
                { id: operationId, revision: 1, actionOperationId: operationId }, providerDeploymentId);
            const result = await runHostedDeploymentBuildLogs(effect.target, { ...address, cursor, ref, tail },
                secret, createRequestAbortSignal(reply), fetchProvider);
            if (!result.ok) return reply.code(409).send(result);
            const boundAnswer = reader.kind === 'person'
                ? sealBrokerAnswerV1(answerKey, reader.job.press.request.operationId, BROKER_PERSON_JOB_ANSWER_KIND_V1, result, randomBytes)
                : sealBrokerAnswerV1(answerKey, computeBrokerBuildLogAnswerBindingV1(signature), BROKER_BUILD_LOG_ANSWER_KIND_V1, result, randomBytes);
            return { ok: true, sealedAnswer: boundAnswer };
        } finally {
            answerKey.fill(0);
        }
    }

    async function settleRecoveredOutcome(
        operationId: string, previous: { digest: string; result: unknown }, response: unknown,
        retained?: z.output<typeof retainedHostedPushEffect>,
    ) {
        const observed = brokerDeploymentEffectResultV1.safeParse(response);
        if (!observed.success || !observed.data.result.providerDeploymentId) return true;
        const result = retained ? { ...retained, outcome: observed.data } : observed.data;
        return store.settleRecoveredOutcome(operationId, previous, result).catch(() => {
            log({ module: 'private-deployment-broker', level: 'error' }, 'Could not settle a recovered broker deployment');
            return false;
        });
    }

    async function runHostedPush(job: BrokerHostedPushJobV1, request: FastifyRequest, reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch'], signal: AbortSignal) {
        const { operationId } = job;
        const homeId = settings.authenticatedHome(request);
        const pushed = await readHostedPushEffect(operationId, homeId);
        if (!pushed) return reply.code(403).send(brokerUnavailable());
        const { row, retained } = pushed;
        const { effect, entryDigest, outcome } = retained;
        if (job.observe || job.cancel) {
            const pending = outcome?.ok && isPrivateBrokerEffectPendingV1(outcome.result.state);
            const providerDeploymentId = outcome?.ok && (!job.cancel || pending)
                ? outcome.result.providerDeploymentId : undefined;
            if (!providerDeploymentId && (job.cancel || retained.admission.credential.teamCredentialResourceId !== undefined
                || !canObserveHostedDeploymentWithoutProviderId(effect.target, effect.role)
                || !isUncertainDeploymentFailure(outcome?.ok === false ? outcome : undefined))) {
                return reply.code(403).send(brokerUnavailable());
            }
            const [entry] = await store.readEntries([entryDigest]);
            if (!entry || entry.withdrawn) return reply.code(403).send(brokerFailure('broker_credential_withdrawn'));
            if (job.observe && !job.cancel && providerDeploymentId && outcome?.ok && isFinalDeploymentOutcome(outcome.result.state)) {
                return outcome;
            }
            const role = job.cancel && await platformTargetSupportsRole(effect.target, 'cancel') ? 'cancel' : 'observe';
            const result = await runLifecycle({ effect, operationId, providerDeploymentId }, entry, role, createRequestAbortSignal(reply), fetchProvider);
            if (!providerDeploymentId && !await settleRecoveredOutcome(operationId, row, result, retained)) {
                return reply.code(409).send(brokerUncertain());
            }
            return reply.code(result.ok ? 200 : 409).send(result);
        }
        if (outcome) return reply.code(outcome.ok ? 200 : 409).send(outcome);
        const result = await runConsumedPrivateBrokerOperation({
            store, operationId, digest: row.digest, signal, success: brokerDeploymentEffectResultV1,
            consume: () => store.claimAdmittedOperation(operationId, row.digest, retained, retained.permissionResourceId),
            readOutcome: async () => {
                const previous = await store.readOutcome(operationId);
                const replay = retainedHostedPushEffect.safeParse(previous?.result).data?.outcome;
                return previous && { ...previous, result: replay ?? null };
            },
            settle: settled => store.settle(operationId, { ...retained, outcome: settled }),
            run: async claimed => {
                if (claimed.permission_withdrawn) return brokerFailure('broker_credential_withdrawn');
                const { credential } = retained.admission;
                const exactEntry = credential.teamCredentialResourceId !== undefined;
                const [entry] = await store.readEntries([entryDigest], { exactEntry });
                if (!entry || entry.withdrawn || !matchesSavedSecretPin(entry, credential.resourceId)
                    || !('savedSecret' in entry.scope.ref)
                    || (exactEntry ? entry.scope.ref.revision > credential.resourceRevision
                        : entry.scope.ref.revision !== credential.resourceRevision)) {
                    return brokerFailure(entry?.credential_failure ?? 'broker_credential_withdrawn');
                }
                return runEffect(effect, entry, operationId, signal, fetchProvider);
            },
        });
        return reply.code(result.ok ? 200 : 409).send(result);
    }

    async function personPress(job: BrokerPersonJobV1, request: FastifyRequest, reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch']) {
        if ((request.query as { observe?: unknown }).observe === '1') {
            return observe(job, reply, fetchProvider);
        }
        const admitted = await admitPrivateBrokerPersonPermission(store, job, settings, { allowWithdrawn: true });
        if (!admitted.ok) return reply.code(403).send(admitted);
        try {
            return await deploy({ press: job.press, input: admitted.input }, request, reply, fetchProvider,
                { ...admitted, teamCredentialResourceId: job.resourceId });
        } finally {
            admitted.answerKey.fill(0);
        }
    }

    async function deploy(job: BrokerJobV1, request: FastifyRequest, reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch'],
        person?: AdmittedDeploymentPerson,
    ) {
        const input = brokerDeploymentEffectInputV1.safeParse(job.input);
        if (!input.success || job.press.request.entries.length !== 1) return reply.code(403).send(brokerUnavailable());
        const { target, role, operands } = input.data;
        const { operationId, requester, homeId } = job.press.request;
        const principal = operands.credentialPrincipal;
        if (operands.serverId !== homeId || operands.actionOperationId !== operationId || operands.credentialRef
            || principal?.kind !== 'account' || principal.accountId !== (person?.ownerAccountId ?? requester.accountId)
            || principal.target.kind !== 'hosted') return reply.code(403).send(brokerUnavailable());
        const pin = principal.target.hostedCredential;
        const exactEntry = pin.teamCredentialResourceId !== undefined;
        if (person && (pin.teamCredentialResourceId !== person.teamCredentialResourceId
            || person.subject.savedSecret?.resourceId !== pin.resourceId
            || person.subject.savedSecret.resourceRevision !== pin.resourceRevision)) {
            return reply.code(403).send(brokerUnavailable());
        }
        if (exactEntry && job.press.request.schedulePermission) return reply.code(403).send(brokerUnavailable());
        const authority = await admitBrokerPress({
            job, store: exactEntry ? { readEntries: digests => store.readEntries(digests, { exactEntry }) } : store,
            settings, authenticatedHome: settings.authenticatedHome(request), admittedPermission: person,
            operation: { actionId: brokerDeploymentEffectAction[role] }, allowWithdrawn: person !== undefined,
        });
        if (!authority.ok) return reply.code(403).send(authority);
        const [entry] = authority.entries;
        if (!matchesSavedSecretPin(entry, pin.resourceId)
            || (exactEntry && (!('savedSecret' in entry.scope.ref) || entry.scope.ref.revision > pin.resourceRevision))) {
            return reply.code(403).send(brokerUnavailable());
        }
        if (!await platformTargetSupportsRole(target, role)) return reply.code(403).send(brokerFailure('target_unavailable'));

        const signal = createRequestAbortSignal(reply);
        const { digest, digests } = authority;
        const result = await runConsumedPrivateBrokerOperation({
            store, operationId, digest, signal, success: brokerDeploymentEffectResultV1,
            consume: () => person
                ? person.withdrawal ? Promise.resolve(person.withdrawal)
                    : store.consumeJobEntries(digests, operationId, digest, { permissionResourceId: person.permissionResourceId, exactEntry: true })
                : store.consumeEntries(digests, operationId, digest, { exactEntry }),
            readOutcome: () => store.readOutcome(operationId),
            preInvocationFailure: brokerUnavailable,
            run: ([entry]) => runEffect(input.data, entry, operationId, signal, fetchProvider),
        });
        return reply.code(result.ok ? 200 : 409).send(result);
    }

    async function runEffect(
        { target, role, operands }: z.output<typeof brokerDeploymentEffectInputV1>, entry: BrokerEntryRow | undefined,
        operationId: string, signal: AbortSignal, fetchProvider: OutboundIdentityFetch['fetch'],
    ) {
        if (!entry) return brokerUnavailable();
        const secret = await openBrokerStoredEntrySecret(settings, entry.scope, entry.envelope, brokerSavedSecretValue).catch(() => null);
        if (!secret || signal.aborted) return brokerUnavailable();
        const http = createHostedDeploymentHttp(readPlatformDeploymentTarget(target), secret, fetchProvider);
        const marksOperation = canObserveHostedDeploymentWithoutProviderId(target, role);
        if (marksOperation) activeCreates.add(operationId);
        try {
            const value = await runPlatformTargetRole(target, role,
                bindPlatformDeploymentReceipt(operands, { id: operationId, revision: 1, actionOperationId: operationId }),
                { http, signal, now: Date.now });
            return { ok: true, result: value };
        } catch (error) {
            if (!isPluginError(error)) throw error;
            return { ...brokerFailure(error.code), failureCause: projectActionFailureCauseV1(error, 'deployment.hosted.execute'),
                effectAttempted: error.data.effectAttempted };
        } finally {
            if (marksOperation) activeCreates.delete(operationId);
        }
    }

    async function observe(job: BrokerJobV1 | BrokerPersonJobV1, reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch']) {
        const accepted = await readAcceptedEffect(job, 'observe');
        if (!accepted.ok) return reply.code(403).send(accepted);
        const [entry] = await store.readEntries([accepted.entryDigest], { exactEntry: accepted.exactEntry });
        if (!entry || entry.withdrawn) return reply.code(403).send(brokerFailure('broker_credential_withdrawn'));
        if (accepted.settled) return accepted.settled;
        const result = await runLifecycle(accepted, entry, 'observe', createRequestAbortSignal(reply), fetchProvider);
        if (!accepted.providerDeploymentId && !await settleRecoveredOutcome(accepted.operationId, accepted.outcome, result)) {
            return reply.code(409).send(brokerUncertain());
        }
        return reply.code(result.ok ? 200 : 409).send(result);
    }

    async function cancel(job: BrokerJobV1, request: FastifyRequest, reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch']) {
        const parsed = DeploymentHostedStopIntentV1Schema.safeParse(job.input);
        const original = originalJobs.get(request);
        if (!parsed.success || !original || parsed.data.originalOperationId !== original.press.request.operationId) {
            return reply.code(403).send(brokerUnavailable());
        }
        const press = job.press.request;
        const originalPress = original.press.request;
        if (originalPress.operationId === press.operationId || originalPress.homeId !== press.homeId
            || originalPress.brokerId !== press.brokerId || originalPress.requester.accountId !== press.requester.accountId
            || !sameStrictJsonValue(originalPress.entries, press.entries)) return reply.code(403).send(brokerUnavailable());
        const accepted = await readAcceptedEffect(original, 'cancel');
        if (!accepted.ok) return reply.code(403).send(accepted);
        const { exactEntry } = accepted;
        const authority = await admitBrokerPress({
            job, store: exactEntry ? { readEntries: digests => store.readEntries(digests, { exactEntry }) } : store,
            settings, authenticatedHome: settings.authenticatedHome(request),
            operation: { actionId: DEPLOYMENT_CANCEL_ACTION_ID_V1 },
        });
        if (!authority.ok) return reply.code(403).send(authority);
        const role = await platformTargetSupportsRole(accepted.effect.target, 'cancel') ? 'cancel' : 'observe';
        const signal = createRequestAbortSignal(reply);
        const { digest, digests } = authority;
        const { operationId } = press;
        const result = await runConsumedPrivateBrokerOperation({
            store, operationId, digest, signal, success: brokerDeploymentEffectResultV1,
            consume: () => store.consumeEntries(digests, operationId, digest, { exactEntry }),
            readOutcome: () => store.readOutcome(operationId),
            preInvocationFailure: brokerUnavailable,
            run: ([entry]) => entry ? runLifecycle(accepted, entry, role, signal, fetchProvider) : Promise.resolve(brokerUnavailable()),
        });
        return reply.code(result.ok ? 200 : 409).send(result);
    }

    async function readAcceptedEffect(job: BrokerJobV1 | BrokerPersonJobV1, purpose: 'observe' | 'cancel' | 'logs.build') {
        const { request, signature } = job.press;
        const digest = 'permission' in job
            ? computeBrokerPressSignatureDigest(createBrokerPersonPressSigningInputV1(request, job.permission, job.sealedInput), signature)
            : readBrokerSignedPressDigest(job);
        if (!digest) return brokerUnavailable();
        const { operationId, entries: [pin] } = request;
        if (!pin) return brokerUnavailable();
        const outcome = await store.readOutcome(operationId);
        if (!outcome || outcome.digest !== digest) return brokerUnavailable();
        const result = brokerDeploymentEffectResultV1.safeParse(outcome.result);
        const pending = result.success && isPrivateBrokerEffectPendingV1(result.data.result.state);
        const providerDeploymentId = result.success && (purpose !== 'cancel' || pending)
            ? result.data.result.providerDeploymentId : undefined;
        const mayRecover = !providerDeploymentId && purpose === 'observe' && !('permission' in job)
            && (outcome.result === null || isUncertainDeploymentFailure(ActionExecuteFailureSchema.safeParse(outcome.result).data));
        if (!providerDeploymentId && !mayRecover) return brokerUnavailable();
        // A retained effect follows exactly the admitted press, even after its admission lifetime.
        const operand = 'permission' in job ? await openPrivateBrokerPersonInput(job, settings) : job;
        const input = brokerDeploymentEffectInputV1.safeParse(operand?.input);
        if (!input.success || brokerDeploymentEffectAction[input.data.role] !== request.actionId) return brokerUnavailable();
        const effect = input.data;
        const principal = effect.operands.credentialPrincipal;
        const exactEntry = principal?.kind === 'account' && principal.target.kind === 'hosted'
            && principal.target.hostedCredential.teamCredentialResourceId !== undefined;
        if (!providerDeploymentId && (exactEntry || !canObserveHostedDeploymentWithoutProviderId(effect.target, effect.role))) {
            return brokerUnavailable();
        }
        const settled = purpose === 'observe' && result.success && isFinalDeploymentOutcome(result.data.result.state)
            ? result.data : undefined;
        return { ok: true as const, effect, operationId, entryDigest: pin.entryDigest, exactEntry, providerDeploymentId, outcome, settled };
    }

    async function runLifecycle(
        accepted: Pick<Extract<Awaited<ReturnType<typeof readAcceptedEffect>>, { ok: true }>, 'effect' | 'operationId' | 'providerDeploymentId'>,
        entry: BrokerEntryRow, role: 'observe' | 'cancel', signal: AbortSignal, fetchProvider: OutboundIdentityFetch['fetch'],
    ) {
        const { effect, operationId, providerDeploymentId } = accepted;
        const secret = await openBrokerStoredEntrySecret(settings, entry.scope, entry.envelope, brokerSavedSecretValue).catch(() => null);
        if (!secret || signal.aborted) return brokerUnavailable();
        if (!providerDeploymentId && activeCreates.has(operationId)) return brokerUncertain();
        try {
            const result = await runHostedDeploymentLifecycle(effect.target, effect, { id: operationId, revision: 1, actionOperationId: operationId },
                providerDeploymentId, role, secret, signal, fetchProvider);
            return { ok: true as const, result };
        } catch (error) {
            if (!isPluginError(error)) throw error;
            return { ...brokerFailure(error.code),
                failureCause: projectActionFailureCauseV1(error, role === 'cancel' ? 'deployment.hosted.cancel' : 'deployment.hosted.observe'),
                details: error.data.details };
        }
    }

    async function runVariables(job: BrokerJobV1, request: FastifyRequest, reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch']) {
        const input = DeploymentBrokerVariablesInputV1Schema.safeParse(job.input);
        const { press: { request: press }, sealedInput } = job;
        if (!input.success || press.schedulePermission || job.rentalRouting) return reply.code(403).send(brokerUnavailable());
        const { target, role, operands, credentialEntryDigest } = input.data;
        const { credentialPrincipal: principal } = operands;
        if (operands.serverId !== press.homeId || principal.kind !== 'account'
            || principal.accountId !== press.requester.accountId || principal.target.kind !== 'hosted'
            || (role === 'variables.sync') !== (sealedInput !== undefined)) return reply.code(403).send(brokerUnavailable());

        const declaredSecrets = role === 'variables.sync' ? input.data.savedSecretEntries : [];
        const digests = new Set([credentialEntryDigest, ...declaredSecrets.map(secret => secret.entryDigest)]);
        if (digests.size !== press.entries.length || !press.entries.every(pin => digests.has(pin.entryDigest))) {
            return reply.code(403).send(brokerUnavailable());
        }
        const authority = await admitBrokerPress({
            job, store, settings, authenticatedHome: settings.authenticatedHome(request),
            operation: { actionId: role === 'variables.sync' ? DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1 : DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1 },
        });
        if (!authority.ok) return reply.code(403).send(authority);
        const entries = new Map(authority.entries.map(entry => [entry.pinned_digest, entry]));
        const credential = entries.get(credentialEntryDigest);
        if (!matchesSavedSecretPin(credential, principal.target.hostedCredential.resourceId)) return reply.code(403).send(brokerUnavailable());

        const captures = new Map(role === 'variables.sync'
            ? input.data.referencedSavedSecretRevisions.map(capture => [capture.resourceId, capture.revision]) : []);
        const savedEntries = new Map<string, string>();
        for (const { ref, resourceRevision, entryDigest } of declaredSecrets) {
            const selection = SharedSavedSecretReferenceSelectionV1Schema.safeParse({ ref, resourceRevision });
            if (!selection.success) return reply.code(403).send(brokerUnavailable());
            const reference = parseSavedSecretRefV1(ref);
            const key = variableSecretKey(ref, resourceRevision);
            if (reference.kind !== 'shared_resource' || captures.get(reference.resourceId) !== resourceRevision || savedEntries.has(key)
                || !matchesSavedSecretPin(entries.get(entryDigest), reference.resourceId)) {
                return reply.code(403).send(brokerUnavailable());
            }
            savedEntries.set(key, entryDigest);
        }
        if (!isPlatformDeploymentTargetKey(target) || !await platformTargetSupportsRole(target, role)) {
            return reply.code(403).send(brokerFailure('target_unavailable'));
        }

        const provider = readPlatformDeploymentTarget(target);
        async function openProvider(entry: BrokerEntryRow | undefined, signal: AbortSignal) {
            const secret = entry && await openBrokerStoredEntrySecret(settings, entry.scope, entry.envelope, brokerSavedSecretValue).catch(() => null);
            if (!secret || signal.aborted) return null;
            return { http: createHostedDeploymentHttp(provider, secret, fetchProvider), signal, now: Date.now };
        }

        if (role === 'variables.read') {
            const io = await openProvider(credential, createRequestAbortSignal(reply));
            if (!io) return reply.code(403).send(brokerUnavailable());
            try {
                const result = DeploymentTargetVariablesReadResultV1Schema.parse(await runPlatformTargetRole(target, role, operands, io));
                return reply.code(200).send({ ok: true, result });
            } catch (error) {
                return reply.code(409).send(isPluginError(error) ? brokerFailure(error.code) : brokerFailure('provider_response_invalid'));
            }
        }
        if (!sealedInput) return reply.code(403).send(brokerUnavailable());
        const wrappingKey = readBrokerEntryWrappingKey(settings, sealedInput.keyId);
        if (!wrappingKey) return reply.code(403).send(brokerUnavailable());
        const { operationId } = press;
        const { digest } = authority;
        // The consumed write settles even if its caller disconnects during the provider effect.
        const signal = new AbortController().signal;
        const result = await runConsumedPrivateBrokerOperation({
            store, operationId, digest, signal, success: variablesSyncSuccess,
            consume: () => store.consumeEntries(authority.digests, operationId, digest),
            readOutcome: () => store.readOutcome(operationId),
            preInvocationFailure: brokerUnavailable,
            run: async consumed => {
                const opened = await openBrokerEntrySecret(wrappingKey, createBrokerPressSealContextV1(press, wrappingKey.keyId),
                    sealedInput, DeploymentBrokerVariablesSealedInputV1Schema).catch(() => null);
                if (!opened) return brokerUnavailable();
                const current = new Map(consumed.map(entry => [entry.pinned_digest, entry]));
                const io = await openProvider(current.get(credentialEntryDigest), signal);
                if (!io) return brokerUnavailable();
                const values = new Map<string, string>();
                for (const { ref, resourceRevision, value } of opened.variableSecrets) {
                    const key = variableSecretKey(ref, resourceRevision);
                    if (savedEntries.has(key) || values.has(key)) return brokerUnavailable();
                    values.set(key, value);
                }
                const secrets = {
                    async readSavedSecret(ref: string, options?: { resourceRevision?: number }) {
                        const key = variableSecretKey(ref, options?.resourceRevision);
                        const entryDigest = savedEntries.get(key);
                        if (entryDigest && !values.has(key)) {
                            const entry = current.get(entryDigest);
                            // A variable reads the chosen Saved Secret version even where other roles follow replacements.
                            const value = entry?.entry_digest === entryDigest
                                ? await openBrokerStoredEntrySecret(settings, entry.scope, entry.envelope, variableSecret).catch(() => null) : null;
                            if (value !== null) values.set(key, value);
                        }
                        const value = values.get(key);
                        if (value === undefined) throw new PluginError({ code: 'secret_missing' });
                        return value;
                    },
                };
                const roleInput = {
                    ...operands,
                    ...projectDeploymentTargetVariableChangesV1({ owned: operands.owned, desiredRevision: operands.expectedRevision + 1,
                        set: opened.variables, useOurs: opened.providerVariables?.useOurs ?? [], keepTheirs: opened.providerVariables?.keepTheirs ?? [] }),
                };
                try {
                    const value = await runPlatformTargetRole(target, role, roleInput, { ...io, secrets });
                    return { ok: true, result: value };
                } catch (error) {
                    if (!isPluginError(error)) throw error;
                    return { ...brokerFailure(error.code), effectAttempted: error.data.effectAttempted };
                }
            },
        });
        return reply.code(result.ok ? 200 : 409).send(result);
    }

    async function readTarget(job: BrokerJobV1, request: FastifyRequest, reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch']) {
        const input = DeploymentHostedBrokerTargetReadV1Schema.safeParse(job.input);
        if (!input.success || job.press.request.entries.length !== 1) return reply.code(403).send(brokerUnavailable());
        const { selection } = input.data;
        if (selection.serverId !== job.press.request.homeId) return reply.code(403).send(brokerUnavailable());

        const authority = await admitBrokerPress({
            job, store, settings, authenticatedHome: settings.authenticatedHome(request),
            operation: { actionId: DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1 },
        });
        if (!authority.ok) return reply.code(403).send(authority);
        const [entry] = authority.entries;
        if (!matchesSavedSecretPin(entry, selection.hostedCredential.resourceId)) return reply.code(403).send(brokerUnavailable());

        const key = readPlatformDeploymentContributionKey(selection.target.pluginId, selection.target.localId);
        if (!key) return reply.code(403).send(brokerFailure('target_unavailable'));
        const { kind } = input.data;
        const signal = createRequestAbortSignal(reply);
        const secret = await openBrokerStoredEntrySecret(settings, entry.scope, entry.envelope, brokerSavedSecretValue).catch(() => null);
        if (!secret || signal.aborted) return reply.code(403).send(brokerUnavailable());

        const operation = input.data.kind === 'options' ? { kind: 'options' as const, input: input.data.selection }
            : { kind: 'inspect' as const, input: input.data.operands };
        try {
            const result = await prepareHostedDeploymentTargetRead(key, secret, operation, signal, fetchProvider)();
            if (kind === 'options') {
                const parsed = DeploymentTargetHostedOptionsResultV1Schema.safeParse(result);
                return parsed.success ? { ok: true, result: parsed.data } : reply.code(409).send(brokerFailure('provider_response_invalid'));
            }
            const inspection = readDeploymentTargetInspectionV1(result);
            return 'kind' in inspection ? { ok: true, result: inspection } : reply.code(409).send(inspection);
        } catch (error) {
            if (!isPluginError(error)) return reply.code(409).send(brokerUnavailable());
            return reply.code(409).send({
                ...brokerFailure(error.code),
                ...(error.code === 'missing_option_dependency' && error.details !== undefined ? { details: error.details } : {}),
                failureCause: projectActionFailureCauseV1(error, kind === 'options' ? 'deployment.target.options' : 'deployment.target.check'),
            });
        }
    }

    async function readPreviews(job: BrokerJobV1, request: FastifyRequest, reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch']) {
        const input = DeploymentNativePreviewBrokerInputV1Schema.safeParse(job.input);
        if (!input.success) return reply.code(403).send(brokerUnavailable());
        const authority = await admitBrokerPress({
            job, store, settings, authenticatedHome: settings.authenticatedHome(request),
            operation: { actionId: DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1 },
        });
        if (!authority.ok) return reply.code(403).send(authority);
        const { homeId, requester } = job.press.request;
        const { candidates, repository, selector } = input.data;
        const entries = new Map(authority.entries.map(entry => [entry.entry_digest, entry]));
        const selected = new Set(candidates.map(candidate => candidate.entryDigest));
        if (selected.size !== entries.size) return reply.code(403).send(brokerUnavailable());

        const prepared = [];
        for (const { entryDigest, target, operands } of candidates) {
            const entry = entries.get(entryDigest);
            const { credentialPrincipal: principal } = operands;
            if (operands.serverId !== homeId || (selector.environmentId && selector.environmentId !== operands.environmentId)
                || principal.kind !== 'account' || principal.accountId !== requester.accountId || principal.target.kind !== 'hosted'
                || !matchesSavedSecretPin(entry, principal.target.hostedCredential.resourceId)) {
                return reply.code(403).send(brokerUnavailable());
            }
            const key = readPlatformDeploymentContributionKey(target.pluginId, target.localId);
            if (!key) return reply.code(403).send(brokerFailure('target_unavailable'));
            prepared.push({ entry, key, operands });
        }

        const secrets = new Map(await Promise.all(authority.entries.map(async entry => [
            entry.entry_digest, await openBrokerStoredEntrySecret(settings, entry.scope, entry.envelope, brokerSavedSecretValue).catch(() => null),
        ] as const)));
        const signal = createRequestAbortSignal(reply);
        const admitted = [];
        for (const { entry, key, operands } of prepared) {
            const secretValue = secrets.get(entry.entry_digest);
            if (!secretValue || signal.aborted) return reply.code(403).send(brokerUnavailable());
            admitted.push({
                environmentId: operands.environmentId, targetLinkId: operands.targetLinkId,
                findInput: { ...selector, ...operands, repository, target: key, secretValue },
            });
        }
        return { ok: true, result: await lookupHostedNativePreviewCandidates(admitted, signal, fetchProvider) };
    }
}
