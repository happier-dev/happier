import type { ApprovalPresentationContext } from './definition.js';

export type ApprovalPhraseValues = Readonly<Record<string, string | number>>;

export function sentenceTerminated(value: string): string {
  return /[.!?\u2026\u3002\uff01\uff1f]$/u.test(value) ? value : `${value}.`;
}

export function joinApprovalSentences(context: ApprovalPresentationContext | undefined, first: string, second: string): string {
  return phrase(context, '{first} {second}', { first, second });
}

export function fillApprovalPhrase(template: string, values: ApprovalPhraseValues): string {
  return template.replace(/\{([a-zA-Z]\w*)\}/g, (place, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : place);
}

export function phrase(context: ApprovalPresentationContext | undefined, template: string, values: ApprovalPhraseValues = {}): string {
  return context?.phrase?.(template, values) ?? fillApprovalPhrase(template, values);
}
