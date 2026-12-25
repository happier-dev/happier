import { afterEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';

import type { SessionRunningProgramItem } from './SessionRunningProgramsPill';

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


it('marks the active Stop all targets busy and presents only the exact row refusal after a partial stop', async () => {
    const programs = [
        { id: 'target', name: 'Selected worker', status: 'running' as const },
        { id: 'other', name: 'Other worker', status: 'running' as const },
    ];
    const failure = { status: 'denied', reasonCode: 'unknown_inventory_entry' };
    const results = new Map<string, (value: { status: string; reasonCode?: string }) => void>();
    const onStop = vi.fn((program: SessionRunningProgramItem) => new Promise(resolve => { results.set(program.id, resolve); }));
    const screen = await renderScreen(<SessionRunningProgramsPill programs={programs} open onStop={onStop} />);
    await screen.pressByTestIdAsync('session-running-programs-stop-all');
    expect(onStop.mock.calls.map(([program]) => program.id)).toEqual(['target', 'other']);
    expect(screen.findByTestId('session-running-programs-stop-all')?.props.disabled).toBe(true);
    expect(screen.findHostByTestId('session-program-stop-target')?.props.accessibilityState).toMatchObject({ busy: true, disabled: true });
    expect(screen.findHostByTestId('session-program-stop-other')?.props.accessibilityState).toMatchObject({ busy: true, disabled: true });

    await act(async () => { results.get('other')!({ status: 'succeeded' }); });
    expect(screen.findByTestId('session-program-stop-other')?.props.disabled).toBe(false);
    expect(screen.findByTestId('session-running-programs-stop-all')?.props.disabled).toBe(true);
    await act(async () => { results.get('target')!(failure); });
    expect(screen.getTextContent()).toContain(t('localServices.actions.failure.unavailable'));
    expect(screen.findByTestId('session-program-action-failure-target')).not.toBeNull();
    expect(screen.findByTestId('session-program-action-failure-other')).toBeNull();
    expect(screen.findByTestId('session-running-programs-stop-all')?.props.disabled).toBe(false);
});
