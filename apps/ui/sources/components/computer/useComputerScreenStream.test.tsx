import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderHook } from '@/dev/testkit';

import type { ComputerScreenStreamInput } from './useComputerScreenStream';

describe('useComputerScreenStream', () => {
    it('says that the picture could not be reached, and opens it when the person tries again', async () => {
        const { useComputerScreenStream } = await import('./useComputerScreenStream');
        const admissions: string[] = [];
        const resolveSocket = vi.fn<NonNullable<ComputerScreenStreamInput['transport']>['resolveSocket']>()
            .mockRejectedValueOnce(new Error('Connection refused'))
            .mockResolvedValue({ scopeUserId: 'person', machineId: 'machine', viewerId: 'person', socketId: 'viewer',
                onSocketIdChange: () => () => {}, sendEnvelope() {}, onEnvelope: () => () => {}, disconnect: async () => {} });
        const input: ComputerScreenStreamInput = {
            scope: { serverId: 'home', machineId: 'machine', source: { kind: 'machine-person', personId: 'person' } },
            machineId: 'machine', serverId: 'home', sourceId: 'screen', machineName: 'Machine', readsWhileHidden: true,
            transport: { resolveSocket, openRelay: async ({ streamId }) => { admissions.push(streamId); return { ok: true, streamId }; } },
        };
        const hook = await renderHook(() => useComputerScreenStream(input));
        try {
            await flushHookEffects();
            expect(hook.getCurrent()).toMatchObject({ connecting: false, input: null,
                playerState: { phase: 'error', diagnostic: { reasonCode: 'viewer_unreachable' } } });

            await act(async () => { hook.getCurrent()?.onRetry?.(); });
            await act(async () => { await vi.waitFor(() => expect(admissions).toHaveLength(1)); });
            expect(hook.getCurrent()?.playerState?.phase).not.toBe('error');
        } finally {
            await hook.unmount();
        }
    });
});
