import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';

export function resolveAgentProbeRuntimeCacheKey(
  occurrenceKey: string | undefined,
  credentials: StoredCredentials | null | undefined,
  privateHomeRequester: string | null = null,
): string | undefined {
  return credentials || privateHomeRequester
    ? JSON.stringify([
      occurrenceKey ?? null,
      credentials ? resolveAccountSettingsScopeKey(credentials) : null,
      ...(privateHomeRequester ? [privateHomeRequester] : []),
    ])
    : occurrenceKey;
}
