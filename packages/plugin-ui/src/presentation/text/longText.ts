/**
 * How much text one surface draws at once. A browser lays out all the text it is given in one uninterruptible step
 * whose cost follows its length: in Chromium 200,000 characters take about 0.3 s and 5 million about 5 s, whatever
 * their shape, and drawing only what is scrolled into view needs lines, which one long value doesn't have.
 */
export const HAPPIER_DRAWN_TEXT_CHARACTERS = 200_000;

/** The first `length` characters, never ending inside a surrogate pair. */
export function readHappierTextHead(text: string, length: number): string {
  if (text.length <= length) return text;
  const last = text.charCodeAt(length - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? length - 1 : length);
}

/** From here the browser's own direction detection is slower than the field's layout. */
const DIRECTION_DETECTION_CHARACTERS = 20_000;
/** The first character of a line that has a direction: a letter, or one of the two direction marks. */
const FIRST_STRONG = /[\p{L}\u200e\u200f]/u;
const RIGHT_TO_LEFT = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}\u200f]/u;

/**
 * The direction a several-line web field names for long text. Short text, and text whose lines run both ways, keep
 * the browser's own detection (`undefined`), so naming it never changes how a line reads.
 *
 * React Native Web asks the browser to detect it (`dir="auto"`). In a text area Chromium repeats that detection for
 * every drawn line, so its cost grows with the square of the text: 1 million characters took 35 s to open and as long
 * again per keystroke, against 1.2 s with the direction named.
 */
export function resolveHappierLongTextDirection(text: string | undefined): 'ltr' | 'rtl' | undefined {
  if (text === undefined || text.length <= DIRECTION_DETECTION_CHARACTERS) return undefined;
  if (!RIGHT_TO_LEFT.test(text)) return 'ltr';
  let direction: 'ltr' | 'rtl' | undefined;
  for (const line of text.split('\n')) {
    const strong = FIRST_STRONG.exec(line)?.[0];
    if (strong === undefined) continue;
    const lineDirection = RIGHT_TO_LEFT.test(strong) ? 'rtl' : 'ltr';
    if (direction !== undefined && direction !== lineDirection) return undefined;
    direction = lineDirection;
  }
  return direction;
}
