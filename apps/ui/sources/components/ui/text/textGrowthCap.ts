import * as React from 'react';

/**
 * The largest system text-size multiplier the words inside it take (`maxFontSizeMultiplier`), for a host that draws bar
 * chrome. `Text` reads it, and a host that sizes itself from the text size caps its arithmetic with `capHostFontScale`,
 * so the drawn words and the room made for them agree. Unset everywhere else: text grows without limit.
 */
export const TextGrowthCapContext = React.createContext<number | undefined>(undefined);

export function capHostFontScale(fontScale: number, cap: number | undefined): number {
    return cap === undefined ? fontScale : Math.min(fontScale, cap);
}
