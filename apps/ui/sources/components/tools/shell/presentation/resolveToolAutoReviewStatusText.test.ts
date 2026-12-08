import { describe, expect, it } from 'vitest';

import { t } from '@/text';

import { resolveToolAutoReviewStatusText } from './resolveToolAutoReviewStatusText';

describe('resolveToolAutoReviewStatusText', () => {
    it('tells an auto-approved call apart from one the agent asked about, with the reason it asked', () => {
        expect(resolveToolAutoReviewStatusText({ _acp: { autoReview: { decision: 'approved', mode: 'accept-edits' } } }))
            .toBe(t('tools.common.autoApproved'));
        expect(resolveToolAutoReviewStatusText({ _acp: { autoReview: { decision: 'escalated', trigger: 'default_fallback' } } }))
            .toBe(t('tools.common.autoReviewAskedNoRule'));
        expect(resolveToolAutoReviewStatusText({ _acp: { autoReview: { decision: 'escalated', trigger: 'something_new' } } }))
            .toBe(t('tools.common.autoReviewAsked'));
    });

    it('says nothing when the agent reported no auto-review', () => {
        expect(resolveToolAutoReviewStatusText({ _acp: { kind: 'edit' } })).toBeNull();
        expect(resolveToolAutoReviewStatusText({ _acp: { autoReview: { decision: 'unknown' } } })).toBeNull();
        expect(resolveToolAutoReviewStatusText(null)).toBeNull();
    });
});
