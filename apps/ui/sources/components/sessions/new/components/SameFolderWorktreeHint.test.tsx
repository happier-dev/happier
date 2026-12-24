import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSessionFixture, renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { installNewSessionComponentsCommonModuleMocks } from './newSessionComponentsTestHelpers';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
installNewSessionComponentsCommonModuleMocks();

const { SameFolderWorktreeHint } = await import('./SameFolderWorktreeHint');

describe('same folder worktree hint', () => {
    afterEach(() => storage.setState({ sessions: {}, isDataReady: false }));

    it('offers one tap while another Session is working in the same folder and retires when it stops', async () => {
        const now = Date.now();
        const working = createSessionFixture({ id: 'working', serverId: 'home', active: true, thinking: true,
            activeAt: now, thinkingAt: now, updatedAt: now,
            metadata: { path: '/w/app', host: 'mac', machineId: 'm1' } as never });
        storage.setState({ sessions: { working }, isDataReady: true });
        const quick = vi.fn();
        const quickCreateWorktreeRef = { current: quick };
        const sameFolderSelectedRef = { current: null };
        const snapshot = { repo: { isRepo: true, backendId: 'git' }, branch: { head: 'main' } } as ScmWorkingSnapshot;
        const screen = await renderScreen(<SameFolderWorktreeHint serverId="home" machineId="m1" path="/w/app"
            machineHomeDir={null} machinePlatform="linux" snapshot={snapshot} checkoutCreationDraft={null}
            quickCreateWorktreeRef={quickCreateWorktreeRef} sameFolderSelectedRef={sameFolderSelectedRef} />);
        const action = screen.findByTestId('same-folder-own-worktree.link');
        expect(action).toBeTruthy();
        await act(async () => action?.props.onPress());
        expect(quick).toHaveBeenCalledOnce();
        await act(async () => storage.setState({ sessions: { working: { ...working, thinking: false, active: false } } }));
        expect(screen.findByTestId('same-folder-own-worktree.link')).toBeNull();
        await screen.unmount();
    });
});
