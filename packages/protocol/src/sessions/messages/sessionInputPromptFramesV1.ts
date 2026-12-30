import { readLeadingCodingPromptPlanV1 } from '../../prompts/promptPlanV1.js';

export const INPUT_CONTEXT_OPEN = '<happier_input_context v="1">';
export const INPUT_CONTEXT_CLOSE = '</happier_input_context>';

export function readLeadingInputContextSuffix(text: string): string | null | undefined {
  if (!text.startsWith(INPUT_CONTEXT_OPEN)) return undefined;
  const end = text.indexOf(INPUT_CONTEXT_CLOSE, INPUT_CONTEXT_OPEN.length);
  return end === -1 ? null : text.slice(end + INPUT_CONTEXT_CLOSE.length);
}

/** Summaries omit delivery frames but retain visible text in truncated native previews. */
export function readSessionInputPromptTitleTextV1(text: string): string {
  let remaining = text.trim();
  while (remaining) {
    const afterPlan = readLeadingCodingPromptPlanV1(remaining, () => true);
    if (afterPlan !== null) {
      remaining = afterPlan;
      continue;
    }
    const partialPlan = remaining.match(/^<happier_coding_prompt length="(\d+)">\s/u);
    if (partialPlan) {
      // Native previews can end inside the body or closing tag. The declared
      // body length keeps a partial closing tag out of the visible title.
      remaining = remaining.slice(partialPlan[0].length, partialPlan[0].length + Number(partialPlan[1]));
      break;
    }
    if (remaining.startsWith('<happier_coding_prompt ')) return '';
    const suffix = readLeadingInputContextSuffix(remaining);
    if (suffix === undefined) break;
    if (suffix === null) return '';
    if (!suffix.trim()) return '';
    if (!/^\s/u.test(suffix)) break;
    remaining = suffix.trimStart();
  }
  return remaining.replace(/\s+/gu, ' ').trim();
}

export const PAGE_EDITOR_NEEDS_CODE_OPEN = '<needs_code>';
export const PAGE_EDITOR_NEEDS_CODE_CLOSE = '</needs_code>';
