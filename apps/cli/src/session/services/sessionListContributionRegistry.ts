import type { SessionListViewV1 } from '@happier-dev/protocol';
import type { buildCliSessionRowModel } from '@/cli/output/session/buildCliSessionRowModel';
import { hasStoredSessionCredentialProvenance, type StoredCredentials } from '@/persistence';

export type SessionListRegistryOptions = Readonly<{
  view?: SessionListViewV1;
  resumableOnly?: boolean;
  includeResumeStatus?: boolean;
  contributionRegistry?: Parameters<typeof buildCliSessionRowModel>[0]['contributionRegistry'];
  happyHomeDir?: string;
  signal?: AbortSignal;
}>;

export async function resolveSessionListContributionRegistry(
  params: SessionListRegistryOptions,
  accountCredentials: StoredCredentials | null,
) {
  if (params.resumableOnly !== true && (params.view === 'awareness' || params.includeResumeStatus === false)) {
    return null;
  }
  if (params.contributionRegistry !== undefined) return params.contributionRegistry;
  const { resolveMergedContributionRegistry } = await import('@/plugins/projection/registry/merged');
  return await resolveMergedContributionRegistry({
    happyHomeDir: params.happyHomeDir,
    // Use this listing's Account sign-in within its Home binding. Restricted
    // listings can use local declarations without reading another Account.
    accountStorageDependencies: {
      readCredentials: async () => hasStoredSessionCredentialProvenance(accountCredentials) ? accountCredentials : null,
    },
    signal: params.signal,
  });
}
