import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { useNewSessionCheckoutSelectionState } from '@/components/sessions/new/hooks/screenModel/useNewSessionCheckoutSelectionState';
import { isDraftSetupAsOpened, projectPresetEditorSetup } from './projectPresetEditorSetup';

it('offers the existing checkout for saving after switching away from the Preset worktree', async () => {
    const baseline = { checkout: 'create_worktree' } as const;
    const hook = await renderHook(() => useNewSessionCheckoutSelectionState({
        hydratedTempAuthoringDraft: null, hydratedPersistedAuthoringDraft: null,
        selectedMachineId: 'machine', selectedPath: '/repo', repoScmSnapshot: null,
        savedChoices: { preset: baseline.checkout }, setCheckoutPickerOpen: vi.fn(),
    }));
    try {
        expect(hook.getCurrent().checkoutCreationDraft?.kind).toBe('git_worktree');
        const opened = { selectedMachineId: 'machine', selectedPath: '/repo', permissionMode: 'default', acpSessionModeId: null } as const;
        const authored = () => ({ checkoutCreationDraft: hook.getCurrent().checkoutChoice });
        expect(isDraftSetupAsOpened(authored(), opened)).toBe(true);
        await act(async () => hook.getCurrent().setCheckoutCreationDraft(null));
        expect(hook.getCurrent().checkoutCreationDraft).toBeNull();
        expect(projectPresetEditorSetup(authored(), baseline)).toMatchObject({
            status: 'supported', editor: { changed: true, setup: { checkout: 'reuse_workspace' } },
        });
        expect(isDraftSetupAsOpened(authored(), opened)).toBe(false);
    } finally { await hook.unmount(); }
});
