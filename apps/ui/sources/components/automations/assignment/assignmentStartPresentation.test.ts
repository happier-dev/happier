import { describe, expect, it, vi } from 'vitest';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { openAssignmentStart } from './assignmentStartPresentation';

const { showAssignmentStartWindow } = vi.hoisted(() => ({ showAssignmentStartWindow: vi.fn() }));
vi.mock('./AssignmentStartWindow', () => ({ showAssignmentStartWindow }));

function lifetime(current: boolean): ServerAccountScopeLifetime {
    return {
        scope: { serverId: 'home', accountId: 'account' },
        isCurrent: () => current,
        onRetire: () => ({ dispose() {} }),
    };
}

describe('opening the assignment window', () => {
    it('opens for a current Account on the computer of the page without a mounted presenter and refuses a retired Account', async () => {
        const current = lifetime(true);
        const retired = lifetime(false);
        expect(openAssignmentStart(retired)).toBe(false);
        expect(openAssignmentStart(current, 'studio')).toBe(true);
        await vi.waitFor(() => expect(showAssignmentStartWindow.mock.calls).toEqual([[current, 'studio']]));
    });
});
