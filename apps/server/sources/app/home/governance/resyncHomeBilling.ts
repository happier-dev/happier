import type { HomeBillingQueueResyncResultV1, HomeBillingResyncResultV1 } from '@happier-dev/protocol/home/governance';

import { readBillingQueueIssueFactsInTx } from '@/app/billing/billingQueueFacts';
import { createPolarClient, PolarRequestError } from '@/app/billing/polarClient';
import { BILLING_RECONCILE_PAGE_SIZE } from '@/app/billing/providerPlanCandidates';
import { readBillingConfig } from '@/app/billing/readBillingConfig';
import { reconcileBillingForRef } from '@/app/billing/reconcileBilling';
import { createRevenueCatClient, RevenueCatRequestError } from '@/app/billing/revenueCatClient';
import { recordHomeAdministrationEventInTx, recordHomeAdministrationEventsBatchInTx,
    type HomeAdministrationEventRecordInput } from '@/app/home/audit/homeAdministrationEvents';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { log } from '@/utils/logging/log';

import { authorizeHomeGovernanceMutationInTx } from './homeCapabilities';
import { authorizeHomeBillingPersonInTx, type HomeGovernanceResult } from './homeGovernanceService';

function readResyncProviders(env: NodeJS.ProcessEnv) {
    const config = readBillingConfig(env);
    return {
        env,
        polar: config.polar ? createPolarClient(config.polar) : null,
        revenueCat: config.revenueCat ? createRevenueCatClient(config.revenueCat.secret) : null,
    };
}

async function resyncAccountBilling(accountId: string, providers: ReturnType<typeof readResyncProviders>) {
    try {
        return { status: 'ok', ...await reconcileBillingForRef(accountId, providers) } as const;
    } catch (error) {
        if (error instanceof PolarRequestError || error instanceof RevenueCatRequestError) return { status: 'failed' } as const;
        throw error;
    }
}

function resyncEvent(actorAccountId: string, accountId: string, changed: boolean): HomeAdministrationEventRecordInput {
    return {
        actor: { kind: 'account', accountId: actorAccountId },
        target: { kind: 'account', id: accountId },
        detail: { action: 'billing.resync', summary: { changed } },
    };
}

async function writeResyncAuditPage(events: readonly HomeAdministrationEventRecordInput[]): Promise<void> {
    if (events.length === 0) return;
    await inTx(tx => recordHomeAdministrationEventsBatchInTx(tx, events));
}

export async function resyncHomeBilling(input: Readonly<{
    actorAccountId: string;
    env: NodeJS.ProcessEnv;
} & ({ accountId: string } | { queue: true })>): Promise<HomeGovernanceResult<HomeBillingResyncResultV1 | HomeBillingQueueResyncResultV1>> {
    const authorized = 'accountId' in input
        ? await inReadSnapshot(tx => authorizeHomeBillingPersonInTx(tx, input))
        : await inReadSnapshot(tx => authorizeHomeGovernanceMutationInTx(tx, {
            actorAccountId: input.actorAccountId, request: { operation: 'manage_home_settings' },
        }));
    if (authorized.status === 'rejected') return authorized;
    const providers = readResyncProviders(input.env);
    if (!providers.polar && !providers.revenueCat) {
        return { status: 'rejected', code: 'home_billing_provider_unavailable' };
    }

    if (authorized.status === 'ok') {
        const { accountId } = authorized.result;
        const result = await resyncAccountBilling(accountId, providers);
        if (result.status === 'failed') return { status: 'rejected', code: 'home_billing_provider_unavailable' };
        await inTx(tx => recordHomeAdministrationEventInTx(tx, resyncEvent(input.actorAccountId, accountId, result.changed)));
        return { status: 'ok', result: { changed: result.changed } };
    }

    const summary: HomeBillingQueueResyncResultV1 = { attempted: 0, changed: 0, failed: 0, recoveryNeeded: 0 };
    let afterAccountId: string | undefined;
    do {
        const page = await inReadSnapshot(tx => readBillingQueueIssueFactsInTx(tx, {
            selection: 'resyncable', take: BILLING_RECONCILE_PAGE_SIZE, afterAccountId,
        }));
        const events: HomeAdministrationEventRecordInput[] = [];
        try {
            for (const { accountId } of page) {
                const result = await resyncAccountBilling(accountId, providers);
                summary.attempted++;
                if (result.status === 'failed') {
                    summary.failed++;
                    continue;
                }
                events.push(resyncEvent(input.actorAccountId, accountId, result.changed));
                if (result.changed) summary.changed++;
                if (result.providerRecoveryNeeded) summary.recoveryNeeded++;
            }
        } catch (error) {
            await writeResyncAuditPage(events).catch(auditError => {
                log({ module: 'billing', level: 'error', err: auditError }, 'Failed to audit completed Home Billing resyncs');
            });
            throw error;
        }
        await writeResyncAuditPage(events);
        afterAccountId = page.length === BILLING_RECONCILE_PAGE_SIZE ? page.at(-1)?.accountId : undefined;
    } while (afterAccountId !== undefined);
    return { status: 'ok', result: summary };
}
