vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen, flushHookEffects } from '@/dev/testkit';
import { queryRanges, sameQueryMarks } from '@/components/ui/text/queryRanges';
import { buildCommandPaletteSelectionListSections } from '@/components/appShell/commandPalette/buildCommandPaletteSelectionListSections';
import type { Command } from '@/components/appShell/commandPalette/types';
import { CommandMenu } from '@/components/ui/commandMenu/CommandMenu';
import type { CommandMenuItem } from '@/components/ui/commandMenu/commandMenuTypes';
import { SelectionListSearchHeader } from '@/components/ui/selectionList/SelectionListSearchHeader';

describe('W26-M Global Search / Command Palette / Memory UI cost contracts', () => {
    it('sameQueryMarks reuses compiled RegExp across 200 titles on a keystroke refinement', () => {
        const titles = Array.from({ length: 200 }, (_, index) =>
            index === 42 ? 'Search conversations across machines' : `Command entry number ${index}`,
        );
        const OriginalRegExp = globalThis.RegExp;
        let regexpConstructions = 0;
        const CountingRegExp = new Proxy(OriginalRegExp, {
            construct(target, args, newTarget) {
                regexpConstructions += 1;
                return Reflect.construct(target, args, newTarget);
            },
        });

        vi.stubGlobal('RegExp', CountingRegExp);
        try {
            let changed = 0;
            for (const title of titles) {
                if (!sameQueryMarks(title, 'se', 'sea')) changed += 1;
            }
            expect(changed).toBe(1);
            // Previously compiled 2 RegExps per title (400 total). Cached literal regexes compile <= 2.
            expect(regexpConstructions).toBeLessThanOrEqual(2);
        } finally {
            vi.unstubAllGlobals();
        }
        // Parity check: Unicode case-insensitive match still produces identical UTF-16 ranges.
        expect(queryRanges('Search Résumé', 'résumé')).toEqual([{ start: 7, end: 13, current: false }]);
    });

    it('buildCommandPaletteSelectionListSections retains unchanged section descriptors across keystroke refinements', () => {
        const commands: Command[] = [
            ...Array.from({ length: 60 }, (_, index) => ({
                id: `nav:${index}`,
                title: `Navigate view ${index}`,
                category: 'Navigation',
                action: () => {},
            })),
            ...Array.from({ length: 60 }, (_, index) => ({
                id: `act:${index}`,
                title: index === 0 ? 'Search workspace files' : `Action item ${index}`,
                category: 'Actions',
                action: () => {},
            })),
        ];

        const first = buildCommandPaletteSelectionListSections(commands, undefined, 'se', undefined, false);
        const second = buildCommandPaletteSelectionListSections(commands, first, 'sea', undefined, false);

        expect(second).toHaveLength(2);
        // Navigation has zero matches for 'se' or 'sea': its section descriptor must retain exact identity.
        expect(second[0]).toBe(first[0]);
        // Actions had 'Search workspace files' change highlight length ('se' -> 'sea').
        expect(second[1]).not.toBe(first[1]);

        // An unrelated keystroke refinement where neither category's highlights change retains the whole array.
        const third = buildCommandPaletteSelectionListSections(commands, second, 'seax', undefined, false);
        const fourth = buildCommandPaletteSelectionListSections(commands, third, 'seaxy', undefined, false);
        expect(fourth).toBe(third);
    });

    it('closed CommandMenu does not build option rows or invoke renderRow', async () => {
        const renderRow = vi.fn(() => React.createElement('View'));
        const items: CommandMenuItem[] = Array.from({ length: 120 }, (_, index) => ({
            id: `item-${index}`,
            label: `Item ${index}`,
            group: index < 60 ? 'Recent' : 'All',
            renderRow,
        }));

        const screen = await renderScreen(
            React.createElement(CommandMenu, {
                open: false,
                anchor: { kind: 'rect', rect: { left: 0, top: 0, width: 1, height: 1 } },
                query: '',
                items,
                selectedIndex: 0,
                onMoveUp: () => {},
                onMoveDown: () => {},
                onSelect: () => {},
                onRequestClose: () => {},
            }),
        );
        await flushHookEffects();
        expect(renderRow).toHaveBeenCalledTimes(0);
        await screen.unmount();
    });

    it('SelectionListSearchHeader keeps one stable web keydown listener across keystroke onKeyPress identity changes', async () => {
        let addCount = 0;
        let removeCount = 0;
        const listeners = new Set<(event: KeyboardEvent) => void>();
        const fakeInputNode = {
            addEventListener: (_type: string, listener: (event: KeyboardEvent) => void) => {
                addCount += 1;
                listeners.add(listener);
            },
            removeEventListener: (_type: string, listener: (event: KeyboardEvent) => void) => {
                removeCount += 1;
                listeners.delete(listener);
            },
        };

        const seenKeys: string[] = [];

        const screen = await renderScreen(
            React.createElement(SelectionListSearchHeader, {
                value: '',
                onChangeText: () => {},
                placeholder: 'Search',
                canPop: false,
                onKeyPress: (event) => {
                    seenKeys.push(`v0:${('key' in event ? event.key : event.nativeEvent?.key) ?? ''}`);
                },
            }),
            {
                createNodeMock: (element) => (element.type === 'TextInput' ? fakeInputNode : null),
            },
        );
        await flushHookEffects();

        for (let step = 1; step <= 5; step += 1) {
            await screen.update(
                React.createElement(SelectionListSearchHeader, {
                    value: 'hello'.slice(0, step),
                    onChangeText: () => {},
                    placeholder: 'Search',
                    canPop: false,
                    onKeyPress: (event) => {
                        seenKeys.push(`v${step}:${('key' in event ? event.key : event.nativeEvent?.key) ?? ''}`);
                    },
                }),
            );
            await flushHookEffects();
        }

        // Dispatch a keydown through the retained listener and prove it reaches the LATEST callback (v5).
        for (const listener of listeners) {
            listener({
                key: 'ArrowDown',
                isComposing: false,
                metaKey: false,
                ctrlKey: false,
                altKey: false,
                shiftKey: false,
                preventDefault: () => {},
                stopPropagation: () => {},
            } as KeyboardEvent);
        }

        expect(seenKeys).toEqual(['v5:ArrowDown']);
        // Previously tore down & re-added the DOM listener on every keystroke (addCount === 6, removeCount === 5).
        expect(addCount).toBe(1);
        expect(removeCount).toBe(0);
        await screen.unmount();
    });
});
