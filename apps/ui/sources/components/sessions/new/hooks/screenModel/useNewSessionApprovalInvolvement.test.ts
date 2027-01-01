import { afterEach, expect, it, vi } from 'vitest';

import { act, renderHook, standardCleanup } from '@/dev/testkit';

import { useNewSessionApprovalInvolvement } from './useNewSessionApprovalInvolvement';

afterEach(() => { standardCleanup(); });

it('takes a start’s own level back with what it brought, and lets the mode follow the level that counts then', async () => {
    const setStartSettings = vi.fn();
    const changeApprovalProfile = vi.fn();
    const changePermissionMode = vi.fn();
    const hook = await renderHook(() => useNewSessionApprovalInvolvement({
        start: null, startSettings: { approvalInvolvement: 'own', coordinationBigWork: 'show_plan_first' }, setStartSettings, changeApprovalProfile,
        defaultsContext: { primaryTeamId: null }, agentTargetKey: '', setupNames: {}, sourceNames: {},
        permissionMode: 'safe-yolo', permissionModeExplicit: true, changePermissionMode, startsInCloud: false, offered: true,
    }));
    await act(async () => { hook.getCurrent().resetLevel('imp'); });
    expect(setStartSettings).toHaveBeenCalledExactlyOnceWith({ coordinationBigWork: 'show_plan_first' });
    expect(changeApprovalProfile).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(changePermissionMode).toHaveBeenCalledExactlyOnceWith('default');
});
