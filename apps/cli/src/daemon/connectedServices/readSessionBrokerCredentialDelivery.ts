import type { BrokerConnectedAccountCredentialDelivery } from '@happier-dev/cli-common/connectedAccounts';
import type { RequesterWorkAttributionV1 } from '@/daemon/lifecycle/requesterWorkAttribution';

export function readSessionBrokerCredentialDelivery(
    sessionId: string,
    facts: Readonly<{
        delivery?: BrokerConnectedAccountCredentialDelivery;
        requesterWorkAttributionV1?: Pick<RequesterWorkAttributionV1, 'accountId'>;
    }>,
): BrokerConnectedAccountCredentialDelivery {
    return facts.delivery
        ? { ...facts.delivery, sessionId }
        : { requesterAccountId: facts.requesterWorkAttributionV1?.accountId ?? null, sessionId };
}
