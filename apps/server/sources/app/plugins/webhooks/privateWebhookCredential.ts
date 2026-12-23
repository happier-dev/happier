import type { z } from 'zod/mini';

import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import {
    PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1,
    PrivateWebhookBrokerReferenceV1Schema,
    PrivateWebhookCredentialResultV1Schema,
    StoredPrivateWebhookBindingV1Schema,
    type SignedPrivateWebhookCredentialV1Schema,
} from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';

import { brokerFailure, brokerUnavailable } from '@/app/deployments/privateBroker/runPrivateBrokerOperation';
import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';

import { markPluginWebhookRouteAccountsChangedInTxV1 } from './accountChange';

export async function writePrivateWebhookCredential(accountId: string, signed: z.output<typeof SignedPrivateWebhookCredentialV1Schema>,
    signal: AbortSignal) {
    const { request } = signed;
    if (request.accountId !== accountId) return brokerFailure('broker_signer_unavailable');
    const reference = PrivateWebhookBrokerReferenceV1Schema.parse({
        brokerId: request.brokerId, homeId: request.homeId, accountId, tenantId: request.tenantId,
        projectId: request.projectId, resourceId: request.resourceId, resourceRevision: request.resourceRevision,
        provider: request.provider, routeId: request.routeId, endpointId: request.endpointId,
        endpointRevision: request.endpointRevision,
    });
    const endpoint = {
        id: reference.endpointId, accountId, routeId: reference.routeId,
        ...(request.operation === 'webhook.enroll' ? { revision: reference.endpointRevision } : {}),
        enabled: true, revokedAt: null, releasedAt: null, routingKind: 'accountEndpoint',
        route: { verifierKind: 'github_hmac_sha256_v1', enabled: true, revokedAt: null },
    } as const;
    const active = request.operation !== 'webhook.withdraw';
    if (active && !await db.pluginWebhookEndpoint.findFirst({ where: endpoint, select: { id: true } })) return brokerUnavailable();

    const result = await submitPrivateBrokerRequest(PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1, signed,
        PrivateWebhookCredentialResultV1Schema, signal);
    if (!result.ok) return result;

    const committed = await inTx(async tx => {
        const route = await tx.pluginWebhookRoute.findUnique({ where: { id: reference.routeId },
            select: { privateBrokerCredential: true } });
        if (!route) return !active;
        const previous = StoredPrivateWebhookBindingV1Schema.safeParse(route.privateBrokerCredential);
        const prior = previous.data?.reference;
        const sameBinding = prior !== undefined
            && createCanonicalJsonSigningInput(prior) === createCanonicalJsonSigningInput(reference);
        if (request.operation === 'webhook.withdraw') {
            // Withdrawal belongs to the Broker even after Home retires or re-enrolls the endpoint.
            if (!previous.data?.active || !sameBinding) return true;
        } else {
            if (previous.data?.active && sameBinding) return true;
            if (request.operation === 'webhook.enroll') {
                if (previous.data?.active || prior?.resourceId === reference.resourceId
                    || (!previous.success && route.privateBrokerCredential !== null)) return false;
            } else {
                if (!previous.data?.active || !prior || reference.resourceRevision !== prior.resourceRevision + 1
                    || createCanonicalJsonSigningInput({ ...prior, resourceRevision: reference.resourceRevision })
                        !== createCanonicalJsonSigningInput(reference)) return false;
            }
            // Serialize credential changes with endpoint retirement and active-route changes.
            const current = await tx.pluginWebhookEndpoint.updateMany({ where: endpoint, data: { providerConfirmedAt: null } });
            if (current.count !== 1) return false;
        }
        await tx.pluginWebhookRoute.update({ where: { id: reference.routeId }, data: {
            privateBrokerCredential: { reference, active }, currentCredentialId: null, previousCredentialId: null,
        } });
        await tx.pluginWebhookCredential.deleteMany({ where: { routeId: reference.routeId } });
        await markPluginWebhookRouteAccountsChangedInTxV1(tx, reference.routeId);
        return true;
    }, { isolationLevel: 'Serializable' });
    return committed ? result : brokerUnavailable();
}
