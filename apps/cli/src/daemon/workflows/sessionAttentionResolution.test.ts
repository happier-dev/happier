import { describe, expect, it } from 'vitest';

import { settleSessionAttentionResponseV1 } from './sessionAttentionResolution';

describe('sessionAttentionResolution', () => {
    it('maps permission_request_not_found to skipped/stale and preserves other typed causes', () => {
        expect(settleSessionAttentionResponseV1({
            ok: false,
            errorCode: 'permission_request_not_found',
            error: 'Already answered',
        })).toEqual({
            state: 'skipped',
            reason: 'stale',
            leaveRequestOpen: false,
        });

        expect(settleSessionAttentionResponseV1({ ok: true })).toEqual({
            state: 'succeeded',
            leaveRequestOpen: false,
        });

        expect(settleSessionAttentionResponseV1({
            ok: false,
            errorCode: 'action_approval_required',
            error: 'Approval required',
        })).toEqual({
            state: 'failed',
            errorCode: 'action_approval_required',
            error: 'Approval required',
            leaveRequestOpen: true,
            fallbackToHuman: true,
        });
    });
});
