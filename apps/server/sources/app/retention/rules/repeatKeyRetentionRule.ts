import type { RetentionRule } from '@/app/retention/runtime/retentionRuleRegistry';
import { createDeleteManyRetentionRule } from './createDeleteManyRetentionRule';

export function createRepeatKeyRetentionRule(): RetentionRule {
    return createDeleteManyRetentionRule({
        id: 'repeatKeys',
        modelName: 'repeatKey',
        primaryField: 'key',
        cutoffField: 'expiresAt',
        intrinsicExpiry: true,
    });
}
