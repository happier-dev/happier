import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/modal', () => ({
    Modal: { show: vi.fn() },
}));

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

const target = {
    machineId: 'machine-linked-owner',
    machineHomeDir: '/Users/tester',
    initialDirectory: '/Users/tester/selected-workspace',
    serverId: 'server-1',
} as const;

describe('External session takeover sheet', () => {
    beforeEach(() => {
        vi.stubGlobal('navigator', { maxTouchPoints: 1 });
    });
    afterEach(() => vi.unstubAllGlobals());

    async function renderSheet(props: Partial<React.ComponentProps<typeof import('./showExternalSessionTakeoverDialog').ExternalSessionTakeoverDialog>>) {
        const onResolve = vi.fn();
        const { ExternalSessionTakeoverDialog } = await import('./showExternalSessionTakeoverDialog');
        const screen = await renderScreen(
            <ExternalSessionTakeoverDialog canTakeOverDirect canTakeOverPersist target={target}
                onResolve={onResolve} onClose={() => {}} {...props} />,
        );
        return { screen, onResolve };
    }

    it('offers the session\'s choices as one radio list and confirms the selected one in the chosen folder', async () => {
        const { screen, onResolve } = await renderSheet({});
        expect(screen.findByTestId('direct-session-takeover-dialog-choice:direct')).not.toBeNull();
        expect(screen.findByTestId('direct-session-takeover-dialog-choice:persisted')).not.toBeNull();
        // Import only is listed only when the session offers it.
        expect(screen.findByTestId('direct-session-takeover-dialog-choice:import')).toBeNull();
        // The selected choice says what it means; the folder is the one the session continues in.
        expect(screen.findByTestId('direct-session-takeover-dialog-facts')).not.toBeNull();
        expect(screen.getTextContent()).toContain('chatFooter.takeoverFactHistoryStaysWithAgent');
        expect(screen.getTextContent()).toContain('/Users/tester/selected-workspace');
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-choice:persisted');
        expect(screen.getTextContent()).toContain('chatFooter.takeoverFactOriginalUntouched');
        expect(screen.getTextContent()).not.toContain('chatFooter.takeoverFactHistoryStaysWithAgent');
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-primary');
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-cancel');
        expect(onResolve.mock.calls).toEqual([
            [{ action: 'persisted', targetDirectory: '/Users/tester/selected-workspace' }],
            [{ action: null }],
        ]);
    });

    it('imports only without a folder when the session offers it', async () => {
        const { screen, onResolve } = await renderSheet({ canImportOnly: true });
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-choice:import');
        expect(screen.findByTestId('direct-session-takeover-dialog-target')).toBeNull();
        expect(screen.getTextContent()).toContain('chatFooter.takeoverFactNoAgentStarts');
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-primary');
        expect(onResolve).toHaveBeenCalledWith({ action: 'import' });
    });

    it('submits the chosen engine through the existing Import choice', async () => {
        const agent = { pluginId: 'happier.agent.codex', localId: 'codex' };
        const { screen, onResolve } = await renderSheet({
            canTakeOverDirect: false, canTakeOverPersist: false, canImportOnly: true,
            nativeImportTargets: [{ agent, title: 'Codex' }],
        });
        await screen.pressByTestIdAsync('external-session-import-target:happier.agent.codex/codex');
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-primary');
        expect(onResolve).toHaveBeenCalledWith({ action: 'import', targetAgent: agent });
    });

    it('preserves a selected absolute POSIX target directory byte-for-byte', async () => {
        const { screen, onResolve } = await renderSheet({ canTakeOverPersist: false, target: { ...target, initialDirectory: '/work/repo ' } });
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-primary');
        expect(onResolve).toHaveBeenCalledWith({ action: 'direct', targetDirectory: '/work/repo ' });
    });

    it('holds the primary until a local absolute target is chosen, without trimming a leading space into one', async () => {
        for (const initialDirectory of [' /work/repo', 'relative/workspace']) {
            const { screen, onResolve } = await renderSheet({ target: { ...target, initialDirectory } });
            expect(screen.getTextContent()).toContain(initialDirectory);
            await screen.pressByTestIdAsync('direct-session-takeover-dialog-primary');
            expect(onResolve).not.toHaveBeenCalled();
        }
    });

    it('never offers a destructive stop control', async () => {
        const { screen } = await renderSheet({ canTakeOverPersist: false });
        expect(screen.findByTestId('direct-session-takeover-dialog-force-stop')).toBeNull();
        expect(screen.getTextContent()).not.toContain('chatFooter.directTakeoverDialogForceStopTitle');
    });

    it('shows bounded running-process guidance with no bypass and Check again as the primary', async () => {
        const { screen, onResolve } = await renderSheet({ canTakeOverDirect: false, canTakeOverPersist: false, runningProcessPid: 12_345 });
        expect(screen.getTextContent()).toContain('chatFooter.externalSessionProcessRunning');
        expect(screen.getTextContent()).toContain('runs.detail.pid');
        expect(screen.findByTestId('direct-session-takeover-dialog-choice:direct')).toBeNull();
        expect(screen.findByTestId('direct-session-takeover-dialog-primary')).toBeNull();
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-recheck');
        expect(onResolve).toHaveBeenCalledWith({ action: 'recheck' });
    });
});
