import * as React from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { act, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

const platform = vi.hoisted(() => ({ os: 'ios' }));
const clipboard = vi.hoisted(() => vi.fn(async () => true));
vi.mock('expo-clipboard', () => ({ setStringAsync: clipboard, getStringAsync: async () => '' }));
vi.mock('expo-file-system', async () => {
    const boundary = (await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock().module;
    return { ...boundary, Paths: { ...boundary.Paths, document: 'file:///documents' } };
});
installSettingsViewCommonModuleMocks({
    storage: 'real',
    reactNative: async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        Platform: { get OS() { return platform.os; } },
    }),
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
// Resolve the real Action and review graphs before per-case interaction deadlines.
const restoreActionExecutorLoader = await (await import('@/dev/testkit/harness/actionHomesHttpHarness')).installRealActionExecutorModuleLoader();
await import('@/components/approvals/ActionConfirmationReview');
afterAll(restoreActionExecutorLoader);
const { ConnectedAccountDeviceForm } = await import('./ConnectedAccountDeviceForm');
const CODE = 'ABCD-EFGH';
let serverId: string;

async function renderCode() {
    return renderScreen(<ConnectedAccountDeviceForm userCode={CODE} busy={false} onPoll={() => {}} onResume={() => {}} />);
}

beforeEach(async () => {
    platform.os = 'ios';
    clipboard.mockClear();
    vi.stubGlobal('navigator', { clipboard: { writeText: clipboard } });
    await homes.reset();
    serverId = await homes.addHome({ name: 'Main', serverUrl: 'https://clipboard-home.example', accountId: 'copy-owner' });
    await homes.selectHomes([serverId]);
});
afterEach(async () => { await standardCleanup(); vi.unstubAllGlobals(); });

describe('connected account clipboard admission', () => {
    it('honors native clipboard Off for a saved crash and still copies when allowed', async () => {
        const { persistPreRestartBugReportSnapshot } = await import('@/utils/system/preRestartBugReportSnapshot');
        await persistPreRestartBugReportSnapshot({ v: 1, createdAtMs: Date.now(), reason: 'crash', platform: 'ios',
            origin: null, isSecureContext: true, errorDetails: 'Saved crash frame', appLogs: '', userActions: [] });
        const { useBugReportComposerDraftState } = await import('@/components/settings/bugReports/hooks/useBugReportComposerDraftState');
        const { Modal } = await import('@/modal');
        const alert = vi.spyOn(Modal, 'alert');
        const hook = await renderHook(() => useBugReportComposerDraftState({ profile: null, serverUrlDefault: '' }));
        try {
            await homes.setActionPolicy(serverId, 'clipboard.write', 'ui', 'off');
            await act(async () => hook.getCurrent().copySavedCrash());
            expect(clipboard).not.toHaveBeenCalled();
            expect(alert).toHaveBeenCalledWith('common.error', 'appCrash.copyFailed');
            await homes.setActionPolicy(serverId, 'clipboard.write', 'ui', 'allowed');
            await act(async () => hook.getCurrent().copySavedCrash());
            expect(clipboard).toHaveBeenCalledWith(expect.stringContaining('Saved crash frame'));
        } finally { alert.mockRestore(); }
    });
    it('refuses native Copy when clipboard.write is Off and keeps Copy feedback uncopied', async () => {
        await homes.setActionPolicy(serverId, 'clipboard.write', 'ui', 'off');
        const screen = await renderCode();
        await screen.pressByTestIdAsync('connected-account-device:copy');
        expect(clipboard).not.toHaveBeenCalled();
        expect(screen.getTextContent()).toContain('common.copy');
        expect(screen.getTextContent()).not.toContain('common.copied');
    });

    it('asks in place before native Copy and never records the copied code', async () => {
        // The person's own press under Ask is confirmed in place (present_user; 949d5437792), not sent to the Inbox.
        await homes.requireUiApproval(serverId, 'clipboard.write');
        const { Modal } = await import('@/modal');
        let decide: (approved: boolean) => void = () => {};
        const confirm = vi.spyOn(Modal, 'confirm').mockImplementationOnce(() => new Promise<boolean>(resolve => { decide = resolve; }));
        try {
            const screen = await renderCode();
            const copying = screen.pressByTestIdAsync('connected-account-device:copy');
            await vi.waitFor(() => expect(confirm, `approval artifacts: ${homes.artifacts(serverId).list().length}`).toHaveBeenCalledOnce());
            expect(clipboard).not.toHaveBeenCalled();
            expect(JSON.stringify(confirm.mock.calls[0])).not.toContain(CODE);
            expect(homes.artifacts(serverId).list()).toHaveLength(0);
            decide(true);
            await copying;
            await vi.waitFor(() => expect(clipboard).toHaveBeenCalledWith(CODE));
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('common.copied'));
            expect(homes.artifacts(serverId).list()).toHaveLength(0);
        } finally { confirm.mockRestore(); }
    });

    it('keeps web Copy in the user gesture even when native admission is Off', async () => {
        platform.os = 'web';
        await homes.setActionPolicy(serverId, 'clipboard.write', 'ui', 'off');
        const screen = await renderCode();
        const copying = screen.pressByTestIdAsync('connected-account-device:copy');
        expect(clipboard).toHaveBeenCalledWith(CODE);
        await copying;
        expect(screen.getTextContent()).toContain('common.copied');
        expect(homes.artifacts(serverId).list()).toHaveLength(0);
    });
});
