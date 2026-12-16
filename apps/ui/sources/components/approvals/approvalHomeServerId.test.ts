import { describe, expect, it } from 'vitest';
import { resolveApprovalHomeServerId } from './approvalHomeServerId';

describe('resolveApprovalHomeServerId', () => {
    it('keeps the recorded Home of a request without a Home identity, even when another Home was read', () => {
        expect(resolveApprovalHomeServerId({ serverId: 'asking-home' }, 'read-home')).toBe('asking-home');
    });
});
