import * as React from 'react';

import type { MachineAttentionEntry } from '@/components/machines/attention/collectMachineAttention';

type CardAttentionItem = Readonly<{ key: string; reason: unknown }>;
const NO_CARD_ATTENTION: ReadonlyMap<string, MachineAttentionEntry> = new Map();

function sameStatements(left: ReadonlyMap<string, MachineAttentionEntry>, right: ReadonlyMap<string, MachineAttentionEntry>): boolean {
    if (left.size !== right.size) return false;
    for (const [key, entry] of left) if (right.get(key) !== entry) return false;
    return true;
}

/**
 * The reason each displayed card states above the dashboard (grid only). A read/access reason keeps its
 * existing priority over resource attention. It publishes only a changed statement: the index anatomy
 * (and so every Collection row) is keyed on this map, and Machine list publications rebuild the sections
 * far more often than a card's statement changes.
 */
export function useMachineIndexCardAttention<Item extends CardAttentionItem>(
    grid: boolean,
    rankedKeys: readonly string[],
    entriesByKey: ReadonlyMap<string, MachineAttentionEntry>,
    sections: readonly Readonly<{ items: readonly Item[] }>[],
    machineKey: (item: Item) => string | null,
): ReadonlyMap<string, MachineAttentionEntry> {
    const published = React.useRef(NO_CARD_ATTENTION);
    const displayedCards = React.useMemo(() => {
        if (!grid) return null;
        const cards = new Map<string, string>();
        for (const section of sections) {
            for (const item of section.items) {
                if (item.reason !== null) continue;
                const key = machineKey(item);
                if (key !== null) cards.set(key, item.key);
            }
        }
        return cards;
    }, [grid, machineKey, sections]);
    const next = React.useMemo(() => {
        if (!displayedCards) return NO_CARD_ATTENTION;
        const stated = new Map<string, MachineAttentionEntry>();
        for (const key of rankedKeys) {
            const cardKey = displayedCards.get(key);
            const entry = entriesByKey.get(key);
            if (cardKey !== undefined && entry) stated.set(cardKey, entry);
        }
        return stated;
    }, [displayedCards, entriesByKey, rankedKeys]);
    if (next !== published.current && !sameStatements(next, published.current)) published.current = next;
    return published.current;
}
