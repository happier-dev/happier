import { afterEach, describe, expect, it, vi } from 'vitest';

import { AsyncLock } from '@/utils/system/lock';
import { applyFolderAssignmentChange } from './applyFolderAssignmentChange';

describe('applyFolderAssignmentChange all-day lock lifecycle', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('releases settled session locks when idle while still serializing concurrent calls for the same session', async () => {
        const observedLocks = new Set<object>();
        const originalInLock = AsyncLock.prototype.inLock;
        vi.spyOn(AsyncLock.prototype, 'inLock').mockImplementation(function (this: AsyncLock, fn) {
            observedLocks.add(this);
            return originalInLock.call(this, fn);
        });

        // 1. Concurrent mutations for the same session share one lock and execute strictly in order.
        const order: string[] = [];
        let releaseFirst!: () => void;
        const firstGate = new Promise<void>((resolve) => {
            releaseFirst = resolve;
        });

        const concurrentFirst = applyFolderAssignmentChange({
            serverId: 'server-1',
            sessionId: 'session-shared',
            folderId: 'folder-a',
            setSessionFolderAssignment: async () => {
                order.push('first:start');
                await firstGate;
                order.push('first:end');
            },
        });
        const concurrentSecond = applyFolderAssignmentChange({
            serverId: 'server-1',
            sessionId: 'session-shared',
            folderId: 'folder-b',
            setSessionFolderAssignment: async () => {
                order.push('second:start');
                order.push('second:end');
            },
        });

        await vi.waitFor(() => expect(order).toEqual(['first:start']));
        releaseFirst();
        await Promise.all([concurrentFirst, concurrentSecond]);
        expect(order).toEqual(['first:start', 'first:end', 'second:start', 'second:end']);
        expect(observedLocks.size).toBe(1);

        // 2. Once settled, the idle lock entry is removed rather than retained forever in the module map.
        observedLocks.clear();
        for (let cycle = 0; cycle < 500; cycle += 1) {
            await applyFolderAssignmentChange({
                serverId: 'server-1',
                sessionId: 'session-shared',
                folderId: `folder-${cycle}`,
                setSessionFolderAssignment: async () => {},
            });
        }
        expect(observedLocks.size).toBe(500);
    });

    it('also releases the session lock when setSessionFolderAssignment rejects', async () => {
        const observedLocks = new Set<object>();
        const originalInLock = AsyncLock.prototype.inLock;
        vi.spyOn(AsyncLock.prototype, 'inLock').mockImplementation(function (this: AsyncLock, fn) {
            observedLocks.add(this);
            return originalInLock.call(this, fn);
        });

        await expect(applyFolderAssignmentChange({
            serverId: 'server-1',
            sessionId: 'session-error',
            folderId: 'folder-a',
            setSessionFolderAssignment: async () => {
                throw new Error('network failed');
            },
        })).rejects.toThrow('network failed');

        await applyFolderAssignmentChange({
            serverId: 'server-1',
            sessionId: 'session-error',
            folderId: 'folder-b',
            setSessionFolderAssignment: async () => {},
        });

        expect(observedLocks.size).toBe(2);
    });
});
