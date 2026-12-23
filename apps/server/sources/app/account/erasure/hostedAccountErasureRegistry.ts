import { z } from 'zod';
import { readServerConfigRaw } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { AccountErasureExternalStepV1Schema, type AccountErasureExternalStepV1 } from '@happier-dev/protocol/home/governance';
import { PrivateProvisionBrokerLifecycleRequestV1Schema, type PrivateProvisionBrokerLifecycleRequestV1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';

import { eraseBackupVaultForAccount } from '@/app/backupVault/lifecycle';
import { cancelPolarAccountSubscriptionsForErasure } from '@/app/billing/accountPlanSubscription';
import { BILLING_SERVER_CONFIG } from '@/app/billing/billingServerConfig';
import { createPolarClient, readPolarConfig } from '@/app/billing/polarClient';
import { submitPrivateProvisionLifecycleRequest } from '@/app/machines/managed/readPrivateProvisionBrokerReceipt';
import { withdrawPrivateRepairBrokerAccount } from '@/app/machines/privateRepairBrokerHome';
import { closeDeploymentBrokerAccount } from '@/app/deployments/privateBroker/deploymentBrokerGrantClose';
import { inTx } from '@/storage/inTx';
import { warn } from '@/utils/logging/log';

const outsideErasureSchema = z.strictObject({
    phase: z.literal('outside'),
    pending: z.array(z.enum(AccountErasureExternalStepV1Schema.options.filter(step => step !== 'hosted_analytics'))),
    brokerOperations: z.array(PrivateProvisionBrokerLifecycleRequestV1Schema),
});

type OutsideErasure = z.infer<typeof outsideErasureSchema>;
type Marker = Readonly<{ key: string; value: string }>;
type HostedAccountErasure = Readonly<{ accountId: string; env: NodeJS.ProcessEnv }>;
type OutsideStep = OutsideErasure['pending'][number];
type ServiceStep = Exclude<OutsideStep, 'cloud_machines'>;

const participants = {
    billing: async ({ accountId, env }: HostedAccountErasure) => {
        const config = readPolarConfig(env);
        if (!config) return false;
        await cancelPolarAccountSubscriptionsForErasure(createPolarClient(config), accountId);
        return true;
    },
    backup_vault: ({ accountId, env }: HostedAccountErasure) => eraseBackupVaultForAccount(accountId, env),
    private_repair: ({ accountId, env }: HostedAccountErasure) => withdrawPrivateRepairBrokerAccount(accountId, env),
    deployment_access: ({ accountId, env }: HostedAccountErasure) => closeDeploymentBrokerAccount(accountId, env),
} satisfies Record<ServiceStep, (erasure: HostedAccountErasure) => Promise<boolean>>;

const outsideServices = ['billing', 'backup_vault', 'private_repair', 'deployment_access'] as const satisfies readonly ServiceStep[];

function outsideErasureServiceRemoved(step: OutsideStep, env: NodeJS.ProcessEnv): boolean {
    switch (step) {
        case 'billing':
            return !readServerConfigRaw(env, BILLING_SERVER_CONFIG.POLAR_ACCESS_TOKEN)
                && !readServerConfigRaw(env, BILLING_SERVER_CONFIG.POLAR_WEBHOOK_SECRET)
                && !readServerConfigRaw(env, BILLING_SERVER_CONFIG.POLAR_SERVER);
        case 'backup_vault':
            return !env.HAPPIER_BACKUP_VAULT__B2?.trim() && !env.HAPPIER_BACKUP_VAULT__CONFIG?.trim();
        case 'private_repair':
            return !env.HAPPIER_PRIVATE_REPAIR_BROKER_RELAY_TOKEN?.trim();
        case 'cloud_machines':
        case 'deployment_access':
            return !env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN?.trim() && !env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN?.trim();
    }
}

export function makeInitialOutsideAccountErasure(
    brokerOperations: PrivateProvisionBrokerLifecycleRequestV1[], env: NodeJS.ProcessEnv,
): OutsideErasure {
    const pending: OutsideStep[] = outsideServices.filter(step =>
        step === 'backup_vault' || !outsideErasureServiceRemoved(step, env));
    // Existing operation references still need an unconfirmed notice if the destination was removed.
    if (brokerOperations.length) pending.push('cloud_machines');
    return { phase: 'outside', pending, brokerOperations };
}

export function readOutsideAccountErasure(value: string): OutsideErasure | null {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== 'object' || parsed === null || !('phase' in parsed)) return null;
    return outsideErasureSchema.parse(parsed);
}

/** Retry each unfinished outside effect independently against its existing authority. */
export async function finishHostedAccountErasure(input: HostedAccountErasure, marker: Marker, outside: OutsideErasure) {
    const pending: OutsideStep[] = [];
    const unconfirmed: AccountErasureExternalStepV1[] = [];
    let brokerOperations = outside.brokerOperations;
    for (const step of outside.pending) {
        const removed = outsideErasureServiceRemoved(step, input.env);
        if (step === 'cloud_machines') {
            if (removed) {
                unconfirmed.push(step);
                brokerOperations = [];
                continue;
            }
            const signal = new AbortController().signal;
            const remaining: PrivateProvisionBrokerLifecycleRequestV1[] = [];
            for (const operation of brokerOperations) {
                try {
                    const result = await submitPrivateProvisionLifecycleRequest(
                        { ...operation, erasureAccountId: input.accountId }, signal, input.env,
                    );
                    if (result.state === 'cleaned') continue;
                } catch {
                    // The Broker retains authority for this exact occurrence.
                }
                remaining.push(operation);
            }
            brokerOperations = remaining;
            if (remaining.length === 0) continue;
        } else {
            try {
                if ((step === 'backup_vault' || !removed) && await participants[step](input)) continue;
            } catch {
                // A failed outside participant leaves its own step pending while configured.
            }
        }
        if (!removed) pending.push(step);
        unconfirmed.push(step);
    }
    for (const step of unconfirmed) {
        warn({ module: 'account-erasure', participant: step }, 'Outside Account erasure remains unconfirmed');
    }
    try {
        await inTx(async tx => {
            if (pending.length === 0) {
                await tx.simpleCache.deleteMany({ where: marker });
            } else {
                await tx.simpleCache.updateMany({ where: marker,
                    data: { value: JSON.stringify({ phase: 'outside', pending, brokerOperations } satisfies OutsideErasure) } });
            }
        });
    } catch {
        // The committed marker remains retryable. Keep the physical purging result.
        warn({ module: 'account-erasure' }, 'Outside Account erasure progress could not be recorded');
    }
    return unconfirmed;
}
