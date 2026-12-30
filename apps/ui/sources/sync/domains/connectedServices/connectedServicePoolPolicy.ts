import type { ConnectedServiceAuthGroupPolicyV2 } from '@happier-dev/protocol/connect/connected-service-schemas';
import { t } from '@/text';

/** Shared copy for pool details and collection summaries; selection remains daemon-owned. */
export function getPoolStrategyPresentation(strategy: ConnectedServiceAuthGroupPolicyV2['strategy']) {
    switch (strategy) {
        case 'expiry_first': return {
            label: t('connectedServicesPool.strategyExpiryFirst'),
            description: t('connectedServicesPool.strategyExpiryFirstDescription'),
            lead: t('connectedServicesPool.leadExpiryFirst'),
            summary: t('connectedServicesPool.strategyExpiryFirst'),
        };
        case 'least_limited': return {
            label: t('connectedServicesPool.strategyLeastLimited'),
            description: t('connectedServicesPool.strategyLeastLimitedDescription'),
            lead: t('connectedServicesPool.leadLeastLimited'),
            summary: t('connectedServicesSettings.poolRuleMostLeft'),
        };
        case 'priority': return {
            label: t('connectedServicesPool.strategyInOrder'),
            description: t('connectedServicesPool.strategyInOrderDescription'),
            lead: t('connectedServicesPool.leadInOrder'),
            summary: t('connectedServicesSettings.poolRuleInOrder'),
        };
        case 'manual': return {
            label: t('connectedServicesPool.strategyManual'),
            description: t('connectedServicesPool.strategyManualDescription'),
            lead: null,
            summary: t('connectedServicesSettings.poolRuleManual'),
        };
    }
}

export function resolveRecoveryModeLabel(mode: ConnectedServiceAuthGroupPolicyV2['recoveryMode']): string {
    if (mode === 'off') return t('connectedServices.detail.groupDetail.recoveryModeOffSubtitle');
    if (mode === 'wait_until_reset') return t('connectedServices.detail.groupDetail.recoveryModeWaitUntilResetSubtitle');
    if (mode === 'switch_then_resume') return t('connectedServices.detail.groupDetail.recoveryModeSwitchThenResumeSubtitle');
    return t('connectedServices.detail.groupDetail.recoveryModeSwitchOrWaitSubtitle');
}

/** Describes recovery after the active account runs out. The daemon selects the next member. */
export function describePoolNextMove(policy: ConnectedServiceAuthGroupPolicyV2, account: string): string {
    if (policy.recoveryMode === 'off' || policy.recoveryMode === 'wait_until_reset') {
        return resolveRecoveryModeLabel(policy.recoveryMode);
    }
    if (policy.strategy === 'manual') return t('connectedServicesPool.manualStays', { name: account });
    const lead = getPoolStrategyPresentation(policy.strategy).lead;
    const recovery = policy.autoSwitch && policy.switchOn.usageLimit
        ? t('connectedServicesPool.fallbackDescription')
        : t('connectedServicesPool.fallbackOff', { name: account });
    return lead ? lead + ' ' + recovery : recovery;
}
