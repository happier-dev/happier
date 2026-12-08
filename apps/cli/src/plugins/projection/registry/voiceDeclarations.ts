import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { createRecipientContractDigestV1 } from '@happier-dev/protocol/plugins/recipientContractV1';
import type { VoiceProviderContribution } from '@happier-dev/protocol';

import { definePluginProjectionFamilyV2 } from '@/plugins/projection/families';
import {
    createVoiceProviderRecipientContract,
} from '@/plugins/voiceProviderRecipientContract';

export const voiceProviderProjectionFamily = definePluginProjectionFamilyV2({
    family: 'voiceProviders',
    project: ({ registry }) => ({
        family: 'voiceProviders',
        entriesById: Object.freeze(Object.fromEntries((registry.voiceProviders ?? []).map((entry) => {
            const contributionKey = buildQualifiedPluginContributionKey(entry.identity);
            const definition = entry.definition as VoiceProviderContribution;
            const recipientContract = createVoiceProviderRecipientContract({
                ...entry,
                definition,
            });
            return [contributionKey, Object.freeze({
                id: contributionKey,
                pluginId: entry.pluginId,
                contributionKey,
                definition,
                ...(recipientContract
                    ? {
                        recipientContract,
                        recipientContractDigest: createRecipientContractDigestV1(recipientContract),
                    }
                    : {}),
            })];
        }))),
    }),
});
