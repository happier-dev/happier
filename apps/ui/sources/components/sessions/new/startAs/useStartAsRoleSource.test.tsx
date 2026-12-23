import { act } from 'react-test-renderer';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { storage } from '@/sync/domains/state/storageStore';
import * as catalogStore from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibrarySchemasV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';

vi.mock('socket.io-client', async (importOriginal) =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const { observeRow } = vi.hoisted(() => ({ observeRow: vi.fn() }));
vi.mock(
  '@/sync/store/settings/promptLibraryCatalogSnapshot',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@/sync/store/settings/promptLibraryCatalogSnapshot')
      >();
    return {
      ...actual,
      subscribePromptLibraryCatalogSnapshots: vi.fn(actual.subscribePromptLibraryCatalogSnapshots),
      subscribePromptLibraryCatalogRow: vi.fn<typeof actual.subscribePromptLibraryCatalogRow>(
        (scope, key, listener) => actual.subscribePromptLibraryCatalogRow(scope, key, () => {
          observeRow(scope, key);
          listener();
        }),
      ),
    };
  },
);

installDisconnectedServerSocketBoundary();

describe('useStartAsRoleSource', () => {
  it('observes only the active Home’s Role overrides for entries and status', async () => {
    const initial = storage.getState();
    onTestFinished(() => {
      catalogStore.resetPromptLibraryCatalogSnapshotsForTests();
      storage.setState(initial, true);
    });
    const roleRow = emptyPromptLibraryRecordV1('role-overrides');
    const connection = await restoreServerAccountForTest({
      serverUrl: 'https://start-as-role-source.example.test', accountId: 'alice',
      request: async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v2/account/settings') return Response.json({ version: 1, content: { t: 'plain', v: {} } });
        if (path === `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`) {
          return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: roleRow } });
        }
        return new Response(null, { status: 404 });
      },
    });
    onTestFinished(connection.dispose);
    const scope = { serverId: connection.home.id, accountId: 'alice' };
    storage.getState().activateProfileScope(scope);
    const { useStartAsRoleSource } = await import('./useStartAsRoleSource');
    vi.mocked(catalogStore.subscribePromptLibraryCatalogSnapshots).mockClear();
    vi.mocked(catalogStore.subscribePromptLibraryCatalogRow).mockClear();
    const hook = await renderHook(() => useStartAsRoleSource(scope.serverId));
    try {
      await vi.waitFor(() => expect(catalogStore.getPromptLibraryCatalogValue(scope, 'role-overrides').revision).toBe(1));
      expect(catalogStore.subscribePromptLibraryCatalogSnapshots).not.toHaveBeenCalled();
      expect(vi.mocked(catalogStore.subscribePromptLibraryCatalogRow).mock.calls.map(([home, key]) => [home, key]))
        .toEqual([[scope, 'role-overrides'], [scope, 'role-overrides']]);

      observeRow.mockClear();
      await act(async () => {
        catalogStore.applyPromptLibraryCatalogAcknowledgedRecord(scope, emptyPromptLibraryRecordV1('skill-rules'), 2, true);
        catalogStore.applyPromptLibraryCatalogAcknowledgedRecord({ ...scope, accountId: 'other' }, roleRow, 2, true);
      });
      expect(observeRow).not.toHaveBeenCalled();

      await act(async () => {
        catalogStore.applyPromptLibraryCatalogAcknowledgedRecord(scope, roleRow, 2, true);
      });
      expect(observeRow.mock.calls).toEqual([[scope, 'role-overrides'], [scope, 'role-overrides']]);
    } finally {
      await hook.unmount();
    }
  });
});
