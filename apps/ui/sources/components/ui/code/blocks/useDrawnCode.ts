import * as React from 'react';
import {
    HAPPIER_DRAWN_TEXT_CHARACTERS,
    readHappierTextHead,
    type FindTextRange,
} from '@happier-dev/plugin-ui/presentation';

export type DrawnCode = Readonly<{
    /** The part of the code to draw: all of it, unless it is longer than one surface draws at once. */
    drawn: string;
    /** What the frame says beneath a part, and how the person draws the next one. Null when all of it is drawn. */
    rest: Readonly<{ shown: number; total: number; last: boolean; showMore: () => void }> | null;
}>;

/** Both code views draw long code a part at a time; copying always takes the whole code. */
export function useDrawnCode(
    code: string,
    findRanges: readonly FindTextRange[] | undefined,
    firstPartCharacters = HAPPIER_DRAWN_TEXT_CHARACTERS,
): DrawnCode {
    const [asked, setAsked] = React.useState({ head: '', parts: 1 });
    // Another value starts from its beginning. The same one keeps what the person opened while its end still arrives
    // or settles, so only the first part decides.
    const parts = asked.parts > 1 && code.startsWith(asked.head) ? asked.parts : 1;
    // The match Find is on is always drawn, so it can be reached.
    const current = code.length > HAPPIER_DRAWN_TEXT_CHARACTERS ? findRanges?.find(range => range.current)?.end ?? 0 : 0;
    const shownParts = Math.max(parts, Math.ceil(current / HAPPIER_DRAWN_TEXT_CHARACTERS));
    const length = shownParts === 1 && current === 0 ? firstPartCharacters : shownParts * HAPPIER_DRAWN_TEXT_CHARACTERS;
    const drawn = React.useMemo(() => readHappierTextHead(code, length), [code, length]);
    const showMore = React.useCallback(
        () => setAsked({ head: readHappierTextHead(code, HAPPIER_DRAWN_TEXT_CHARACTERS), parts: shownParts + 1 }),
        [code, shownParts],
    );
    return React.useMemo(() => ({
        drawn,
        rest: drawn.length < code.length ? {
            shown: drawn.length, total: code.length, showMore,
            last: (shownParts + 1) * HAPPIER_DRAWN_TEXT_CHARACTERS >= code.length,
        } : null,
    }), [code.length, drawn, showMore, shownParts]);
}
