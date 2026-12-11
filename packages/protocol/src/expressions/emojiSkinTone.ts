/**
 * The skin tone a person chose for Unicode people/hand emoji (the Fitzpatrick modifiers U+1F3FB–U+1F3FF).
 * `default` keeps the unmodified yellow glyph. Picked emoji are stored with the modifier already applied,
 * so a message never depends on the sender's preference.
 */
export const EMOJI_SKIN_TONES = [
  'default',
  'light',
  'mediumLight',
  'medium',
  'mediumDark',
  'dark',
] as const;

export type EmojiSkinTone = (typeof EMOJI_SKIN_TONES)[number];

const SKIN_TONE_MODIFIERS: Readonly<
  Record<Exclude<EmojiSkinTone, 'default'>, string>
> = {
  light: '\u{1F3FB}',
  mediumLight: '\u{1F3FC}',
  medium: '\u{1F3FD}',
  mediumDark: '\u{1F3FE}',
  dark: '\u{1F3FF}',
};

const MODIFIER_BASE = /^\p{Emoji_Modifier_Base}$/u;
const MODIFIER = /^\p{Emoji_Modifier}$/u;
const VARIATION_SELECTOR_16 = '️';

/**
 * Applies `tone` to an emoji whose first code point accepts a skin-tone modifier. Multi-person ZWJ sequences
 * keep their default glyph: toning only the first person would render a mismatched family.
 */
export function applyEmojiSkinTone(emoji: string, tone: EmojiSkinTone): string {
  if (tone === 'default') return emoji;
  const codePoints = Array.from(emoji);
  const first = codePoints[0];
  if (!first || !MODIFIER_BASE.test(first)) return emoji;
  if (
    codePoints.filter((codePoint) => MODIFIER_BASE.test(codePoint)).length > 1
  )
    return emoji;
  let rest = codePoints.slice(1);
  if (rest[0] === VARIATION_SELECTOR_16) rest = rest.slice(1);
  if (rest[0] && MODIFIER.test(rest[0])) rest = rest.slice(1);
  return `${first}${SKIN_TONE_MODIFIERS[tone]}${rest.join('')}`;
}
