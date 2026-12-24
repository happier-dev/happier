import * as React from 'react';
import { Platform } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { holdNativeConfirmation } from '@/dev/testkit/harness/nativeConfirmation';
import type { UpdateItem } from '@/updates/items/updateItem';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
const clipboard = vi.hoisted(() => ({ write: vi.fn(async () => true) }));
// Expo's clipboard SDK is the genuine platform effect boundary.
vi.mock('expo-clipboard', () => ({ setStringAsync: clipboard.write }));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { UpdateRow } = await import('./UpdateRow');
afterEach(() => { standardCleanup(); vi.unstubAllGlobals(); });

const failed: UpdateItem = {
    id: 'studio:happier-cli', subject: { kind: 'happier-cli' }, machineId: 'studio', title: 'Happier CLI',
    currentVersion: '1.0.0', latestVersion: '1.1.0', state: 'failed', progressPercent: null, step: null,
    managedBy: 'happier', action: { kind: 'run', verb: 'retry' },
    failure: { kind: 'message', message: 'Failed.' }, skipped: false,
    logPath: 'C:\\Users\\Alice\\Happier logs\\update.txt',
};

describe('Updates log-copy Action admission', () => {
    // A phone copies through the Action; a browser writes inside the press (WebKit), so only the desktop case runs as web.
    const platform = Platform.OS;
    beforeEach(() => { Platform.OS = 'ios'; });
    afterEach(() => { Platform.OS = platform; });

    it('keeps the exact remote log path out of the clipboard before canonical confirmation', async () => {
        await homes.reset();
        clipboard.write.mockClear();
        const serverId = await homes.addHome({ name: 'Updates', serverUrl: 'https://updates-copy.test', accountId: 'alice' });
        await homes.requireUiApproval(serverId, 'clipboard.write');
        const confirmation = holdNativeConfirmation();
        const screen = await renderScreen(<UpdateRow item={failed} where="Studio" presentation="screen" secondaryAction={false} onRun={() => {}} />);
        await screen.pressByTestIdAsync(`updates.row.${failed.id}.viewLog`);
        expect(clipboard.write).not.toHaveBeenCalled();
        expect(screen.findAllByTestId(`updates.row.${failed.id}.viewLog.copied`)).toHaveLength(0);
        await waitForHomeGovernance(() => expect(confirmation.presented).toHaveLength(1));
        expect(homes.artifacts(serverId).list()).toEqual([]);
        expect(clipboard.write).not.toHaveBeenCalled();
        confirmation.settle(true);
        // The decision releases the original mounted caller, which still owns its private path.
        await waitForHomeGovernance(() => expect(clipboard.write.mock.calls).toEqual([[failed.logPath]]));
        await waitForHomeGovernance(() => expect(screen.findAllByTestId(`updates.row.${failed.id}.viewLog.copied`).length).toBeGreaterThan(0));
    });

    it('does not claim a remote log was copied when the platform clipboard rejects the write', async () => {
        await homes.reset();
        clipboard.write.mockClear();
        clipboard.write.mockRejectedValueOnce(new Error('Clipboard unavailable'));
        await homes.addHome({ name: 'Updates', serverUrl: 'https://updates-copy-failure.test', accountId: 'alice' });
        const screen = await renderScreen(<UpdateRow item={failed} where="Studio" presentation="screen" secondaryAction={false} onRun={() => {}} />);
        await screen.pressByTestIdAsync(`updates.row.${failed.id}.viewLog`);
        await waitForHomeGovernance(() => expect(clipboard.write).toHaveBeenCalledWith(failed.logPath));
        expect(screen.findAllByTestId(`updates.row.${failed.id}.viewLog.copied`)).toHaveLength(0);
    });

    it('shows copied feedback only after an admitted successful platform write', async () => {
        await homes.reset();
        clipboard.write.mockClear();
        await homes.addHome({ name: 'Updates', serverUrl: 'https://updates-copy-success.test', accountId: 'alice' });
        const screen = await renderScreen(<UpdateRow item={failed} where="Studio" presentation="screen" secondaryAction={false} onRun={() => {}} />);
        await screen.pressByTestIdAsync(`updates.row.${failed.id}.viewLog`);
        await waitForHomeGovernance(() => expect(screen.findAllByTestId(`updates.row.${failed.id}.viewLog.copied`).length).toBeGreaterThan(0));
        expect(clipboard.write.mock.calls).toEqual([[failed.logPath]]);
    });

    it('opens a local desktop log through the existing path Action only after admission', async () => {
        await homes.reset();
        clipboard.write.mockClear();
        Platform.OS = 'web';
        // The desktop shell's native command bridge is the platform effect boundary.
        const invoke = vi.fn(async (_command: string, _args?: Record<string, unknown>) => undefined);
        const secureStorage = createDesktopSecureStorageBoundary();
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (command: string, args?: Record<string, unknown>) =>
            command.startsWith('desktop_secure_storage_') ? secureStorage.invoke(command, args) : invoke(command, args) });
        const serverId = await homes.addHome({ name: 'Updates', serverUrl: 'https://updates-local-log.test', accountId: 'alice' });
        await homes.requireUiApproval(serverId, 'relay.runtime.open_path');
        const confirmation = holdNativeConfirmation();
        const screen = await renderScreen(<UpdateRow item={failed} where="This computer" presentation="screen" secondaryAction={false} isThisComputer onRun={() => {}} />);
        await screen.pressByTestIdAsync(`updates.row.${failed.id}.viewLog`);
        expect(invoke).not.toHaveBeenCalled();
        expect(clipboard.write).not.toHaveBeenCalled();
        await waitForHomeGovernance(() => expect(confirmation.presented).toHaveLength(1));
        expect(homes.artifacts(serverId).list()).toEqual([]);
        expect(invoke).not.toHaveBeenCalled();
        confirmation.settle(true);
        await waitForHomeGovernance(() => expect(invoke.mock.calls).toEqual([['system_tasks_open_log_path', { path: failed.logPath }]]));
        expect(clipboard.write).not.toHaveBeenCalled();
    });
});
