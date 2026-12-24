import type { PluginTranslate } from '@happier-dev/plugin-ui';

/** The reader's language for the words and dates Growth's view models write. */
export type SeoWords = Readonly<{ text: PluginTranslate; locale: string }>;

export const ENGLISH_WORDS: SeoWords = {
  locale: 'en-US',
  text: (_key, fallback = '', values) =>
    fallback.replace(/\{(\w+)\}/gu, (match, name: string) => String(values?.[name] ?? match)),
};

/** A name used inside a sentence: English writes it small, the other languages keep it as it is written. */
export const inSentence = (value: string, locale: string) =>
  locale.toLowerCase().startsWith('en') ? value.toLowerCase() : value;
