import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal, {
        maxHeight: 480,
        maxWidth: 360,
        placement: 'bottom',
    }),
);
const modal = await vi.hoisted(async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
        renderCustomModals: true,
    }),
);
vi.mock('@/modal', () => modal.module);

afterEach(() => {
    modal.spies.confirm.mockClear();
    modal.spies.alert.mockClear();
    standardCleanup();
});

const { SessionRunningProgramsPill } = await import('./SessionRunningProgramsPill');
const { DetailsTabHeaderActionsCompactContext } = await import('@/components/appShell/panes/details/header/DetailsTabHeader');
import type { SessionRunningProgramItem } from './SessionRunningProgramsPill';

const httpProgram: SessionRunningProgramItem = {
    id: 'bg:sess-1:term-1:4101',
    name: 'vite',
    command: 'vite --port 5173',
    pid: 4101,
    uptimeMs: 185_000,
    status: 'running',
    ports: [5173],
    previewUrl: 'http://127.0.0.1:5173/',
};

const workerProgram: SessionRunningProgramItem = {
    id: 'bg:sess-1:term-1:4102',
    name: 'tsc --watch',
    command: 'tsc --watch',
    pid: 4102,
    uptimeMs: 42_000,
    status: 'running',
};

const exitedErrorProgram: SessionRunningProgramItem = {
    id: 'bg:sess-1:term-1:4103',
    name: 'postgres',
    command: 'postgres -D ./data',
    pid: 4103,
    status: 'exited_error',
    exitCode: 1,
    ports: [5432],
    outputTerminal: { kind: 'terminal_view', machineId: 'machine-1', terminalId: 'terminal-1', terminalKey: 'database', cwd: '/repo', sessionId: 'sess-1' },
};

describe('SessionRunningProgramsPill', () => {
    it.each([0, 1])('presents passive recorded exits alongside %i live programs without mounting details', async runningCount => {
        const screen = await renderScreen(<SessionRunningProgramsPill programs={[]}
            summary={{ runningCount, exitedCount: 1, ports: [] }} />);
        expect(screen.findByTestId('session-running-programs-pill')).not.toBeNull();
        expect(screen.getTextContent()).toContain('exited');
        expect(screen.findByTestId('session-running-programs-pill')?.props.accessibilityLabel).toContain('1 exited');
        expect(screen.findByTestId('session-running-programs-popover')).toBeNull();
    });

    it('gives its words to the title while the header is short of room, and still says them to a screen reader', async () => {
        const pill = <SessionRunningProgramsPill programs={[]} summary={{ runningCount: 3, exitedCount: 0, ports: [5173] }} />;
        const screen = await renderScreen(pill);
        expect(screen.getTextContent()).toContain('running');
        const label = screen.findByTestId('session-running-programs-pill')?.props.accessibilityLabel;

        await screen.update(<DetailsTabHeaderActionsCompactContext.Provider value>{pill}</DetailsTabHeaderActionsCompactContext.Provider>);
        expect(screen.getTextContent()).toBe('3');
        expect(screen.findByTestId('session-running-programs-pill')?.props.accessibilityLabel).toBe(label);
    });

    it('renders hidden when no programs are running', async () => {
        const screen = await renderScreen(
            <SessionRunningProgramsPill programs={[]} />,
        );
        expect(screen.findByTestId('session-running-programs-pill')).toBeNull();
    });

    it('renders compact pill and opens popover with Open preview (HTTP only), direct Stop (no confirm modal), Restart, and Stop all', async () => {
        const onOpenPreview = vi.fn();
        const onStop = vi.fn().mockResolvedValue({ status: 'succeeded' });
        const onRestart = vi.fn();

        const screen = await renderScreen(
            <SessionRunningProgramsPill
                programs={[httpProgram, workerProgram]}
                onOpenPreview={onOpenPreview}
                onStop={onStop}
                onRestart={onRestart}
            />,
        );

        const pill = screen.findByTestId('session-running-programs-pill');
        expect(pill).not.toBeNull();
        expect(screen.getTextContent()).toContain('2');
        expect(screen.getTextContent()).toContain(':5173');

        // Popover body is not mounted while closed.
        expect(screen.findByTestId('session-running-programs-popover')).toBeNull();

        await act(async () => {
            await screen.pressByTestIdAsync('session-running-programs-pill');
        });

        expect(screen.findByTestId('session-running-programs-popover')).not.toBeNull();
        const text = screen.getTextContent();
        expect(text).toContain('vite');
        expect(text).toContain('PID 4101');
        expect(text).toContain('tsc --watch');
        expect(text).toContain('PID 4102');

        // Open preview is present ONLY for the HTTP listener, not for the non-listening worker.
        expect(screen.findByTestId(`session-program-open-preview-${httpProgram.id}`)).not.toBeNull();
        expect(screen.findByTestId(`session-program-open-preview-${workerProgram.id}`)).toBeNull();

        await act(async () => {
            await screen.pressByTestIdAsync(`session-program-open-preview-${httpProgram.id}`);
        });
        expect(onOpenPreview).toHaveBeenCalledTimes(1);
        expect(onOpenPreview).toHaveBeenCalledWith(httpProgram);

        // Stop invokes onStop directly with ZERO confirmation modal.
        await act(async () => {
            await screen.pressByTestIdAsync(`session-program-stop-${workerProgram.id}`);
        });
        expect(onStop).toHaveBeenCalledTimes(1);
        expect(onStop).toHaveBeenCalledWith(workerProgram);
        expect(modal.spies.confirm).not.toHaveBeenCalled();

        // A running row stays one line: Restart belongs only to a program that has exited.
        expect(screen.findByTestId(`session-program-restart-${httpProgram.id}`)).toBeNull();
        expect(screen.findByTestId(`session-program-restart-${workerProgram.id}`)).toBeNull();

        onStop.mockClear();
        await act(async () => {
            await screen.pressByTestIdAsync('session-running-programs-stop-all');
        });
        expect(onStop.mock.calls).toEqual([[httpProgram], [workerProgram]]);
        expect(modal.spies.confirm).not.toHaveBeenCalled();
    });

    it('renders empty explanation when force-opened from menu with 0 programs', async () => {
        const screen = await renderScreen(
            <SessionRunningProgramsPill programs={[]} forceOpenEmpty open />,
        );
        expect(screen.findByTestId('session-running-programs-empty')).not.toBeNull();
        expect(screen.findByTestId('session-running-programs-stop-all')).toBeNull();
    });

    it('renders disconnected state with last-seen summary and disabled actions', async () => {
        const onStop = vi.fn();
        const screen = await renderScreen(
            <SessionRunningProgramsPill
                programs={[httpProgram, workerProgram]}
                connectionState="disconnected"
                lastSeenAt={Date.now() - 240_000}
                open
                onStop={onStop}
            />,
        );

        expect(screen.findByTestId('session-running-programs-disconnected')).not.toBeNull();
        expect(screen.getTextContent()).toContain('2');
        const stopBtn = screen.findByTestId(`session-program-stop-${httpProgram.id}`);
        expect(stopBtn?.props.disabled).toBe(true);
        const stopAllBtn = screen.findByTestId('session-running-programs-stop-all');
        expect(stopAllBtn?.props.disabled).toBe(true);
    });

    it('renders exited-error row with exit code, Show output, and Restart', async () => {
        const onShowOutput = vi.fn();
        const onRestart = vi.fn();
        const unknownExit = { ...exitedErrorProgram, id: 'exit-without-code', name: 'worker', exitCode: undefined };
        const screen = await renderScreen(
            <SessionRunningProgramsPill
                programs={[{ ...exitedErrorProgram, exitCode: 23 }, unknownExit]}
                open
                onShowOutput={onShowOutput}
                onRestart={onRestart}
            />,
        );

        const text = screen.getTextContent();
        expect(text).toContain('postgres');
        expect(text).toContain(t('localServices.runningPrograms.exitedWithCode', { code: 23 }));
        expect(text).not.toContain(t('localServices.runningPrograms.exitedWithCode', { code: 1 }));

        await act(async () => {
            await screen.pressByTestIdAsync(`session-program-show-output-${exitedErrorProgram.id}`);
        });
        expect(onShowOutput).toHaveBeenCalledTimes(1);
        expect(onShowOutput).toHaveBeenCalledWith(expect.objectContaining({ id: exitedErrorProgram.id, exitCode: 23 }));

        await act(async () => {
            await screen.pressByTestIdAsync(`session-program-restart-${exitedErrorProgram.id}`);
        });
        expect(onRestart).toHaveBeenCalledTimes(1);
        expect(onRestart).toHaveBeenCalledWith(expect.objectContaining({ id: exitedErrorProgram.id, exitCode: 23 }));
    });

    it('omits the PID segment whenever pid is undefined or <= 0 and never renders "PID 0"', async () => {
        const noPidProgram: SessionRunningProgramItem = {
            id: 'bg:sess-1:nopid',
            name: 'api-server',
            uptimeMs: 65_000,
            status: 'running',
            ports: [3000],
        };
        const zeroPidProgram: SessionRunningProgramItem = {
            id: 'bg:sess-1:zeropid',
            name: 'worker',
            pid: 0,
            status: 'running',
        };

        const screen = await renderScreen(
            <SessionRunningProgramsPill
                programs={[noPidProgram, zeroPidProgram]}
                open
            />,
        );

        const text = screen.getTextContent();
        expect(text).toContain('api-server');
        expect(text).toContain('worker');
        expect(text).not.toContain('PID 0');
        expect(text).not.toContain('PID undefined');
    });

    it('renders popover header and mixed running + exited pill summary matching the design lab', async () => {
        const screen = await renderScreen(
            <SessionRunningProgramsPill
                programs={[httpProgram, exitedErrorProgram]}
                open
                onOpenPreview={vi.fn()}
                onShowOutput={vi.fn()}
                onRestart={vi.fn()}
                onStop={vi.fn()}
            />,
        );

        const text = screen.getTextContent();
        expect(text).toContain('1 running');
        expect(text).toContain('1 exited');
        expect(text).toContain('Running programs');
    });
});
