import { createHash } from 'node:crypto';

import { platformTargetSupportsRole, readPlatformDeploymentTarget, readPlatformDeploymentTargetKey } from '@/app/workers/platformTargetRole';
import { runPrivateBrokerDeploymentEffect } from '@/app/workers/privateBrokerVercel';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import type { PrivateBrokerPublicKeyV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { PRIVATE_VERCEL_BROKER_PLUGIN_ID } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { PrivateBrokerEffectResultV1Schema } from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';
import {
    isSameDeploymentBrokerGrantAddressV1, openDeploymentBrokerGrantCredentialV1, readDeploymentBrokerGrantBindingV1,
    verifyDeploymentBrokerGrantMutationV1,
    type DeploymentBrokerGrantCloseV1, type DeploymentBrokerGrantEffectV1, type DeploymentBrokerGrantMutationV1, type DeploymentBrokerGrantV1,
} from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { createHostedDeploymentHttp } from '@/app/workers/hostedDeploymentTargetRead';
import type { connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerFailure, brokerUnavailable, runPrivateBrokerOperation } from './runPrivateBrokerOperation';

export function digestDeploymentBrokerGrantEffect(input: DeploymentBrokerGrantEffectV1): string {
    return createHash('sha256').update(createCanonicalJsonSigningInput(input)).digest('base64url');
}

export function projectPrivateVercelGrantEffect(input: DeploymentBrokerGrantEffectV1, grant: DeploymentBrokerGrantV1) {
    return {
        ...input, operation: 'vercel.deploy' as const, sourceRevision: 1, expectedTargetLinkRevision: 1, branch: grant.branch,
        repository: grant.repository, providerAccountId: grant.providerIdentity.providerAccountId,
        providerProjectId: grant.providerIdentity.providerResourceId, providerEnvironment: grant.providerEnvironment,
    };
}

export function createPrivateDeploymentGrant(store: Awaited<ReturnType<typeof connectPrivateBrokerStore>>, settings: Readonly<{
    brokerId: string;
    key: PrivateBrokerPublicKeyV1 & Readonly<{ privateKey: Uint8Array }>;
    fetchProvider?: typeof fetch;
}>) {
    const targetKey = readPlatformDeploymentTargetKey(PRIVATE_VERCEL_BROKER_PLUGIN_ID, 'vercel');
    return {
        async mutate(input: DeploymentBrokerGrantMutationV1 | DeploymentBrokerGrantCloseV1, authenticatedHome: string | undefined) {
            if (!('request' in input)) {
                const stored = await store.readGrant(input.resourceId);
                if (input.homeId !== authenticatedHome || !stored || stored.scope.homeId !== input.homeId
                    || stored.scope.accountId !== input.accountId || stored.scope.brokerId !== settings.brokerId
                    || !isSameDeploymentBrokerGrantAddressV1(stored.target.grant, input)) return brokerUnavailable();
                const resourceRevision = await store.closeGrant(input.resourceId, stored.scope);
                return resourceRevision === undefined ? brokerUnavailable() : { ok: true as const, resourceRevision };
            }
            const signed = input;
            const request = input.request;
            const binding = readDeploymentBrokerGrantBindingV1(request);
            const { resourceRevision, ...scope } = binding;
            if (scope.homeId !== authenticatedHome || scope.brokerId !== settings.brokerId) return brokerUnavailable();
            const existing = await store.readGrant(scope.resourceId);
            if (existing && !sameStrictJsonValue(existing.scope, scope)) return brokerFailure('broker_signer_unavailable');

            if ('grant' in request) {
                const { grant, envelope, signingPublicKey } = request;
                const enroll = request.operation === 'grant.enroll';
                if ((enroll ? resourceRevision !== 1 : !existing) || grant.targetKey !== targetKey
                    || !grant.operations.every(operation => operation === 'deploy')) return brokerUnavailable();
                if (existing && (existing.signing_public_key !== signingPublicKey
                    || !isSameDeploymentBrokerGrantAddressV1(existing.target.grant, grant))) return brokerFailure('broker_signer_unavailable');
                if (!await verifyDeploymentBrokerGrantMutationV1(signed, existing?.signing_public_key ?? signingPublicKey)) {
                    return brokerFailure('broker_signer_unavailable');
                }
                if (!await openDeploymentBrokerGrantCredentialV1(settings.key, binding, grant, signingPublicKey, envelope)) return brokerUnavailable();
                const written = await store.writeGrant(binding, { kind: 'deploymentGrant', grant }, signingPublicKey, envelope, enroll);
                return written ? { ok: true as const, resourceRevision } : brokerUnavailable();
            }

            if (!existing || !isSameDeploymentBrokerGrantAddressV1(existing.target.grant, request)) return brokerUnavailable();
            if (!await verifyDeploymentBrokerGrantMutationV1(signed, existing.signing_public_key)) {
                return brokerFailure('broker_signer_unavailable');
            }
            const written = await store.writeGrant(binding, existing.target, existing.signing_public_key, null, false);
            return written ? { ok: true as const, resourceRevision } : brokerUnavailable();
        },

        async deploy(input: DeploymentBrokerGrantEffectV1, authenticatedHome: string | undefined, signal: AbortSignal) {
            if (input.homeId !== authenticatedHome || !targetKey) return brokerUnavailable();
            const stored = await store.readGrant(input.resourceId);
            if (!stored || stored.scope.homeId !== input.homeId || stored.scope.accountId !== input.accountId
                || stored.scope.brokerId !== settings.brokerId) return brokerUnavailable();
            const { grant } = stored.target;
            if (!isSameDeploymentBrokerGrantAddressV1(grant, input) || grant.targetKey !== targetKey
                || !grant.operations.includes(input.role) || !await platformTargetSupportsRole(targetKey, input.role)) return brokerUnavailable();
            return runPrivateBrokerOperation({
                store, request: input, success: PrivateBrokerEffectResultV1Schema, signal, requireActiveBindingForReplay: true,
                digest: digestDeploymentBrokerGrantEffect(input),
                async run(envelope) {
                    const binding = { ...stored.scope, resourceRevision: input.resourceRevision };
                    const credential = envelope && await openDeploymentBrokerGrantCredentialV1(
                        settings.key, binding, grant, stored.signing_public_key, envelope);
                    if (!credential) return brokerUnavailable();
                    const target = readPlatformDeploymentTarget(targetKey);
                    const http = createHostedDeploymentHttp(target, credential, settings.fetchProvider ?? globalThis.fetch);
                    return runPrivateBrokerDeploymentEffect(projectPrivateVercelGrantEffect(input, grant),
                        { http, signal, now: Date.now }, undefined, grant);
                },
            });
        },
    };
}
