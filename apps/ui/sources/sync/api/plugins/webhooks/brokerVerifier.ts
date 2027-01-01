import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BrokerEntrySuccessV1Schema } from '@happier-dev/protocol/broker/brokerEntryV1';
import { BrokerEntryReplacementDetailsV1Schema, HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import type { PluginWebhookSignedVerifierKindV1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { BROKER_WEBHOOK_VERIFIER_AUTHENTICATION_MODE_V1, encodeWebhookSigningSecretV1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';

import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';
import {
    prepareInstalledBrokerEntry, prepareInstalledBrokerWithdrawal, verifyInstalledBrokerWithdrawalReceipt,
    type InstalledBrokerJobAuthority, type SelectedBrokerEntry,
} from '@/sync/ops/actions/actionAccountAutomationArming';

type BrokerVerifierAccount = Readonly<{
    authority: () => Promise<InstalledBrokerJobAuthority>;
    pin: Readonly<{ brokerId: string; wrappingKey: Readonly<{ keyId: string; publicKey: string }>; proofLifetimeMs: number }>;
    post: (path: string, value: unknown) => Promise<unknown>;
    readCurrentVerifier?: () => Promise<Readonly<{ entryDigest?: string; revision: number }> | null>;
    reconcileWebhookEndpoint?: (webhookEndpointId: string) => Promise<void>;
}>;

function brokerVerifierFailure(errorCode: 'broker_signer_unavailable' | 'broker_operation_outcome_uncertain' | 'idempotency_conflict'): never {
    throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode });
}

export async function enrollInstalledBrokerWebhookVerifier(account: Omit<BrokerVerifierAccount, 'pin'> & {
    pin: Pick<BrokerVerifierAccount['pin'], 'brokerId' | 'wrappingKey'>;
}, target: Readonly<{
    routeId: string;
    webhookEndpointId: string;
    revision: number;
    contribution: PluginContributionIdentityV1;
    kind: PluginWebhookSignedVerifierKindV1;
    replaces?: SelectedBrokerEntry;
    signingSecret?: string;
    repositoryOrigin?: string;
    homeToken?: true;
}>) {
    const authority = await account.authority();
    const signingSecret = target.signingSecret ?? encodeWebhookSigningSecretV1(target.kind, getRandomBytes(32));
    const endpointRevision = target.revision + (target.replaces ? 1 : 0);
    const previous = target.replaces;
    const prepare = async (replaces?: string, homeEntryDigest?: string) => {
        if (!authority.isCurrent()) return brokerVerifierFailure('broker_signer_unavailable');
        const prepared = await prepareInstalledBrokerEntry(authority, {
            brokerId: account.pin.brokerId, wrappingKey: account.pin.wrappingKey, secret: target.homeToken ? { homeToken: true } : { signingSecret },
            renews: Boolean(previous),
            entry: {
                entryId: randomUUID(), entryVersion: 1, authenticationModeId: BROKER_WEBHOOK_VERIFIER_AUTHENTICATION_MODE_V1,
                ref: { service: target.contribution, accountId: target.webhookEndpointId }, destination: null,
                ...(replaces ? { replaces } : {}),
                settings: { webhookVerifier: { routeId: target.routeId, endpointId: target.webhookEndpointId,
                    endpointRevision, kind: target.kind, ...(homeEntryDigest ? { homeEntryDigest } : {}),
                    ...(target.repositoryOrigin ? { repositoryOrigin: target.repositoryOrigin } : {}),
                    ...(target.homeToken ? { homeToken: true } : {}) } },
            },
        });
        if (!prepared) return brokerVerifierFailure('broker_signer_unavailable');
        return prepared;
    };
    const post = async (prepared: Awaited<ReturnType<typeof prepare>>) => {
        const result = BrokerEntrySuccessV1Schema.safeParse(await account.post(HOME_BROKER_ENTRIES_PATH_V1, prepared.enrollment));
        if (!result.success || result.data.entryDigest !== prepared.entryDigest || !authority.isCurrent()) {
            return brokerVerifierFailure('broker_operation_outcome_uncertain');
        }
        return prepared;
    };
    let accepted: Awaited<ReturnType<typeof prepare>>;
    try {
        accepted = await post(await prepare(previous?.entryDigest));
    } catch (error) {
        const refusal = parseActionExecuteFailure(error);
        const successor = BrokerEntryReplacementDetailsV1Schema.safeParse(refusal?.details);
        if (!previous || !account.readCurrentVerifier || refusal?.errorCode !== 'broker_credential_withdrawn'
            || !successor.success || successor.data.entryDigest === previous.entryDigest) throw error;
        const current = await account.readCurrentVerifier();
        if (current?.entryDigest !== previous.entryDigest || current.revision !== target.revision) {
            return brokerVerifierFailure('idempotency_conflict');
        }
        accepted = await post(await prepare(successor.data.entryDigest, previous.entryDigest));
    }
    const installed = { signingSecret, endpointRevision, entryDigest: accepted.entryDigest, signedEntry: accepted.signedEntry };
    if (!target.replaces && account.reconcileWebhookEndpoint) {
        try {
            await account.reconcileWebhookEndpoint(target.webhookEndpointId);
        } catch (cause) {
            return { ...installed, armingFailure: { cause } };
        }
    }
    return installed;
}

/** The prepared call answers false when the Broker holds the entry under a key that this device doesn't have. */
export async function prepareInstalledBrokerWebhookVerifierWithdrawal(account: BrokerVerifierAccount, entry: SelectedBrokerEntry) {
    const authority = await account.authority();
    const withdrawal = await prepareInstalledBrokerWithdrawal(authority, {
        ...account.pin, entry,
    });
    if (!withdrawal) return null;
    return async (): Promise<boolean> => {
        if (!authority.isCurrent()) return brokerVerifierFailure('broker_signer_unavailable');
        let receipt: unknown;
        try {
            receipt = await account.post(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawal);
        } catch (error) {
            if (parseActionExecuteFailure(error)?.errorCode === 'broker_signer_unavailable') return false;
            throw error;
        }
        if (!await verifyInstalledBrokerWithdrawalReceipt(authority, withdrawal, receipt)) {
            return brokerVerifierFailure('broker_operation_outcome_uncertain');
        }
        return true;
    };
}

export async function withdrawInstalledBrokerWebhookVerifier(account: BrokerVerifierAccount, entry: SelectedBrokerEntry) {
    const withdraw = await prepareInstalledBrokerWebhookVerifierWithdrawal(account, entry);
    if (!await withdraw?.()) return brokerVerifierFailure('broker_signer_unavailable');
}
