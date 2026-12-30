import { DeploymentHostedStopIntentV1Schema } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { isDeepStrictEqual } from 'node:util';

import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { readDeploymentTargetInspectionV1 } from '@happier-dev/deployments';
import { bindPlatformDeploymentReceipt } from '@happier-dev/deployments/platform';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1, readBrokerSavedSecretConsentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import type { BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { isPrivateBrokerEffectPendingV1 } from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';
import { DEPLOYMENT_CANCEL_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1, DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
    DeploymentNativePreviewBrokerInputV1Schema,
    DeploymentTargetHostedOptionsResultV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';

import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import type { OutboundIdentityFetch } from '@/app/net/outboundIdentityFetch';
import { createHostedDeploymentHttp, prepareHostedDeploymentTargetRead } from '@/app/workers/hostedDeploymentTargetRead';
import { platformTargetSupportsRole, readPlatformDeploymentContributionKey, readPlatformDeploymentTarget, runPlatformTargetRole } from '@/app/workers/platformTargetRole';
import { brokerDeploymentCancelRequestV1, brokerDeploymentEffectAction, brokerDeploymentEffectInputV1, brokerDeploymentEffectResultV1, projectHostedDeploymentLifecycleOperands } from '../hostedDeploymentOperationContract';
import { DeploymentHostedBrokerTargetReadV1Schema } from '@happier-dev/protocol/deployments/deploymentTargetInspectionV1';
import { lookupHostedNativePreviewCandidates } from '../hostedDeploymentPreviewLookup';
import { brokerSavedSecretValue, openBrokerStoredEntrySecret, type BrokerEntryKeyring } from './privateBrokerEntrySecret';
import type { BrokerEntryRow, connectPrivateBrokerStore } from './privateBrokerStore';
import { admitBrokerPress, readBrokerSignedPressDigest } from './privateBrokerJobs';
import { brokerFailure, brokerUnavailable, runConsumedPrivateBrokerOperation } from './runPrivateBrokerOperation';

function matchesSavedSecretPin(entry: BrokerEntryRow | undefined, pin: { resourceId: string; resourceRevision: number }): entry is BrokerEntryRow {
    const ref = entry?.scope.ref;
    return !!ref && 'savedSecret' in ref && ref.savedSecret === pin.resourceId
        && readBrokerSavedSecretConsentV1(ref).purpose === HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1.purpose;
}

type DeploymentJobSettings = Parameters<typeof admitBrokerPress>[0]['settings'] & BrokerEntryKeyring & Readonly<{
    authenticatedHome: (request: FastifyRequest) => string | undefined;
}>;

export function createPrivateDeploymentPress(store: Awaited<ReturnType<typeof connectPrivateBrokerStore>>, settings: DeploymentJobSettings) {
    const originalJobs = new WeakMap<FastifyRequest, BrokerJobV1>();
    const press = (job: BrokerJobV1, request: FastifyRequest, reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch']) => {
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

    return { press, unwrapStop };

    async function deploy(job: BrokerJobV1, request: FastifyRequest, reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch']) {
        const input = brokerDeploymentEffectInputV1.safeParse(job.input);
        if (!input.success || job.press.request.entries.length !== 1) return reply.code(403).send(brokerUnavailable());
        const { target, role, operands } = input.data;
        const { operationId, requester, homeId } = job.press.request;
        const principal = operands.credentialPrincipal;
        if (operands.serverId !== homeId || operands.actionOperationId !== operationId || operands.credentialRef
            || principal?.kind !== 'account' || principal.accountId !== requester.accountId || principal.target.kind !== 'hosted') {
            return reply.code(403).send(brokerUnavailable());
        }
        const authority = await admitBrokerPress({
            job, store, settings, authenticatedHome: settings.authenticatedHome(request),
            operation: { actionId: brokerDeploymentEffectAction[role] },
        });
        if (!authority.ok) return reply.code(403).send(authority);
        if (!matchesSavedSecretPin(authority.entries[0], principal.target.hostedCredential)) return reply.code(403).send(brokerUnavailable());
        if (!await platformTargetSupportsRole(target, role)) return reply.code(403).send(brokerFailure('target_unavailable'));

        const signal = createRequestAbortSignal(reply);
        const { digest, digests } = authority;
        const result = await runConsumedPrivateBrokerOperation({
            store, operationId, digest, signal, success: brokerDeploymentEffectResultV1,
            consume: () => store.consumeEntries(digests, operationId, digest),
            readOutcome: () => store.readOutcome(operationId),
            preInvocationFailure: brokerUnavailable,
            run: async ([entry]) => {
                if (!entry) return brokerUnavailable();
                const secret = await openBrokerStoredEntrySecret(settings, entry.scope, entry.envelope, brokerSavedSecretValue).catch(() => null);
                if (!secret || signal.aborted) return brokerUnavailable();
                const http = createHostedDeploymentHttp(readPlatformDeploymentTarget(target), secret, fetchProvider);
                try {
                    const value = await runPlatformTargetRole(target, role,
                        bindPlatformDeploymentReceipt(operands, { id: operationId, revision: 1, actionOperationId: operationId }),
                        { http, signal, now: Date.now });
                    return { ok: true, result: value };
                } catch (error) {
                    if (!isPluginError(error)) throw error;
                    return { ...brokerFailure(error.code), failureCause: projectActionFailureCauseV1(error, 'deployment.hosted.execute'),
                        effectAttempted: error.data.effectAttempted };
                }
            },
        });
        return reply.code(result.ok ? 200 : 409).send(result);
    }

    async function observe(job: BrokerJobV1, reply: FastifyReply, fetchProvider: OutboundIdentityFetch['fetch']) {
        const accepted = await readAcceptedEffect(job);
        if (!accepted.ok) return reply.code(403).send(accepted);
        const [entry] = await store.readEntries([accepted.entryDigest]);
        if (!entry || entry.withdrawn) return reply.code(403).send(brokerFailure('broker_credential_withdrawn'));
        const result = await runLifecycle(accepted, entry, 'observe', createRequestAbortSignal(reply), fetchProvider);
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
            || !isDeepStrictEqual(originalPress.entries, press.entries)) return reply.code(403).send(brokerUnavailable());
        const authority = await admitBrokerPress({
            job, store, settings, authenticatedHome: settings.authenticatedHome(request),
            operation: { actionId: DEPLOYMENT_CANCEL_ACTION_ID_V1 },
        });
        if (!authority.ok) return reply.code(403).send(authority);
        const accepted = await readAcceptedEffect(original);
        if (!accepted.ok) return reply.code(403).send(accepted);
        const role = await platformTargetSupportsRole(accepted.effect.target, 'cancel') ? 'cancel' : 'observe';
        const signal = createRequestAbortSignal(reply);
        const { digest, digests } = authority;
        const { operationId } = press;
        const result = await runConsumedPrivateBrokerOperation({
            store, operationId, digest, signal, success: brokerDeploymentEffectResultV1,
            consume: () => store.consumeEntries(digests, operationId, digest),
            readOutcome: () => store.readOutcome(operationId),
            preInvocationFailure: brokerUnavailable,
            run: ([entry]) => entry ? runLifecycle(accepted, entry, role, signal, fetchProvider) : Promise.resolve(brokerUnavailable()),
        });
        return reply.code(result.ok ? 200 : 409).send(result);
    }

    async function readAcceptedEffect(job: BrokerJobV1) {
        const digest = readBrokerSignedPressDigest(job);
        if (!digest) return brokerUnavailable();
        const { operationId, entries: [pin] } = job.press.request;
        if (!pin) return brokerUnavailable();
        const outcome = await store.readOutcome(operationId);
        if (!outcome || outcome.digest !== digest) return brokerUnavailable();
        const result = brokerDeploymentEffectResultV1.safeParse(outcome.result);
        if (!result.success || !result.data.result.providerDeploymentId
            || !isPrivateBrokerEffectPendingV1(result.data.result.state)) return brokerUnavailable();
        const input = brokerDeploymentEffectInputV1.safeParse(job.input);
        if (!input.success || brokerDeploymentEffectAction[input.data.role] !== job.press.request.actionId) return brokerUnavailable();
        const effect = input.data;
        return { ok: true as const, effect, operationId, entryDigest: pin.entryDigest,
            providerDeploymentId: result.data.result.providerDeploymentId };
    }

    async function runLifecycle(
        accepted: Extract<Awaited<ReturnType<typeof readAcceptedEffect>>, { ok: true }>,
        entry: BrokerEntryRow, role: 'observe' | 'cancel', signal: AbortSignal, fetchProvider: OutboundIdentityFetch['fetch'],
    ) {
        const { effect, operationId, providerDeploymentId } = accepted;
        const secret = await openBrokerStoredEntrySecret(settings, entry.scope, entry.envelope, brokerSavedSecretValue).catch(() => null);
        if (!secret || signal.aborted) return brokerUnavailable();
        const http = createHostedDeploymentHttp(readPlatformDeploymentTarget(effect.target), secret, fetchProvider);
        const operands = projectHostedDeploymentLifecycleOperands(effect,
            { id: operationId, revision: 1, actionOperationId: operationId }, providerDeploymentId);
        try {
            return { ok: true as const, result: await runPlatformTargetRole(effect.target, role, operands, { http, signal, now: Date.now }) };
        } catch (error) {
            if (!isPluginError(error)) throw error;
            return { ...brokerFailure(error.code),
                failureCause: projectActionFailureCauseV1(error, role === 'cancel' ? 'deployment.hosted.cancel' : 'deployment.hosted.observe'),
                details: error.data.details };
        }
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
        if (!matchesSavedSecretPin(entry, selection.hostedCredential)) return reply.code(403).send(brokerUnavailable());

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
                || !matchesSavedSecretPin(entry, principal.target.hostedCredential)) {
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
