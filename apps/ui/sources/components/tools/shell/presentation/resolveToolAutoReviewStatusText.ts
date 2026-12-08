import { t } from '@/text';

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/**
 * Header status for a call the agent's own auto-review decided (`_acp.autoReview`, published by the
 * CLI's ACP tool-call projection): approved without asking, or asked the user and why.
 */
export function resolveToolAutoReviewStatusText(input: unknown): string | null {
    const review = asRecord(asRecord(asRecord(input)?._acp)?.autoReview);
    if (review?.decision === 'approved') return t('tools.common.autoApproved');
    if (review?.decision !== 'escalated') return null;
    return review.trigger === 'default_fallback' ? t('tools.common.autoReviewAskedNoRule') : t('tools.common.autoReviewAsked');
}
