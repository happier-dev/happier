import type { CSSProperties } from 'react';

import type { OfficeRect, OfficeTextLook } from '../../office/viewer/adapter.js';

/** The field stands around the text's own box, so the words stay where they are when it opens. */
const FIELD_EDGE = 2;
/** Room for a line or two more in a letter, before anything is typed. */
const LETTER_FIELD = 80;

export function lineStyle(rect: OfficeRect, look: OfficeTextLook | undefined): CSSProperties {
    // A slide's box has its own insets; a paragraph has none, so the field stands where the frame of the pointed paragraph stood (word.css).
    const [above, beside] = look?.padding ? [0, 0] : [5, 14];
    const { top = above, right = beside, bottom = above, left = beside } = look?.padding ?? {};
    const [outAbove, outBeside] = [FIELD_EDGE + above, FIELD_EDGE + beside];
    return {
        left: rect.x - outBeside, top: rect.y - outAbove, width: rect.width + 2 * outBeside, minHeight: Math.max(rect.height, look?.padding ? 0 : LETTER_FIELD) + 2 * outAbove,
        padding: `${top}px ${right}px ${bottom}px ${left}px`,
        ...(look ? {
            fontFamily: look.fontFamily, fontSize: look.fontSize, fontWeight: look.fontWeight,
            fontStyle: look.italic ? 'italic' : undefined, lineHeight: look.lineHeight ? `${look.lineHeight}px` : undefined,
            ...(look.kerning === false ? { fontKerning: 'none', fontVariantLigatures: 'none' } : {}), letterSpacing: look.letterSpacing,
            color: look.color, background: look.background, textAlign: look.align, direction: look.direction,
            alignContent: look.vertical === 'middle' ? 'center' : look.vertical === 'bottom' ? 'end' : undefined,
        } : {}),
    };
}
