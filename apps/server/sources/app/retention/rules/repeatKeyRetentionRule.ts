import { GROWTH_MEDIA_GRANT_KEY_PREFIX } from '@/app/growth/growthMediaGrantKey';
import type { RetentionRule } from '@/app/retention/runtime/retentionRuleRegistry';
import { createDeleteManyRetentionRule } from './createDeleteManyRetentionRule';

export function createRepeatKeyRetentionRule(): RetentionRule {
    const options = {
        id: 'repeatKeys',
        modelName: 'repeatKey',
        primaryField: 'key',
        cutoffField: 'expiresAt',
        intrinsicExpiry: true,
    } as const;
    const allRepeatKeys = createDeleteManyRetentionRule(options);
    const growthMediaGrants = createDeleteManyRetentionRule({
        ...options,
        extraWhere: () => ({ AND: [{ key: { startsWith: GROWTH_MEDIA_GRANT_KEY_PREFIX } }] }),
    });

    return {
        id: allRepeatKeys.id,
        run: (input) => {
            // Scheduled policy previews still enforce expiry of sealed media keys.
            if (input.scheduled && input.dryRun) return growthMediaGrants.run({ ...input, dryRun: false });
            return allRepeatKeys.run(input);
        },
    };
}
