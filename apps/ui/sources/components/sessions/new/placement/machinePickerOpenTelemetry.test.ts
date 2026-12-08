// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

import { syncReliabilityTelemetry } from '@/sync/runtime/syncReliabilityTelemetry';

import { startMachinePickerOpenTelemetry } from './machinePickerOpenTelemetry';

afterEach(() => {
    syncReliabilityTelemetry.reset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

it('reports one budget warning after an open picker has laid out a real machine option for two frames', async () => {
    const scheduled = new Map<number, FrameRequestCallback>();
    let latest = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        scheduled.set(++latest, callback);
        return latest;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => scheduled.delete(id));
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const nextFrame = () => {
        const ready = [...scheduled.values()];
        scheduled.clear();
        for (const callback of ready) callback(performance.now());
    };
    const root = document.createElement('div');
    document.body.append(root);
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue({ height: 100 } as DOMRect);
    const cancelled = startMachinePickerOpenTelemetry();
    cancelled.observe(root);
    cancelled.cancel();
    nextFrame();
    expect(warn).not.toHaveBeenCalled();

    const opened = startMachinePickerOpenTelemetry();
    const disconnect = opened.observe(root);
    nextFrame();
    expect(syncReliabilityTelemetry.recentEvents()).toHaveLength(0);

    const row = document.createElement('div');
    row.dataset.testid = 'new-session-machine-option:fixture';
    root.append(row);
    await Promise.resolve();
    clock.mockReturnValue(8300);
    nextFrame();
    expect(warn).not.toHaveBeenCalled();
    nextFrame();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(syncReliabilityTelemetry.recentEvents()).toMatchObject([{
        name: 'ui.machinePicker.ready',
        fields: { durationMs: 8300, budgetMs: 8257.9, status: 'over_budget' },
    }]);
    disconnect();
});
