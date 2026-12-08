/**
 * The pass face's proportions and printed link, shared by the live pass (`SupporterPass`) and its
 * vector export (`renderPassSvg`) so the two never drift apart.
 */

/**
 * Which numbered card this is. A Contributor card carries its own number sequence (earned by a
 * merged pull request) and points at the contributors page instead of a supporter page.
 */
export type SupporterPassCard = 'supporter' | 'contributor';

/** The wordmark is the product's logotype, printed on the object like the mark beside it. */
export const PASS_WORDMARK = 'happier';
export const PASS_ASPECT_RATIO = 0.72;

const SUPPORTER_PAGE_ORIGIN = 'https://happier.dev/s/';
const CONTRIBUTORS_PAGE_URL = 'https://happier.dev/contributors';

/**
 * Every size on the pass is a fraction of its width, so it aligns at 120 px and at 360 px. The pass is a
 * printed object (like an app icon), so its type scales with the object and not with the reader's text
 * scale or the app's type roles (`apps/ui/AGENTS.md`, bounded art-directed exception).
 */
export function passMetrics(width: number) {
    return {
        height: width / PASS_ASPECT_RATIO,
        radius: width * 0.069,
        inset: width * 0.077,
        rowGap: width * 0.062,
        mark: width * 0.077,
        headerGap: width * 0.031,
        wordmark: width * 0.058,
        label: width * 0.034,
        number: width * 0.154,
        numberGap: width * 0.015,
        fieldGap: width * 0.015,
        field: width * 0.05,
        qr: width * 0.3,
        qrPad: width * 0.023,
        qrGap: width * 0.02,
        url: width * 0.031,
        bareMark: width * 0.16,
    };
}

/** What the code at the bottom opens, and the short address printed under it. */
export function passLink(card: SupporterPassCard, number: string): Readonly<{ url: string; label: string }> {
    return card === 'contributor'
        ? { url: CONTRIBUTORS_PAGE_URL, label: 'happier.dev/contributors' }
        : { url: `${SUPPORTER_PAGE_ORIGIN}${number}`, label: `happier.dev/s/${number}` };
}
