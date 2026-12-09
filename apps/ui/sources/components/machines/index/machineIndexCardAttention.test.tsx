import { describe, expect, it } from 'vitest';

import { renderHook } from '@/dev/testkit';
import type { MachineAttentionEntry } from '@/components/machines/attention/collectMachineAttention';

import { useMachineIndexCardAttention } from './machineIndexCardAttention';

type Item = Readonly<{ key: string; reason: string | null; machine: string }>;
const machineKey = (item: Item) => item.machine;
const entry = (key: string) => ({ key }) as unknown as MachineAttentionEntry;
const sections = (...keys: string[]) => [{ items: keys.map((key): Item => ({ key, reason: null, machine: `m:${key}` })) }];
const useCardAttention = (grid: boolean, subjects: readonly MachineAttentionEntry[], displayed: ReturnType<typeof sections>) =>
    useMachineIndexCardAttention(grid, subjects.map(subject => subject.key), new Map(subjects.map(subject => [subject.key, subject])), displayed, machineKey);

describe('useMachineIndexCardAttention', () => {
    it('reuses the displayed card lookup on detail receipts and updates it with filter and access changes', async () => {
        const cards = sections(...Array.from({ length: 400 }, (_, index) => String(index)));
        const subjects = Array.from({ length: 40 }, (_, index) => entry(`m:${index}`));
        let visits = 0;
        const rows = cards[0]!.items;
        Object.defineProperty(rows, Symbol.iterator, { value: function* () {
            for (let index = 0; index < rows.length; index++) {
                visits++;
                yield rows[index]!;
            }
        } });
        const hook = await renderHook(
            (props: { sections: ReturnType<typeof sections>; subjects: readonly MachineAttentionEntry[] }) =>
                useCardAttention(true, props.subjects, props.sections),
            { initialProps: { sections: cards, subjects } },
        );
        expect(hook.getCurrent().size).toBe(40);
        const changed = { ...subjects[1]!, name: 'Updated disk host' };
        const updated = [subjects[0]!, changed, ...subjects.slice(2)];
        visits = 0;
        await hook.rerender({ sections: cards, subjects: updated });
        expect.soft(visits, 'displayed section visits on one detail receipt').toBe(0);
        expect(hook.getCurrent().get('1')).toBe(changed);
        const offlineFolded = [{ items: rows.slice(1, 40) }];
        await hook.rerender({ sections: offlineFolded, subjects: updated });
        expect(hook.getCurrent().size).toBe(39);
        expect(hook.getCurrent().has('0')).toBe(false);
        await hook.rerender({ sections: sections('1', '45'), subjects: updated });
        expect([...hook.getCurrent().values()]).toEqual([changed]);
        await hook.rerender({ sections: [{ items: [{ ...rows[1]!, reason: 'Access denied' }, rows[45]!] }], subjects: updated });
        expect(hook.getCurrent().size).toBe(0);
    });

    // The anatomy (and so every Collection row) is keyed on this map: a rebuild with the same statements must
    // keep its identity, or each Machine list publication re-renders every row of the fleet.
    it('keeps its identity while the statements are unchanged, in the table and in the grid', async () => {
        const a = entry('m:a');
        const subjects = [a];
        for (const grid of [false, true]) {
            const hook = await renderHook(
                (props: { sections: ReturnType<typeof sections>; subjects: readonly MachineAttentionEntry[] }) =>
                    useCardAttention(grid, props.subjects, props.sections),
                { initialProps: { sections: sections('a', 'b'), subjects } },
            );
            const first = hook.getCurrent();
            await hook.rerender({ sections: sections('a', 'b', 'c'), subjects: [a] });
            expect(hook.getCurrent()).toBe(first);
            if (grid) {
                await hook.rerender({ sections: sections('a', 'b', 'c'), subjects: [a, entry('m:c')] });
                expect([...hook.getCurrent().keys()]).toEqual(['a', 'c']);
            }
        }
    });
});
