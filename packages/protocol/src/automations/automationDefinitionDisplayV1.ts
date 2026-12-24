import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const AUTOMATION_DEFINITION_NAME_MAX_LENGTH = 128;
const AUTOMATION_DEFINITION_DESCRIPTION_MAX_LENGTH = 2_000;

/**
 * Person-authored Automation presentation travels inside the incumbent
 * Account-scoped definition carrier. The public Automation row is deliberately
 * only a neutral storage projection for current writers.
 */
export const AutomationDefinitionDisplayV1Schema = lazyZodSchema(() => z.strictObject({
  name: z.string().check(z.trim(), z.minLength(1), z.maxLength(AUTOMATION_DEFINITION_NAME_MAX_LENGTH)),
  description: z.nullable(z.string().check(z.maxLength(AUTOMATION_DEFINITION_DESCRIPTION_MAX_LENGTH))),
}));
export type AutomationDefinitionDisplayV1 = z.infer<typeof AutomationDefinitionDisplayV1Schema>;

// What a reader sees as one character: a flag, or a base with its marks, skin tone and joined parts.
const CHARACTER = /[\u{1F1E6}-\u{1F1FF}]{2}|[^](?:[\p{M}\u{1F3FB}-\u{1F3FF}]|\u200D[^])*/gu;

function shortenDerivedText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  // Losing part of a word is better than losing much of the text, so only a late word boundary counts.
  const wordEnd = text.slice(0, maxLength + 1).search(/\s\S*$/u);
  if (wordEnd >= maxLength * 0.6) return text.slice(0, wordEnd).trimEnd();
  let end = 0;
  for (const [character] of text.matchAll(CHARACTER)) {
    if (end + character.length > maxLength) break;
    end += character.length;
  }
  return text.slice(0, end).trimEnd();
}

/** For a name taken from a prompt, a Workflow or a Board. A name a person types is checked, never cut. */
export function shortenAutomationDefinitionName(title: string): string {
  return shortenDerivedText(title.trim(), AUTOMATION_DEFINITION_NAME_MAX_LENGTH);
}

/** The Workflow keeps its whole title and description; the Automation that runs it shows what fits. */
export function deriveAutomationDefinitionDisplayV1(
  source: Readonly<{ title: string; description?: string | null }>,
): AutomationDefinitionDisplayV1 {
  return {
    name: shortenAutomationDefinitionName(source.title),
    description: source.description == null ? null
      : shortenDerivedText(source.description, AUTOMATION_DEFINITION_DESCRIPTION_MAX_LENGTH),
  };
}
