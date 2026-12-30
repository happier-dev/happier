import type { BundledBotTemplate } from '@/components/store/BundledBotTemplateSection';
import { SUPPORTED_LANGUAGE_CODES, type SupportedLanguage } from '@/text/_all';
import { foldTextForMatching, hasUnspacedScript } from '@/utils/text/foldTextForMatching';

import { ownWordsEntries } from './ownWordsEntries';

/** The template whose job the person described in their own words, and the name their Bot starts with. */
export type OwnWordsMatch = Readonly<{ template: BundledBotTemplate; name: string }>;

const NAME_WORDS = 4;
const NAME_CHARACTERS = 28;

/** A first name for a Bot that no template describes: the beginning of the person's own sentence. */
export function nameFromOwnWords(words: string): string {
  const sentence = words.trim().split(/[\r\n\u3002\uff01\uff1f\uff0c\u3001]|[.!?,;:](?:\s|$)/u)[0]!.trim() || words.trim();
  const all = sentence.split(/\s+/u);
  const kept = all.slice(0, NAME_WORDS);
  while (kept.length > 1 && [...kept.join(' ')].length > NAME_CHARACTERS) kept.pop();
  // A name that stops early doesn't stop on a small word ("Look after the").
  while (kept.length < all.length && kept.length > 1 && kept.at(-1)!.length <= 3) kept.pop();
  const name = [...kept.join(' ')].slice(0, NAME_CHARACTERS).join('');
  return name.charAt(0).toLocaleUpperCase() + name.slice(1);
}

function splitWords(text: string): readonly string[] {
  return text.match(/[\p{L}\p{N}]+(?:['-][\p{L}\p{N}]+)*/gu) ?? [];
}

type MatchPattern = string | readonly Readonly<{ word: string; prefix: boolean }>[];

function compilePatterns(entries: readonly string[], allowPrefixes: boolean): readonly MatchPattern[] {
  const foldedEntries = new Set(entries.map(entry => foldTextForMatching(entry).replaceAll('’', "'")));
  return Array.from(foldedEntries, entry => hasUnspacedScript(entry)
    ? entry
    : splitWords(entry).map(word => ({
      word,
      prefix: allowPrefixes && (word.match(/\p{L}/gu)?.length ?? 0) >= 5,
    })));
}

/** Bind the chooser's available bundled templates in display order. */
export function createOwnWordsMatcher(
  templates: readonly BundledBotTemplate[],
  language: SupportedLanguage,
): (words: string) => OwnWordsMatch | null {
  const otherLanguages = SUPPORTED_LANGUAGE_CODES.filter(code => code !== language);
  const candidates = templates.map(template => {
    const entries = ownWordsEntries[template.source.contributionId];
    return {
      template,
      preferred: compilePatterns(entries?.[language] ?? [], true),
      other: compilePatterns(otherLanguages.flatMap(code => entries?.[code] ?? []), false),
    };
  });

  return function matchOwnWords(words) {
    const folded = foldTextForMatching(words).replaceAll('’', "'");
    const tokens = splitWords(folded);
    for (const group of ['preferred', 'other'] as const) {
      let winner: BundledBotTemplate | undefined;
      let bestScore = 0;
      for (const candidate of candidates) {
        let score = 0;
        for (const pattern of candidate[group]) {
          const matches = typeof pattern === 'string'
            ? folded.includes(pattern)
            : pattern.length > 0 && pattern.every(({ word, prefix }) => prefix
              ? tokens.some(token => token.startsWith(word))
              : tokens.includes(word));
          if (matches) score++;
        }
        if (score > bestScore) {
          winner = candidate.template;
          bestScore = score;
        }
      }
      if (winner) return { template: winner, name: winner.identity.name };
    }
    return null;
  };
}
