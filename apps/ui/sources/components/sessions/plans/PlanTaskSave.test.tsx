import { afterEach, describe, expect, it, vi } from 'vitest';
import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { PlanTaskSave } from './PlanTaskSave';
import type { PlanTaskSaveState } from './planTaskSaveState';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(async () => { await standardCleanup(); });

const BUTTONS = ['check', 'new', 'open'] as const;
async function show(state: PlanTaskSaveState) {
    const on = { check: vi.fn(), new: vi.fn(), open: vi.fn() };
    const screen = await renderScreen(<PlanTaskSave state={state} count={3} jobTitle="Sale" onCheck={on.check} onSaveAsNew={on.new} onOpen={on.open} testID="save" />);
    return { screen, on, offered: BUTTONS.filter(name => screen.findByTestId(`save-${name}`)) };
}

describe('PlanTaskSave', () => {
    // Offering a second save while the first may have landed is how a plan's Tasks end up twice.
    it.each<[PlanTaskSaveState, readonly string[]]>([
        [{ kind: 'unsaved' }, []],
        [{ kind: 'saving' }, []],
        [{ kind: 'unsure' }, ['check']],
        [{ kind: 'checking' }, []],
        [{ kind: 'absent' }, []],
        [{ kind: 'refused', reason: 'task_conflict' }, []],
        [{ kind: 'saved', count: 2 }, ['open']],
        [{ kind: 'changed' }, ['new', 'open']],
        [{ kind: 'deleted' }, ['new']],
    ])('offers what fits %j', async (state, expected) => {
        expect((await show(state)).offered).toEqual(expected);
    });

    it('checks the save when the person asks', async () => {
        const { screen, on } = await show({ kind: 'unsure' });
        await pressTestInstanceAsync(screen.findByTestId('save-check')!);
        expect(on.check).toHaveBeenCalledTimes(1);
        expect(on.new).not.toHaveBeenCalled();
    });
});
