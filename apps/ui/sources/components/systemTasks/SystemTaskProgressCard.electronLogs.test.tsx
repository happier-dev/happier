import * as React from 'react';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

import { ElectronDesktopFiles } from '../../../../desktop/src/main/commands/desktopFiles';
import { describeNotImplemented, runCommand } from '../../../../desktop/src/main/commands/registry';
import { createHarness } from '../../../../desktop/src/main/commands/registry.testkit';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key) => key }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const { Modal } = await import('@/modal');
const { SystemTaskProgressCard } = await import('./SystemTaskProgressCard');

let userHome: string;
beforeEach(async () => {
    await home.reset();
    userHome = realpathSync(mkdtempSync(join(tmpdir(), 'happier-electron-logs-')));
    vi.stubEnv('HOME', userHome);
    vi.stubEnv('USERPROFILE', userHome);
    vi.mocked(Modal.alert).mockClear();
});
afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await home.reset();
    rmSync(userHome, { recursive: true, force: true });
});

// Only the preload's IPC and the OS file window are replaced: the card, its bridge and the Electron commands are real.
it.each([
    { folder: 'the logs folder', existing: ['.happier', 'logs'], opens: ['.happier', 'logs'] },
    { folder: 'no logs folder yet', existing: ['.happier'], opens: ['.happier'] },
    { folder: 'nothing', existing: [], opens: null },
])('Open logs on the Electron desktop answers the press with $folder on the computer', async ({ existing, opens }) => {
    if (existing.length > 0) mkdirSync(join(userHome, ...existing), { recursive: true });
    const opened: string[] = [];
    const { registry, context } = createHarness({ desktopFiles: new ElectronDesktopFiles({
        pickFile: async () => null, saveFile: async () => null, revealPath: () => {},
        openPath: async (path) => { opened.push(path); return ''; },
    }) });
    vi.stubGlobal('navigator', { userAgent: 'Electron/45.6.1' });
    const internals = { invoke: async (command: string, args?: Record<string, unknown>) => {
        const outcome = await runCommand(registry, command, args ?? {}, context);
        if (outcome.kind === 'not-implemented') throw new Error(describeNotImplemented(outcome));
        return outcome.value;
    } };
    vi.stubGlobal('__TAURI_INTERNALS__', internals);
    // The renderer's Tauri SDK reads the window the preload filled.
    vi.stubGlobal('window', { __TAURI_INTERNALS__: internals, addEventListener: () => {}, removeEventListener: () => {} });
    await home.addHome({ name: 'Signed-out draft', serverUrl: 'https://electron-logs.fixture.test', accountId: null });
    const screen = await renderScreen(<SystemTaskProgressCard snapshot={{ taskId: 'task_1', status: 'failed', currentStepId: 'install.runtime',
        latestMessage: 'Disk is full', awaitingInput: false, cancelRequested: false, events: [], result: null }} />);
    try {
        await waitForHomeGovernance(() => expect(screen.findAllByTestId('system-task-progress-open-logs').some(node => node.props.disabled === false)).toBe(true));
        await screen.pressByTestIdAsync('system-task-progress-open-logs');
        await vi.waitFor(() => expect(opened.length + vi.mocked(Modal.alert).mock.calls.length).toBe(1));
        expect(opened).toEqual(opens ? [join(userHome, ...opens)] : []);
        if (!opens) expect(Modal.alert).toHaveBeenCalledWith('common.error', 'settings.systemTaskOpenLogsFailed');
    } finally { await screen.unmount(); }
});
