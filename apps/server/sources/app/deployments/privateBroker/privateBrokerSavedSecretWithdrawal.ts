import type { FastifyReply, FastifyRequest } from 'fastify';
import { BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1, type BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { readBrokerSavedSecretWithdrawalV1 } from '@happier-dev/protocol/broker/brokerSavedSecretWithdrawalV1';
import { DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';

import { admitBrokerPress } from './privateBrokerJobs';
import type { connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerUnavailable } from './runPrivateBrokerOperation';

export function createPrivateBrokerSavedSecretWithdrawal(store: Awaited<ReturnType<typeof connectPrivateBrokerStore>>,
    settings: Readonly<{ brokerId: string; proofLifetimeMs: number; restoredAt?: number;
        authenticatedHome(request: FastifyRequest): string | undefined;
    }>,
) {
    return (job: BrokerJobV1, request: FastifyRequest, reply: FastifyReply) => {
        const withdrawal = readBrokerSavedSecretWithdrawalV1(job);
        return withdrawal ? withdraw(job, request, reply, withdrawal.replacementEntryDigest) : undefined;
    };

    async function withdraw(job: BrokerJobV1, request: FastifyRequest, reply: FastifyReply, replacementEntryDigest?: string) {
        const { entries, expiresAt } = job.press.request;
        if (entries.length !== 1) return reply.code(403).send(brokerUnavailable());
        // A retained withdrawal authorizes only the same irreversibly withdrawn digest.
        // Awaiting Home approval can outlast the ordinary press window.
        const admission = await admitBrokerPress({
            job, store, settings, authenticatedHome: settings.authenticatedHome(request), allowWithdrawn: true,
            operation: { actionId: DEPLOYMENT_BROKER_CREDENTIAL_WITHDRAW_ACTION_ID_V1 },
            ...(Date.now() >= expiresAt ? { verificationTime: expiresAt - 1 } : {}),
        });
        if (!admission.ok) return reply.code(403).send(admission);
        const [entry] = admission.entries;
        if (!entry || !entry.scope.accountId || entry.scope.authenticationModeId !== BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1
            || !('savedSecret' in entry.scope.ref)) return reply.code(403).send(brokerUnavailable());

        const entryDigest = entry.entry_digest;
        if (!entry.withdrawn || replacementEntryDigest) {
            if (!await store.withdrawEntry({ ...entry.scope, accountId: entry.scope.accountId, entryDigest }, replacementEntryDigest)) {
                return reply.code(409).send(brokerUnavailable());
            }
        }
        return { ok: true, result: { entryDigest } };
    }
}
