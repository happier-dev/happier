import { afterEach, expect, it, vi } from 'vitest';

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

const { SessionRunningProgramsPill } = await import('./SessionRunningProgramsPill');

afterEach(standardCleanup);

it('keeps Stop pending for the selected program and presents the daemon refusal on that row', async () => {
    const failure = { status: 'denied', reasonCode: 'unknown_inventory_entry' };
    let settle!: (value: typeof failure) => void;
    const onStop = vi.fn(() => new Promise<typeof failure>(resolve => { settle = resolve; }));
    const programs = [
        { id: 'target', name: 'Selected worker', status: 'running' as const },
        { id: 'other', name: 'Other worker', status: 'running' as const },
    ];
    const screen = await renderScreen(<SessionRunningProgramsPill programs={programs} open onStop={onStop} />);
    await screen.pressByTestIdAsync('session-program-stop-target');

    expect(onStop).toHaveBeenCalledExactlyOnceWith(programs[0]);
    expect(screen.findHostByTestId('session-program-stop-target')?.props.accessibilityState).toMatchObject({ busy: true, disabled: true });
    await screen.pressByTestIdAsync('session-program-stop-target');
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(screen.findByTestId('session-program-stop-other')?.props.disabled).toBe(false);

    await act(async () => { settle(failure); });
    expect(screen.findByTestId('session-program-action-failure-target')).not.toBeNull();
    expect(screen.findByTestId('session-program-action-failure-other')).toBeNull();
    expect(screen.getTextContent()).toContain(t('localServices.actions.failure.unavailable'));
    expect(screen.findByTestId('session-program-stop-target')?.props.disabled).toBe(false);
    expect(screen.findByTestId('session-program-action-failure-target.action')).not.toBeNull();

    await screen.update(<SessionRunningProgramsPill programs={[{ ...programs[0], canStop: false }]} open onStop={onStop} />);

    expect(screen.findByTestId('session-program-action-failure-target')).not.toBeNull();
    expect.soft(screen.findByTestId('session-program-action-failure-target.action')).toBeNull();
    expect.soft(screen.findByTestId('session-program-stop-target')).toBeNull();
    expect.soft(screen.findByTestId('session-running-programs-stop-all')).toBeNull();
    expect(onStop).toHaveBeenCalledTimes(1);
});
