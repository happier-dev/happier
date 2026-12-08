import { describe, expect, it, vi } from 'vitest';

import { resolveServerSelectionGroupActivation, type ServerSelectionActivationAuthStatus } from './serverSelectionActivation';

describe('group activation', () => {
    it('reads all unique members concurrently and chooses the first signed-in member in group order', async () => {
        const reads = new Map<string, (status: ServerSelectionActivationAuthStatus) => void>();
        const resolveAuthStatus = vi.fn((id: string) => new Promise<ServerSelectionActivationAuthStatus>((resolve) => {
            reads.set(id, resolve);
        }));
        const activation = resolveServerSelectionGroupActivation({
            currentServerId: 'other',
            serverIds: ['one', 'two', 'three', 'two'],
            resolveAuthStatus,
        });
        expect([...reads.keys()]).toEqual(['one', 'two', 'three']);
        reads.get('three')?.('signedIn');
        reads.get('two')?.('signedIn');
        reads.get('one')?.('unknown');
        await expect(activation).resolves.toEqual({ serverId: 'two', authStatus: 'signedIn' });
    });

    it('uses the first signed-in Home before a later lookup settles', async () => {
        let rejectTrailing: (error: Error) => void = () => {};
        const trailing = new Promise<ServerSelectionActivationAuthStatus>((_resolve, reject) => { rejectTrailing = reject; });
        const resolveAuthStatus = vi.fn(async (id: string) => id === 'one' ? 'signedIn' as const : trailing);
        await expect(resolveServerSelectionGroupActivation({
            currentServerId: 'other',
            serverIds: ['one', 'two'],
            resolveAuthStatus,
        })).resolves.toEqual({ serverId: 'one', authStatus: 'signedIn' });
        expect(resolveAuthStatus.mock.calls).toHaveLength(2);
        rejectTrailing(new Error('later lookup unavailable'));
    });

    it('reads only the focused Home when it belongs to the group', async () => {
        const resolveAuthStatus = vi.fn(async () => 'unknown' as const);
        await expect(resolveServerSelectionGroupActivation({
            currentServerId: 'two',
            serverIds: ['one', 'two', 'three'],
            resolveAuthStatus,
        })).resolves.toEqual({ serverId: 'two', authStatus: 'unknown' });
        expect(resolveAuthStatus.mock.calls).toHaveLength(1);
    });
});
