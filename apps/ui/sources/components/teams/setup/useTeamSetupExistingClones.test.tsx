import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';

// The folder chooser is a modal presentation boundary; the search itself runs on the Machine.
vi.mock('@/components/ui/pathBrowser/openMachinePathBrowserModal', () => ({
  openMachinePathBrowserModal: async () => '/home/mara/code',
}));

const { useTeamSetupExistingClones } = await import('./useTeamSetupExistingClones');

afterEach(standardCleanup);

it.each([
  { name: 'says that Git is missing', result: { success: false, errorCode: 'BACKEND_NOT_INSTALLED', error: 'tool absent' },
    failure: t('teams.join.setupPage.clonesGitMissing'), noneFound: false },
  { name: 'says that a folder holds no clones', result: { success: true, matches: [], skipped: [] },
    failure: null, noneFound: true },
])('$name after searching the chosen folder', async ({ result, failure, noneFound }) => {
  const execute = createFrontDoorActionExecute({ execute: async () => ({ ok: true, result }) });
  const context = { surface: 'ui', serverId: 'home', expectedAccountId: 'member' } as const;
  const hook = await renderHook(() => useTeamSetupExistingClones({
    execute, context, machineId: 'machine', homeDir: '/home/mara', sources: [],
  }));
  await act(async () => { hook.getCurrent().onFind?.(); });
  await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ folder: '/home/mara/code', searching: false }));
  expect(hook.getCurrent()).toMatchObject({ failure, noneFound });
});
