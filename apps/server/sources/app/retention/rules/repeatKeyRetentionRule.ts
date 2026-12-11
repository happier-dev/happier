import type { RetentionRule } from '@/app/retention/runtime/retentionRuleRegistry';
import { createDeleteManyRetentionRule } from './createDeleteManyRetentionRule';

export function createRepeatKeyRetentionRule(): RetentionRule {
    // The sweep supplies process time. Creators using transaction database time may
    // still consider a key live if the sweep host's clock is ahead of the database.
    return createDeleteManyRetentionRule({
        id: 'repeatKeys',
        modelName: 'repeatKey',
        primaryField: 'key',
        cutoffField: 'expiresAt',
        intrinsicExpiry: true,
    });
}
