import { resolveConnectedAccountUsageModelFamily } from '@happier-dev/plugin-sdk/connected-accounts';

/** Claude model families used to select account usage windows. */
export const CLAUDE_USAGE_MODEL_FAMILIES = [
  { id: 'fable', modelIdPrefixes: ['claude-fable', 'fable'] },
  { id: 'haiku', modelIdPrefixes: ['claude-haiku', 'haiku'] },
  { id: 'opus', modelIdPrefixes: ['claude-opus', 'opus'] },
  { id: 'sonnet', modelIdPrefixes: ['claude-sonnet', 'sonnet'] },
];

export function readClaudeUsageModelFamily(modelId: string): string | null {
  return resolveConnectedAccountUsageModelFamily({ usageModelFamilies: CLAUDE_USAGE_MODEL_FAMILIES }, modelId);
}

/** The model family of a window such as `seven_day_opus`; null for one of the whole account. */
export function readClaudeUsageWindowModelFamily(meterId: string): string | null {
  return CLAUDE_USAGE_MODEL_FAMILIES.find(family => meterId === `seven_day_${family.id}`)?.id ?? null;
}
