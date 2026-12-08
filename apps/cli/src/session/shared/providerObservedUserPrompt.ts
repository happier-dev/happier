export const PROVIDER_OBSERVED_USER_PROMPT_META_KEY = 'providerObservedUserPrompt';

/**
 * Meta key of a provider-observed user row: the host input (Pending localId) the provider
 * attributed the prompt to, `{ v: 1, localId: string | null }`. `localId: null` means the provider
 * reported the prompt as not coming from a host handoff. Rows from runners that do not report an
 * attribution have no such key.
 */
export const PROVIDER_OBSERVED_USER_PROMPT_HANDOFF_META_KEY = 'providerObservedUserPromptHandoff';

export type ProviderObservedUserPromptHandoff = Readonly<{ localId: string | null }>;

export function buildProviderObservedUserPromptHandoffMeta(localId: string | null): Record<string, unknown> {
  return { [PROVIDER_OBSERVED_USER_PROMPT_HANDOFF_META_KEY]: { v: 1, localId } };
}

/**
 * Reads the attribution from a row's meta. Null when the row carries none. A present but unreadable
 * attribution reads as `{ localId: null }`, so it never binds to a host input.
 */
export function readProviderObservedUserPromptHandoff(meta: unknown): ProviderObservedUserPromptHandoff | null {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
  if (!Object.prototype.hasOwnProperty.call(meta, PROVIDER_OBSERVED_USER_PROMPT_HANDOFF_META_KEY)) return null;
  const value = (meta as Record<string, unknown>)[PROVIDER_OBSERVED_USER_PROMPT_HANDOFF_META_KEY];
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  const localId = record?.v === 1 && typeof record.localId === 'string' && record.localId.length > 0 ? record.localId : null;
  return { localId };
}
