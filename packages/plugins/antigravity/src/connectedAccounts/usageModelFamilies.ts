/**
 * `agy usage` meters each model group apart, and its bucket ids start with the group id
 * (`gemini-weekly`, `3p-5h`). Observed agy 1.5.25: Gemini and Orchestrator models (`gemini-*`)
 * vs "Claude and GPT models". Declared on the service as `metadata.usageModelFamilies`; hosts map
 * a session's model through `resolveConnectedAccountUsageModelFamily`.
 */
export const ANTIGRAVITY_USAGE_MODEL_FAMILY_METADATA = {
  usageModelFamilies: [
    { id: 'gemini', modelIdPrefixes: ['gemini-'] },
    { id: '3p', modelIdPrefixes: ['claude-', 'gpt-'] },
  ],
};

/** The declared family a bucket id names; unknown ids stay account-wide. */
export function readAntigravityBucketModelFamily(bucketId: string): string | null {
  return ANTIGRAVITY_USAGE_MODEL_FAMILY_METADATA.usageModelFamilies
    .find(family => bucketId.startsWith(`${family.id}-`))?.id ?? null;
}
