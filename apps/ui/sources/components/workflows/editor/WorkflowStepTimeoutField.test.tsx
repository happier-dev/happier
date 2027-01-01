import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { WorkflowStepTimeoutField } from './WorkflowStepInspector';

async function open(stored: number | undefined) {
    const held: { value: number | undefined; writes: number } = { value: stored, writes: 0 };
    let set: (value: number | undefined) => void = () => {};
    function Host(): React.ReactElement {
        const [value, setValue] = React.useState(stored);
        set = setValue;
        return <WorkflowStepTimeoutField testIDPrefix="step" timeoutMs={value}
            onChange={(next) => { held.value = next; held.writes += 1; setValue(next); }} />;
    }
    const screen = await renderScreen(<Host />);
    const shown = () => ({
        amount: screen.findHostByTestId('step-timeout')?.props.value as string | undefined,
        unit: screen.findAllByTestId('step-timeout-unit')[0]?.props.selectedId as string | undefined,
    });
    return { held, screen, shown, replace: (value: number | undefined) => act(async () => set(value)) };
}

describe('a step time limit as a switch, a number and a unit', () => {
    it.each([
        [30_000, '30', 's'],
        [90_000, '90', 's'],
        [900_000, '15', 'min'],
        [5_400_000, '90', 'min'],
        [7_200_000, '2', 'h'],
        [172_800_000, '2', 'd'],
        [1_501, '1501', 'ms'],
    ])('shows a stored %i ms exactly and writes nothing by opening it', async (stored, amount, unit) => {
        const { held, screen, shown } = await open(stored);
        expect(shown()).toEqual({ amount, unit });
        expect(held).toEqual({ value: stored, writes: 0 });
        await screen.pressByTestIdAsync('step-timeout-step.increment');
        expect(shown()).toEqual({ amount: String(Number(amount) + 1), unit });
    });

    it('follows an undo from outside and keeps an unfinished number as typed', async () => {
        const { held, screen, shown, replace } = await open(900_000);
        await act(async () => { screen.changeTextByTestId('step-timeout', '1,5'); });
        expect(held.value).toBe(90_000);
        expect(shown()).toEqual({ amount: '1,5', unit: 'min' });
        await act(async () => { screen.changeTextByTestId('step-timeout', '1,'); });
        expect(held.value).toBeNaN();
        expect(shown().amount).toBe('1,');
        await replace(7_200_000);
        expect(shown()).toEqual({ amount: '2', unit: 'h' });
        await replace(undefined);
        expect(shown().amount).toBeUndefined();
    });
});
