import { buildInactiveSessionResumeSpawnOptions } from './buildInactiveSessionResumeSpawnOptions';
import { PersistedProviderResumeBindingError } from '@/providers/lifecycle/readPersistedResumeSelection';

export type BuildInactiveUsageLimitResumeSpawnOptionsParams = Readonly<{
  fallbackMachineId: string;
  sessionId: string;
  rawSession: unknown;
  metadata: Record<string, unknown>;
}>;

export function buildInactiveUsageLimitResumeSpawnOptions(
  params: BuildInactiveUsageLimitResumeSpawnOptionsParams,
): ReturnType<typeof buildInactiveSessionResumeSpawnOptions> {
  try {
    return buildInactiveSessionResumeSpawnOptions(params);
  } catch (error) {
    if (error instanceof PersistedProviderResumeBindingError) return null;
    throw error;
  }
}
