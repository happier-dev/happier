import { describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';

// Counts subscriptions to the shared catalog snapshot store; every call still goes to the real store.
const { subscriptions } = vi.hoisted(() => ({ subscriptions: { count: 0 } }));
vi.mock(
  '@/sync/store/settings/promptLibraryCatalogSnapshot',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@/sync/store/settings/promptLibraryCatalogSnapshot')
      >();
    return {
      ...actual,
      subscribePromptLibraryCatalogSnapshots: (listener: () => void) => {
        subscriptions.count += 1;
        return actual.subscribePromptLibraryCatalogSnapshots(listener);
      },
    };
  },
);

describe('useStartAsRoleSource', () => {
  it('reads the Role catalog through one catalog subscription', async () => {
    const { useStartAsRoleSource } = await import('./useStartAsRoleSource');
    subscriptions.count = 0;
    const hook = await renderHook(() => useStartAsRoleSource(null));
    try {
      expect(hook.getCurrent().status).not.toBe('ready');
      // One `useRoleCatalog` reads entries and status (two store reads). Before: a second `useRoleCatalog`
      // only for `refresh` doubled it to four.
      expect(subscriptions.count).toBe(2);
    } finally {
      await hook.unmount();
    }
  });
});
