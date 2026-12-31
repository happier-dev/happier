import { expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit/hooks/renderHook';

import { useNewSessionCheckoutSelectionState } from './useNewSessionCheckoutSelectionState';

type Params = Parameters<typeof useNewSessionCheckoutSelectionState>[0];

const repoScmSnapshot = {
    repo: { isRepo: true, rootPath: '/repo', backendId: 'git', mode: '.git' },
    branch: { head: 'main', headOid: 'abc', upstream: null, ahead: 0, behind: 0, detached: false },
} as NonNullable<Params['repoScmSnapshot']>;

it.each([
    ['a Preset that asks', { preset: 'ask' }, true],
    ['nothing saved', null, true],
    ['a Preset that makes a new worktree', { preset: 'create_worktree' }, false],
] as const)('opens the worktree list only when it is still open where to work: %s', async (_name, savedChoices, opens) => {
    const setCheckoutPickerOpen = vi.fn();
    const hook = await renderHook(() => useNewSessionCheckoutSelectionState({
        hydratedTempAuthoringDraft: null, hydratedPersistedAuthoringDraft: null,
        selectedMachineId: 'machine', selectedPath: '/repo', repoScmSnapshot,
        savedChoices, setCheckoutPickerOpen, autoOpenWorktreePickerKey: 'route:new:machine:/repo',
    }));
    try {
        expect(setCheckoutPickerOpen.mock.calls).toEqual(opens ? [[true]] : []);
    } finally { await hook.unmount(); }
});
