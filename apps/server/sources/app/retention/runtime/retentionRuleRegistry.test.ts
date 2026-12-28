import { describe, expect, it } from 'vitest';

import { readRetentionDomainDefinitions } from '@/app/retention/config/retentionDomains';

import { createRetentionRuleRegistry } from './retentionRuleRegistry';

describe('retention/createRetentionRuleRegistry', () => {
    it('registers one rule per supported v1 retention domain, then expiry and maintenance passes', () => {
        const registry = createRetentionRuleRegistry();

        expect(registry.map((rule) => rule.id)).toEqual([
            'sessions',
            'sessionSidechainMessages',
            'toolOutputs',
            'accountChanges',
            'usageEvents',
            'providerAccountUsageHistory',
            'voiceSessionLeases',
            'userFeedItems',
            'publicShareAccessLogs',
            'terminalAuthRequests',
            'accountAuthRequests',
            'authPairingSessions',
            'repeatKeys',
            'globalLocks',
            'automationRuns',
            'automationRunEvents',
            'homeAdministrationEvents',
            'reviews',
            'automationWorkerClaimReceiptExpiry',
            'accountLiveActivityTargetExpiry',
            'pluginWebhookClaimRecovery',
            'pluginWebhookDeliveryAging',
            'pluginWebhookCredentialRetirement',
            'pluginWebhookDeliveryPurge',
            'sep3415WebhookSubscriptionRenewal',
            'sessionSubagentCustodyReceiptExpiry',
            'keyChallengeV2Expiry',
            'hostedSandboxLeaseExpiry',
            'deletedPetAssets',
        ]);
    });

    it('returns an immutable registry', () => {
        const registry = createRetentionRuleRegistry();

        expect(Object.isFrozen(registry)).toBe(true);
    });

    it('owns the domains whose lifecycle remains active without operator retention', () => {
        expect(readRetentionDomainDefinitions()
            .filter((definition) => definition.runsWhenGlobalPolicyIsDisabled)
            .map((definition) => definition.id))
            .toEqual([
                'publicShareAccessLogs',
                'authPairingSessions',
                'repeatKeys',
                'automationRuns',
            ]);
    });
});
