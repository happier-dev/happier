import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BrokerEntrySuccessV1Schema } from '@happier-dev/protocol/broker/brokerEntryV1';
import { HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import type { PluginWebhookSignedVerifierKindV1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { BROKER_WEBHOOK_VERIFIER_AUTHENTICATION_MODE_V1, encodeWebhookSigningSecretV1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';
import {
    prepareInstalledBrokerEntry, prepareInstalledBrokerWithdrawal, type InstalledBrokerJobAuthority, type SelectedBrokerEntry,
} from '@/sync/ops/actions/actionAccountAutomationArming';

type BrokerVerifierAccount = Readonly<{
    authority: () => Promise<InstalledBrokerJobAuthority>;
    pin: Readonly<{ brokerId: string; wrappingKey: Readonly<{ keyId: string; publicKey: string }>; proofLifetimeMs: number }>;
    post: (path: string, value: unknown) => Promise<unknown>;
    reconcileWebhookEndpoint?: (webhookEndpointId: string) => Promise<void>;
}>;

function brokerVerifierFailure(errorCode: 'broker_signer_unavailable' | 'broker_operation_outcome_uncertain'): never {
    throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode });
}

export async function enrollInstalledBrokerWebhookVerifier(account: BrokerVerifierAccount, target: Readonly<{
    routeId: string;
    webhookEndpointId: string;
    revision: number;
    contribution: PluginContributionIdentityV1;
    kind: PluginWebhookSignedVerifierKindV1;
    replaces?: SelectedBrokerEntry;
}>) {
    const authority = await account.authority();
    const signingSecret = encodeWebhookSigningSecretV1(target.kind, getRandomBytes(32));
    const endpointRevision = target.revision + (target.replaces ? 1 : 0);
    const prepared = await prepareInstalledBrokerEntry(authority, {
        brokerId: account.pin.brokerId, wrappingKey: account.pin.wrappingKey, secret: { signingSecret },
        entry: {
            entryId: randomUUID(), entryVersion: 1, authenticationModeId: BROKER_WEBHOOK_VERIFIER_AUTHENTICATION_MODE_V1,
            ref: { service: target.contribution, accountId: target.webhookEndpointId }, destination: null,
            ...(target.replaces ? { replaces: target.replaces.entryDigest } : {}),
            settings: { webhookVerifier: { routeId: target.routeId, endpointId: target.webhookEndpointId,
                endpointRevision, kind: target.kind } },
        },
    });
    if (!prepared || (target.replaces && prepared.signedEntry.entry.ownerSigningPublicKey !==
        target.replaces.signedEntry.entry.ownerSigningPublicKey)) return brokerVerifierFailure('broker_signer_unavailable');
    const result = BrokerEntrySuccessV1Schema.safeParse(await account.post(HOME_BROKER_ENTRIES_PATH_V1, prepared.enrollment));
    if (!result.success || result.data.entryDigest !== prepared.entryDigest || !authority.isCurrent()) {
        return brokerVerifierFailure('broker_operation_outcome_uncertain');
    }
    const installed = { signingSecret, endpointRevision, entryDigest: prepared.entryDigest, signedEntry: prepared.signedEntry };
    if (!target.replaces && account.reconcileWebhookEndpoint) {
        try {
            await account.reconcileWebhookEndpoint(target.webhookEndpointId);
        } catch (cause) {
            return { ...installed, armingFailure: { cause } };
        }
    }
    return installed;
}

export async function prepareInstalledBrokerWebhookVerifierWithdrawal(account: BrokerVerifierAccount, entry: SelectedBrokerEntry) {
    const authority = await account.authority();
    const withdrawal = await prepareInstalledBrokerWithdrawal(authority, {
        brokerId: account.pin.brokerId, proofLifetimeMs: account.pin.proofLifetimeMs, entry,
    });
    if (!withdrawal) return null;
    return async () => {
        if (!authority.isCurrent()) return brokerVerifierFailure('broker_signer_unavailable');
        const result = BrokerEntrySuccessV1Schema.safeParse(await account.post(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawal));
        if (!result.success || result.data.entryDigest !== entry.entryDigest) {
            return brokerVerifierFailure('broker_operation_outcome_uncertain');
        }
    };
}

export async function withdrawInstalledBrokerWebhookVerifier(account: BrokerVerifierAccount, entry: SelectedBrokerEntry) {
    const withdraw = await prepareInstalledBrokerWebhookVerifierWithdrawal(account, entry);
    if (!withdraw) return brokerVerifierFailure('broker_signer_unavailable');
    await withdraw();
}
