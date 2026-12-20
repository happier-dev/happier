import type { AccountErasureExternalStepV1, HomeAccountDeleteResultV1 } from '@happier-dev/protocol/home/governance';
import { t } from '@/text';

const stepLabel = {
    billing: 'settingsAccount.accountErasureExternalStepBilling',
    backup_vault: 'settingsAccount.accountErasureExternalStepBackupVault',
    hosted_analytics: 'settingsAccount.accountErasureExternalStepHostedAnalytics',
    cloud_machines: 'settingsAccount.accountErasureExternalStepCloudMachines',
    private_repair: 'settingsAccount.accountErasureExternalStepPrivateRepair',
    deployment_access: 'settingsAccount.accountErasureExternalStepDeploymentAccess',
} as const satisfies Record<AccountErasureExternalStepV1, string>;

export function presentAccountErasureWarning(erasure: HomeAccountDeleteResultV1): string | undefined {
    const machines = erasure.unconfirmedMachines?.map(({ managedId, name, provider, providerName }) => {
        const label = name ?? managedId;
        const providerLabel = providerName ?? provider?.pluginId;
        return providerLabel ? t('settingsAccount.accountErasureMachineAtProvider', { machine: label, provider: providerLabel }) : label;
    }).join(', ');
    if (erasure.status === 'disabled_pending_completion') {
        return machines ? t('settingsAccount.accountErasureUnconfirmedCloud', { machines }) : undefined;
    }
    const warnings: string[] = [];
    if (erasure.unconfirmedExternalSteps.length) {
        warnings.push(t('settingsAccount.accountErasureRetryingExternalSteps', {
            steps: erasure.unconfirmedExternalSteps.map(step => t(stepLabel[step])).join(', '),
        }));
    }
    if (machines) warnings.push(t('settingsAccount.accountErasureForeignCloudStillRunning', { machines }));
    return warnings.length ? warnings.join('\n\n') : undefined;
}
