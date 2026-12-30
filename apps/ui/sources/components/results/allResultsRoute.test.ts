import { describe, expect, it } from 'vitest';

import { allResultsRoute } from './allResultsRoute';

describe('All results address', () => {
    it('addresses exactly one Project workspace or Session on its Home', () => {
        expect(allResultsRoute({ workspaceRefId: 'ref /#', serverId: 'home a' }))
            .toBe('/projects/results?workspaceRefId=ref%20%2F%23&serverId=home%20a');
        expect(allResultsRoute({ sessionId: 'session /#', serverId: 'home b' }))
            .toBe('/projects/results?sessionId=session%20%2F%23&serverId=home%20b');
    });
});
