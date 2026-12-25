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
    return createTextModuleMock({ translate: (key: string, params?: Record<string, unknown>) => params ? `${key} ${JSON.stringify(params)}` : key });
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
        expect(screen.getTextContent()).toContain('externalSessions.takeoverCloseElsewhereFirst');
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

    it('confirms import without a folder when opened from Import into Happier', async () => {
        const importOptions = { canImportOnly: true, initialChoice: 'import' as const };
        const { screen, onResolve } = await renderSheet(importOptions);
        expect(screen.findByTestId('direct-session-takeover-dialog-target')).toBeNull();
        expect(screen.getTextContent()).toContain('chatFooter.takeoverFactNoAgentStarts');
        expect(screen.getTextContent()).not.toContain('externalSessions.takeoverCloseElsewhereFirst');
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-primary');
        expect(onResolve).toHaveBeenCalledWith({ action: 'import' });
    });

    it('continues linked by default when opened from Take over with import also available', async () => {
        const { screen, onResolve } = await renderSheet({ canImportOnly: true });
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-primary');
        expect(onResolve).toHaveBeenCalledWith({ action: 'direct', targetDirectory: target.initialDirectory });
    });

    it('offers the destination under take over and keeps Import only a separate answer', async () => {
        const agent = { pluginId: 'happier.agent.codex', localId: 'codex' };
        const execute = vi.fn(async () => null);
        const { screen, onResolve } = await renderSheet({
            canTakeOverDirect: false, canTakeOverPersist: false, canImportOnly: true,
            nativeImport: { targets: [{ agent, title: 'Codex' }], execute },
        });
        expect(screen.findByTestId('direct-session-takeover-dialog-choice:persisted')).not.toBeNull();
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-choice:import');
        expect(screen.getTextContent()).toContain('chatFooter.takeoverFactNoAgentStarts');
        expect(screen.findByTestId('external-session-import-target-trigger')).toBeNull();
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-primary');
        expect(onResolve).toHaveBeenLastCalledWith({ action: 'import' });

        await screen.pressByTestIdAsync('direct-session-takeover-dialog-choice:persisted');
        await screen.pressByTestIdAsync('external-session-import-target-trigger');
        await screen.pressByTestIdAsync('external-session-import-target:happier.agent.codex/codex');
        expect(screen.getTextContent()).not.toContain('chatFooter.takeoverFactNoAgentStarts');
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-primary');
        expect(execute).toHaveBeenCalledWith({ agent, title: 'Codex' });
        expect(onResolve).toHaveBeenLastCalledWith({ action: null });
    });

    it('says what Continue in a new session does, without a choice to make', async () => {
        const { screen, onResolve } = await renderSheet({
            canTakeOverDirect: false, canTakeOverPersist: false, canImportOnly: true, continuesInNewSession: true, target: undefined,
        });
        expect(screen.getTextContent()).toContain('externalSessions.continueInNewSessionExplanation');
        expect(screen.findByTestId('direct-session-takeover-dialog-choice:import')).toBeNull();
        for (const other of ['takeoverImportOnlyTitle', 'takeoverImportOnlyPrimary', 'takeoverFactNoAgentStarts', 'takeoverNoteNothingChanges']) {
            expect(screen.getTextContent()).not.toContain(other);
        }
        expect(screen.getTextContent()).toContain('externalSessions.operationTitleContinueInNewSession');
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-primary');
        expect(onResolve).toHaveBeenCalledWith({ action: 'import' });
    });

    it('titles the opened sheet with the button the person pressed', async () => {
        const { Modal } = await import('@/modal');
        const { showExternalSessionTakeoverDialog } = await import('./showExternalSessionTakeoverDialog');
        void showExternalSessionTakeoverDialog({
            canTakeOverDirect: false, canTakeOverPersist: false, canImportOnly: true, continuesInNewSession: true,
        });
        expect(Modal.show).toHaveBeenLastCalledWith(expect.objectContaining({
            props: expect.objectContaining({ continuesInNewSession: true }),
            chrome: expect.objectContaining({ title: 'externalSessions.operationTitleContinueInNewSession' }),
        }));
    });

    it('keeps Continue linked visible with the unavailable reason while Take over is selected', async () => {
        const reason = 'Happier cannot verify that this Agent can continue linked.';
        const { screen } = await renderSheet({
            canTakeOverDirect: false, directUnavailableReason: reason,
            canTakeOverPersist: false, canImportOnly: true,
            nativeImport: {
                targets: [{ agent: { pluginId: 'happier.agent.codex', localId: 'codex' }, title: 'Codex' }],
                execute: async () => null,
            },
        });
        const linked = screen.findByTestId('direct-session-takeover-dialog-choice:direct');
        expect(linked).not.toBeNull();
        expect(linked?.props.accessibilityState).toMatchObject({ disabled: true, checked: false });
        expect(screen.findByTestId('direct-session-takeover-dialog-choice:import')).not.toBeNull();
        expect(screen.findByTestId('external-session-import-target-trigger')).not.toBeNull();
        expect(screen.getTextContent()).toContain(reason);
    });

    it('keeps the selected native Agent and shows its typed refusal until the person changes destination', async () => {
        const codex = { pluginId: 'happier.agent.codex', localId: 'codex' };
        const pi = { pluginId: 'happier.agent.ohmypi', localId: 'ohmypi' };
        const message = 'Codex is not installed on Workshop. Choose another Agent.';
        const nativeImport = {
            targets: [{ agent: codex, title: 'Codex' }, { agent: pi, title: 'Oh My Pi' }],
            execute: async (target: { agent: typeof codex }) => target.agent === codex
                ? { failure: { ok: false as const, errorCode: 'agent_cli_missing', error: 'native tool missing' }, message }
                : null,
        };
        const { screen, onResolve } = await renderSheet({
            nativeImport, canTakeOverDirect: false, canTakeOverPersist: false, canImportOnly: true,
            sourceIdentity: { sessionTitle: 'Playback transcript', agentLabel: 'Claude', machineLabel: 'Workshop' },
        });
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-primary');
        expect(onResolve).not.toHaveBeenCalled();
        expect(screen.findByTestId('direct-session-takeover-dialog-refusal')).not.toBeNull();
        expect(screen.getTextContent()).toContain(message);
        expect(screen.getTextContent()).toContain('chatFooter.takeoverNativeImportPrimary {"agent":"Codex"}');
        await screen.pressByTestIdAsync('external-session-import-target-trigger');
        await screen.pressByTestIdAsync('external-session-import-target:happier.agent.ohmypi/ohmypi');
        expect(screen.findByTestId('direct-session-takeover-dialog-refusal')).toBeNull();
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-primary');
        expect(onResolve).toHaveBeenLastCalledWith({ action: null });
    });

    it('names the source Session and Agent in the question subtitle', async () => {
        const setChrome = vi.fn();
        await renderSheet({ setChrome, sourceIdentity: { sessionTitle: 'Playback transcript', agentLabel: 'Claude', machineLabel: 'Workshop' } });
        const subtitle = setChrome.mock.lastCall?.[0]?.subtitle;
        expect(subtitle).toContain('Playback transcript');
        expect(subtitle).toContain('session.transcriptNavigation.agentOnMachine');
        expect(subtitle).toContain('Claude');
        expect(subtitle).toContain('Workshop');
    });

    it('updates the consequence and result when Take over switches between a native Agent and Happier', async () => {
        const agent = { pluginId: 'happier.agent.codex', localId: 'codex' };
        const execute = vi.fn(async () => null);
        const { screen, onResolve } = await renderSheet({
            canImportOnly: true,
            nativeImport: { targets: [{ agent, title: 'Codex' }], execute },
        });
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-choice:persisted');
        expect(screen.getTextContent()).toContain('chatFooter.takeoverFactFullCopy');
        expect(screen.getTextContent()).toContain('chatFooter.takeoverFactShareAndReadOffline');
        await screen.pressByTestIdAsync('external-session-import-target-trigger');
        await screen.pressByTestIdAsync('external-session-import-target:happier.agent.codex/codex');
        expect(screen.getTextContent()).toContain('chatFooter.takeoverNativeImportPrimary {"agent":"Codex"}');
        expect(screen.getTextContent()).toContain('chatFooter.takeoverFactHistoryStaysWithAgent');
        expect(screen.getTextContent()).toContain('chatFooter.takeoverFactNeedsMachineOnline');
        expect(screen.getTextContent()).not.toContain('chatFooter.takeoverFactFullCopy');
        expect(screen.getTextContent()).not.toContain('chatFooter.takeoverFactShareAndReadOffline');
        await screen.pressByTestIdAsync('direct-session-takeover-dialog-primary');
        expect(execute).toHaveBeenCalledWith({ agent, title: 'Codex' });
        expect(onResolve).toHaveBeenLastCalledWith({ action: null });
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
