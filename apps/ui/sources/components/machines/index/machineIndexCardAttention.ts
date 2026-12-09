import * as React from 'react';

type CardAttentionItem = Readonly<{ reason: unknown }>;
const NO_CARD_ATTENTION: ReadonlySet<string> = new Set();

/** A read/access reason takes precedence over resource attention in a drawn card and in dashboard suppression. */
export function readCardAttentionKey<Item extends CardAttentionItem>(
    item: Item, machineKey: (item: Item) => string | null,
): string | null {
    return item.reason === null ? machineKey(item) : null;
}

/** Membership of the displayed cards that state attention above the dashboard. */
export function useMachineIndexCardAttention<Item extends CardAttentionItem>(
    grid: boolean,
    rankedMembership: ReadonlySet<string>,
    sections: readonly Readonly<{ items: readonly Item[] }>[],
    machineKey: (item: Item) => string | null,
): ReadonlySet<string> {
    const displayedCards = React.useMemo(() => {
        if (!grid) return NO_CARD_ATTENTION;
        const cards = new Set<string>();
        for (const section of sections) {
            for (const item of section.items) {
                const key = readCardAttentionKey(item, machineKey);
                if (key !== null) cards.add(key);
            }
        }
        return cards;
    }, [grid, machineKey, sections]);
    const published = React.useRef(NO_CARD_ATTENTION);
    return React.useMemo(() => {
        const previous = published.current;
        if (displayedCards.size === 0 || rankedMembership.size === 0) {
            published.current = NO_CARD_ATTENTION;
            return published.current;
        }
        const stated = new Set<string>();
        let changed = false;
        for (const key of rankedMembership) {
            if (!displayedCards.has(key)) continue;
            stated.add(key);
            changed ||= !previous.has(key);
        }
        if (changed || stated.size !== previous.size) published.current = stated;
        return published.current;
    }, [displayedCards, rankedMembership]);
}
