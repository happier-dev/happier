import { describe, expect, it, vi } from 'vitest';

import { applyAutomationSocketUpdate, isAutomationSocketUpdateType } from './automationSocketApply';

describe('automationSocketApply', () => {
    it('recognizes automation update types', () => {
        expect(isAutomationSocketUpdateType('automation-upsert')).toBe(true);
        expect(isAutomationSocketUpdateType('automation-delete')).toBe(true);
        expect(isAutomationSocketUpdateType('automation-run-updated')).toBe(true);
        expect(isAutomationSocketUpdateType('automation-assignment-updated')).toBe(true);
        expect(isAutomationSocketUpdateType('automation-source-status-updated')).toBe(true);
        expect(isAutomationSocketUpdateType('new-session')).toBe(false);
    });

    it('prefers coalesced invalidation for automation update types only', () => {
        const invalidateAutomations = vi.fn();
        const invalidateAutomationsCoalesced = vi.fn();
        expect(applyAutomationSocketUpdate({
            updateType: 'automation-upsert',
            invalidateAutomations,
            invalidateAutomationsCoalesced,
        })).toBe(true);
        expect(invalidateAutomationsCoalesced).toHaveBeenCalledTimes(1);
        expect(invalidateAutomations).not.toHaveBeenCalled();

        expect(applyAutomationSocketUpdate({
            updateType: 'update-session',
            invalidateAutomations,
            invalidateAutomationsCoalesced,
        })).toBe(false);
        expect(invalidateAutomationsCoalesced).toHaveBeenCalledTimes(1);
        expect(invalidateAutomations).not.toHaveBeenCalled();
    });

    it('routes automation-run-updated through runsOnly with its automationId', () => {
        const invalidateAutomations = vi.fn();
        const invalidateAutomationsCoalesced = vi.fn();

        expect(applyAutomationSocketUpdate({
            updateType: 'automation-run-updated',
            automationId: 'a1',
            invalidateAutomations,
            invalidateAutomationsCoalesced,
        })).toBe(true);
        expect(invalidateAutomationsCoalesced).toHaveBeenCalledWith({ runsOnly: true, automationId: 'a1' });
        expect(invalidateAutomations).not.toHaveBeenCalled();

        expect(applyAutomationSocketUpdate({
            updateType: 'automation-source-status-updated',
            invalidateAutomations,
            invalidateAutomationsCoalesced,
        })).toBe(true);
        expect(invalidateAutomationsCoalesced).toHaveBeenCalledWith({ summariesOnly: true });
    });

});
