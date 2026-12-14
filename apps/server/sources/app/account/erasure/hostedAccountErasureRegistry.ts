import { eraseBackupVaultForAccount } from '@/app/backupVault/lifecycle';
import { cancelPolarAccountSubscriptionsForErasure } from '@/app/billing/accountPlanSubscription';
import { createPolarClient, readPolarConfig } from '@/app/billing/polarClient';
import { eraseHostedMachinesForAccount } from '@/app/machines/managed/hostedMachineCleanup';
import { withdrawPrivateRepairBrokerAccount } from '@/app/machines/privateRepairBrokerHome';
import { eraseHostedAnalyticsForEnvironments, type HostedAnalyticsEnvironmentScope } from '@/app/deployments/hostedAnalyticsService';
import { warn } from '@/utils/logging/log';

type HostedAccountErasure = Readonly<{
    accountId: string;
    retiringEnvironments: readonly HostedAnalyticsEnvironmentScope[];
    env: NodeJS.ProcessEnv;
}>;

/** External stores finish against the admitted Account before its database records are removed. */
const hostedAccountErasureParticipants = {
    polar: async ({ accountId, env }: HostedAccountErasure) => {
        const config = readPolarConfig(env);
        if (config) await cancelPolarAccountSubscriptionsForErasure(createPolarClient(config), accountId);
        return true;
    },
    backupVault: ({ accountId, env }: HostedAccountErasure) => eraseBackupVaultForAccount(accountId, env),
    privateRepair: ({ accountId, env }: HostedAccountErasure) => withdrawPrivateRepairBrokerAccount(accountId, env),
    managedMachines: ({ accountId, env }: HostedAccountErasure) => eraseHostedMachinesForAccount(accountId, env),
    hostedAnalytics: ({ retiringEnvironments, env }: HostedAccountErasure) => eraseHostedAnalyticsForEnvironments(retiringEnvironments, env),
} satisfies Record<string, (erasure: HostedAccountErasure) => Promise<boolean>>;

export async function finishHostedAccountErasure(input: HostedAccountErasure): Promise<boolean> {
    for (const [participant, erase] of Object.entries(hostedAccountErasureParticipants)) {
        try {
            if (await erase(input)) continue;
        } catch {
            // The retirement marker retries the same admitted Account on a later pass.
        }
        warn({ module: 'account-erasure', participant }, 'Hosted Account erasure remains pending');
        return false;
    }
    return true;
}
