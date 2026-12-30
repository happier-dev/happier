import type { InboxItem } from '../inboxItems';

/** One card of a Needs you section: the rows an Agent looks into together, or the section's other rows. */
export type InvestigatedPart<Section, Investigation> = Readonly<{
    section: Section;
    items: readonly InboxItem[];
    investigation: Investigation | null;
    /** The part under the section's heading; the ones after it follow without one. */
    leads: boolean;
    /** Every row under the heading. */
    all: readonly InboxItem[];
}>;

/** The rows of one investigation stand together at the head of the section that holds its first one, wherever they came from. */
export function groupInvestigatedRows<Section extends Readonly<{ items: readonly InboxItem[] }>, Investigation extends Readonly<{ itemKeys: readonly string[] }>>(
    sections: readonly Section[], investigations: readonly Investigation[],
): readonly InvestigatedPart<Section, Investigation>[] {
    const rows = sections.flatMap(section => section.items);
    const owner = new Map(investigations.flatMap(investigation => investigation.itemKeys.map(key => [key, investigation] as const)));
    const placed = new Set<Investigation>();
    return sections.flatMap(section => {
        const groups = [...new Set(section.items.flatMap(item => owner.get(item.key) ?? []))].filter(group => !placed.has(group));
        const parts = groups.map(investigation => {
            placed.add(investigation);
            return { investigation: investigation as Investigation | null, items: rows.filter(item => owner.get(item.key) === investigation) };
        });
        const rest = section.items.filter(item => !owner.has(item.key));
        if (rest.length > 0) parts.push({ investigation: null, items: rest });
        const all = parts.flatMap(part => part.items);
        return parts.map((part, index) => ({ ...part, section, leads: index === 0, all }));
    });
}
