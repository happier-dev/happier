import { afterEach, describe, expect, it, vi } from 'vitest';
import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { PlanTaskSave } from './PlanTaskSave';
import type { PlanTaskSaveState } from './planTaskSaveState';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(async () => { await standardCleanup(); });

const BUTTONS = ['check', 'compare', 'new', 'open', 'change-use', 'change-leave'] as const;
const CHANGE = {
    added: Array.from({ length: 7 }, (_, index) => ({ id: `new-${index}`, title: `New ${index}`, phase: 'Build' })),
    addedPhases: [], gone: [{ id: 'gone', title: 'Old step' }], goesOn: [{ id: 'on', title: 'Begun step' }], rearranged: 0,
};
async function show(state: PlanTaskSaveState) {
    const on = { check: vi.fn(), new: vi.fn(), open: vi.fn(), compare: vi.fn(), use: vi.fn(), leave: vi.fn() };
    const screen = await renderScreen(<PlanTaskSave state={state} count={3} jobTitle="Sale" onCheck={on.check} onSaveAsNew={on.new} onOpen={on.open} onCompare={on.compare}
        onUseNewVersion={on.use} onLeaveChange={on.leave} testID="save" />);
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
        [{ kind: 'changed' }, ['compare', 'new', 'open']],
        [{ kind: 'changed', look: 'failed' }, ['compare', 'new', 'open']],
        [{ kind: 'changed', change: CHANGE }, ['change-use', 'change-leave']],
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

    it('names what the new version adds, drops and leaves alone before it is used', async () => {
        const { screen, on } = await show({ kind: 'changed', change: CHANGE });
        const words = () => screen.getTextContent();
        for (const title of ['New 0', 'New 4', 'Old step', 'Begun step']) expect(words()).toContain(title);
        expect(words()).not.toContain('New 6');
        await pressTestInstanceAsync(screen.findByTestId('save-change-new-more')!);
        expect(words()).toContain('New 6');
        expect(on.use).not.toHaveBeenCalled();
        await pressTestInstanceAsync(screen.findByTestId('save-change-use')!);
        expect(on.use).toHaveBeenCalledTimes(1);
    });
});
