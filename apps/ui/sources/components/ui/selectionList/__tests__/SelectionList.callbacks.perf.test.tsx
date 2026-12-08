import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import type { SelectionListOption, SelectionListStep } from '../_types';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true, memoizeItems: true, renderItemLimit: 8 });
});

describe('SelectionList row render cost', () => {
    it('keeps unchanged window rows quiet when the host changes callbacks, and invokes the current callback', async () => {
        const { SelectionList } = await import('../SelectionList');
        const labels = new Map<string, number>();
        const options: SelectionListOption[] = Array.from({ length: 476 }, (_, index) => ({
            id: `machine-${index}`, label: `Machine ${index}`,
            renderLabel: () => { labels.set(`machine-${index}`, (labels.get(`machine-${index}`) ?? 0) + 1); return `Machine ${index}`; },
        }));
        const rootStep: SelectionListStep = { id: 'machines', sections: [{ kind: 'static', id: 'fleet', options, virtualization: 'force' }] };
        const oldSelect = vi.fn();
        const currentSelect = vi.fn();
        const close = () => {};
        const screen = await renderScreen(<SelectionList rootStep={rootStep} onSelect={oldSelect} onRequestClose={close}
            disableTransitions keyboardHintsEnabled={false} testID="picker-perf" />);
        expect(labels.size).toBeGreaterThan(0);
        expect(labels.size).toBeLessThanOrEqual(8);
        labels.clear();
        await screen.update(<SelectionList rootStep={rootStep} onSelect={currentSelect} onRequestClose={close}
            disableTransitions keyboardHintsEnabled={false} testID="picker-perf" />);
        expect([...labels.values()].reduce((sum, count) => sum + count, 0)).toBe(0);
        await screen.pressByTestId('picker-perf:machines:option:machine-0');
        expect(currentSelect).toHaveBeenCalledWith('machine-0', expect.objectContaining({ id: 'machine-0' }));
        expect(oldSelect).not.toHaveBeenCalled();
        labels.clear();
        const changedOptions = options.map(option => option.id === 'machine-1' ? { ...option, disabled: true } : option);
        const changedStep: SelectionListStep = { ...rootStep, sections: [{ kind: 'static', id: 'fleet', options: changedOptions, virtualization: 'force' }] };
        await screen.update(<SelectionList rootStep={changedStep} onSelect={currentSelect} onRequestClose={close}
            disableTransitions keyboardHintsEnabled={false} testID="picker-perf" />);
        expect([...labels.keys()]).toEqual(['machine-1']);
        await screen.unmount();
    }, 240_000);
});
