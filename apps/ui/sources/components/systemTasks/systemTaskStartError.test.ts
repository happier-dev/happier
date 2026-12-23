import { describe, expect, it } from 'vitest';

import { isSystemTaskBridgeUnavailableError, readSystemTaskStartErrorMessage } from './systemTaskStartError';

const missingHelperMessage = 'Unable to resolve bundled hsetup executor. Checked: C:/Happier/hsetup.exe';

describe('systemTaskStartError', () => {
    it.each([missingHelperMessage, new Error(missingHelperMessage)])('offers install recovery for a missing setup helper', (error) => {
        const message = readSystemTaskStartErrorMessage(error);
        expect(message).toMatch(/installer/i);
        expect(message).not.toContain('C:/Happier');
    });

    it('treats the canonical unavailable token as bridge-unavailable', () => {
        expect(isSystemTaskBridgeUnavailableError(new Error('system_tasks_unavailable'))).toBe(true);
    });

    it('does not classify unrelated bridge wording as bridge-unavailable', () => {
        expect(isSystemTaskBridgeUnavailableError(new Error('failed to start hsetup bridge probe'))).toBe(false);
    });
});
