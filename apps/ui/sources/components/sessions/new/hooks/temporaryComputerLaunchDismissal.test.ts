import { describe, expect, it } from 'vitest';

import {
    resolveTemporaryComputerLaunchDismissal,
    type TemporaryComputerLaunchDismissal,
} from './temporaryComputerLaunchDismissal';

describe('Temporary computer launch dismissal', () => {
    it('never revokes a live package when the surface is merely dismissed', () => {
        const live = ['pending', 'claimed', 'consented'] as const;
        for (const projectionState of live) {
            expect(resolveTemporaryComputerLaunchDismissal({
                status: 'waiting_for_computer',
                projectionState,
                canReturnToEditing: false,
            })).toBe('leave_composer' satisfies TemporaryComputerLaunchDismissal);
        }
    });

    it('leaves the composer while preparation is still in flight rather than canceling it', () => {
        expect(resolveTemporaryComputerLaunchDismissal({
            status: 'preparing',
            projectionState: null,
            canReturnToEditing: false,
        })).toBe('leave_composer');
        expect(resolveTemporaryComputerLaunchDismissal({
            status: 'reconciling',
            projectionState: null,
            canReturnToEditing: false,
        })).toBe('leave_composer');
    });

    it('acknowledges an already-closed activation instead of navigating away', () => {
        expect(resolveTemporaryComputerLaunchDismissal({
            status: 'failed',
            projectionState: 'closed',
            canReturnToEditing: false,
        })).toBe('acknowledge_terminal');
    });

    it('returns to the composer after the controller settles a refusal before activation', () => {
        for (const status of ['profile_changed', 'profile_environment_unavailable', 'failed'] as const) {
            expect(resolveTemporaryComputerLaunchDismissal({
                status,
                projectionState: null,
                canReturnToEditing: true,
            })).toBe('acknowledge_terminal' satisfies TemporaryComputerLaunchDismissal);
        }
    });

    it('does nothing when no launch attempt owns the screen', () => {
        expect(resolveTemporaryComputerLaunchDismissal({
            status: 'idle',
            projectionState: null,
            canReturnToEditing: false,
        })).toBe('none');
    });

    it('keeps a materialized activation alive so the ordinary Session handoff completes', () => {
        expect(resolveTemporaryComputerLaunchDismissal({
            status: 'succeeded',
            projectionState: 'materialized',
            canReturnToEditing: false,
        })).toBe('leave_composer');
    });
});
