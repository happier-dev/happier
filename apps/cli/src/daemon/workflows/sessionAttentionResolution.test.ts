import { describe, expect, it } from 'vitest';

import {
    checkSessionAttentionRequestCurrentnessV1,
    settleSessionAttentionResponseV1,
    validateSessionAttentionContentPlacementV1,
} from './sessionAttentionResolution';

describe('sessionAttentionResolution', () => {
    it('enforces Machine-only placement for E2EE session content classification', () => {
        expect(validateSessionAttentionContentPlacementV1({
            placement: 'shared_server',
            sourceSessionMachineId: 'machine-a',
        })).toMatchObject({
            ok: false,
            errorCode: 'placement_requires_session_machine',
        });

        expect(validateSessionAttentionContentPlacementV1({
            placement: 'account',
            sourceSessionMachineId: 'machine-a',
        })).toMatchObject({
            ok: false,
            errorCode: 'placement_requires_session_machine',
        });

        expect(validateSessionAttentionContentPlacementV1({
            placement: 'machine',
            machineId: '',
            sourceSessionMachineId: 'machine-a',
        })).toMatchObject({
            ok: false,
            errorCode: 'placement_requires_session_machine',
        });

        expect(validateSessionAttentionContentPlacementV1({
            placement: 'machine',
            machineId: 'machine-b',
            sourceSessionMachineId: 'machine-a',
        })).toMatchObject({
            ok: false,
            errorCode: 'placement_requires_session_machine',
        });

        expect(validateSessionAttentionContentPlacementV1({
            placement: 'session',
            machineId: 'machine-a',
            sourceSessionMachineId: 'machine-a',
        })).toEqual({ ok: true, machineId: 'machine-a' });
    });

    it('settles as skipped/stale when pending request is no longer live for (requestId, sourceTurnId)', () => {
        expect(checkSessionAttentionRequestCurrentnessV1({
            requestId: 'req-1',
            sourceTurnId: 'turn-1',
            pendingRequests: [
                { requestId: 'req-1', turnId: 'turn-1', requestKind: 'user_action' },
            ],
        })).toEqual({
            current: true,
            request: { requestId: 'req-1', turnId: 'turn-1', requestKind: 'user_action' },
        });

        // Human answered first -> pendingRequests no longer lists req-1.
        expect(checkSessionAttentionRequestCurrentnessV1({
            requestId: 'req-1',
            sourceTurnId: 'turn-1',
            pendingRequests: [],
        })).toEqual({
            current: false,
            settlement: { state: 'skipped', reason: 'stale', leaveRequestOpen: false },
        });

        // Turn mismatch -> stale.
        expect(checkSessionAttentionRequestCurrentnessV1({
            requestId: 'req-1',
            sourceTurnId: 'turn-1',
            pendingRequests: [
                { requestId: 'req-1', turnId: 'turn-2', requestKind: 'user_action' },
            ],
        })).toEqual({
            current: false,
            settlement: { state: 'skipped', reason: 'stale', leaveRequestOpen: false },
        });

        // Missing turnId on candidate when sourceTurnId is specified -> stale (not a match).
        expect(checkSessionAttentionRequestCurrentnessV1({
            requestId: 'req-1',
            sourceTurnId: 'turn-1',
            pendingRequests: [
                { requestId: 'req-1', requestKind: 'user_action' },
            ],
        })).toEqual({
            current: false,
            settlement: { state: 'skipped', reason: 'stale', leaveRequestOpen: false },
        });
    });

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
