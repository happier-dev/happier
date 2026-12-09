import { describe, expect, it } from 'vitest';

import { renderHook } from '@/dev/testkit';

import { useMachineIndexCardAttention } from './machineIndexCardAttention';

type Item = Readonly<{ key: string; reason: string | null; machine: string }>;
const machineKey = (item: Item) => item.machine;
const sections = (...keys: string[]) => [{ items: keys.map((key): Item => ({ key, reason: null, machine: `m:${key}` })) }];
const useCardAttention = (grid: boolean, subjects: ReadonlySet<string>, displayed: ReturnType<typeof sections>) =>
    useMachineIndexCardAttention(grid, subjects, displayed, machineKey);

describe('useMachineIndexCardAttention', () => {
    it('reuses the displayed card lookup as ranked membership changes and updates it with filter and access changes', async () => {
        const cards = sections(...Array.from({ length: 400 }, (_, index) => String(index)));
        const subjects = new Set(Array.from({ length: 40 }, (_, index) => `m:${index}`));
        let visits = 0;
        const rows = cards[0]!.items;
        Object.defineProperty(rows, Symbol.iterator, { value: function* () {
            for (let index = 0; index < rows.length; index++) {
                visits++;
                yield rows[index]!;
            }
        } });
        const hook = await renderHook(
            (props: { sections: ReturnType<typeof sections>; subjects: ReadonlySet<string> }) =>
                useCardAttention(true, props.subjects, props.sections),
            { initialProps: { sections: cards, subjects } },
        );
        expect(hook.getCurrent().size).toBe(40);
        const updated = new Set([...subjects].filter(key => key !== 'm:39'));
        updated.add('m:45');
        visits = 0;
        await hook.rerender({ sections: cards, subjects: updated });
        expect.soft(visits, 'displayed section visits on a membership change').toBe(0);
        expect(hook.getCurrent().has('m:39')).toBe(false);
        expect(hook.getCurrent().has('m:45')).toBe(true);
        const offlineFolded = [{ items: rows.slice(1, 40) }];
        await hook.rerender({ sections: offlineFolded, subjects: updated });
        expect(hook.getCurrent().size).toBe(38);
        expect(hook.getCurrent().has('m:0')).toBe(false);
        await hook.rerender({ sections: sections('1', '45'), subjects: updated });
        expect([...hook.getCurrent().values()]).toEqual(['m:1', 'm:45']);
        await hook.rerender({ sections: [{ items: [{ ...rows[1]!, reason: 'Access denied' }, rows[45]!] }], subjects: updated });
        expect([...hook.getCurrent()]).toEqual(['m:45']);
    });

    it('keeps its identity while the statements are unchanged, in the table and in the grid', async () => {
        const subjects = new Set(['m:a']);
        for (const grid of [false, true]) {
            const hook = await renderHook(
                (props: { sections: ReturnType<typeof sections>; subjects: ReadonlySet<string> }) =>
                    useCardAttention(grid, props.subjects, props.sections),
                { initialProps: { sections: sections('a', 'b'), subjects } },
            );
            const first = hook.getCurrent();
            await hook.rerender({ sections: sections('a', 'b', 'c'), subjects: new Set(['m:a']) });
            expect(hook.getCurrent()).toBe(first);
            if (grid) {
                await hook.rerender({ sections: sections('a', 'b', 'c'), subjects: new Set(['m:a', 'm:c']) });
                expect([...hook.getCurrent().keys()]).toEqual(['m:a', 'm:c']);
            }
        }
    });
});
