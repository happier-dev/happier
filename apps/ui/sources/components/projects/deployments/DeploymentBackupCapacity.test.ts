import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const fetchCapacity = vi.fn();

vi.mock('@/sync/domains/machines/storage/machineRpc', () => ({
  fetchMachineStoragePathCapacityViaAction: (...args: unknown[]) => fetchCapacity(...args),
}));

vi.mock('@/sync/store/hooks', () => ({
  useMachineDisplayNamesById: () => ({ 'machine-a': 'Alpha', 'machine-b': 'Beta' }),
}));

const { useBackupPathCapacity } = await import('./DeploymentBackupCapacity');

describe('useBackupPathCapacity', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fetchCapacity.mockReset();
    fetchCapacity.mockImplementation(async (input: { path: string }) => ({
      ok: true,
      value: { status: 'known', path: input.path, freeBytes: 1024, totalBytes: 2048, observedAt: 1000 },
    }));
  });

  afterEach(async () => {
    await standardCleanup();
    vi.useRealTimers();
  });

  it('reads immediately on mount and machine switch while debouncing path edits', async () => {
    const lifetime: ServerAccountScopeLifetime = {
      scope: { serverId: 'home', accountId: 'owner' },
      isCurrent: () => true,
      onRetire: () => ({ dispose() {} }),
    };

    const hook = await renderHook(
      (props: { machineId: string; path: string }) =>
        useBackupPathCapacity('home', props.machineId, props.path, lifetime, true),
      { initialProps: { machineId: 'machine-a', path: '/var/backups' } },
    );

    try {
      // Initial mount reads immediately without waiting for debounce.
      expect(fetchCapacity).toHaveBeenCalledTimes(1);
      expect(fetchCapacity).toHaveBeenLastCalledWith(expect.objectContaining({
        machineId: 'machine-a',
        path: '/var/backups',
      }));

      // Rapid path edits coalesce into a single debounced read.
      for (const nextPath of ['/var/backups/1', '/var/backups/12', '/var/backups/123', '/var/backups/1234', '/var/backups/12345']) {
        await hook.rerender({ machineId: 'machine-a', path: nextPath });
      }
      expect(fetchCapacity).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(fetchCapacity).toHaveBeenCalledTimes(2);
      expect(fetchCapacity).toHaveBeenLastCalledWith(expect.objectContaining({
        machineId: 'machine-a',
        path: '/var/backups/12345',
      }));

      // Switching Machine reads immediately without waiting for debounce.
      await hook.rerender({ machineId: 'machine-b', path: '/var/backups/12345' });
      expect(fetchCapacity).toHaveBeenCalledTimes(3);
      expect(fetchCapacity).toHaveBeenLastCalledWith(expect.objectContaining({
        machineId: 'machine-b',
        path: '/var/backups/12345',
      }));
    } finally {
      await hook.unmount();
    }
  });
});
