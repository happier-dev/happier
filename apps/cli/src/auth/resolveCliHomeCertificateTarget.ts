import { assertResolvedHomeTargetIdentity, HomeTargetResolutionError, resolveHomeCertificateTarget, type ResolvedHomeTarget } from '@happier-dev/cli-common/homeTarget';
import { normalizeBaseUrl } from '@/diagnostics/httpClient';
import { observeServerFeaturesSnapshot, readServerIdentityIdFromFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readSettingsWithServerProfileObservations } from '@/persistence';

/** Uses the selected profile without changing ordinary Home transport. */
export async function resolveCliHomeCertificateTarget(input: Readonly<{
  serverIdentityId: string;
  /** A bound host can reuse its authenticated observation of this exact endpoint. */
  verifiedEndpointUrl?: string;
  signal?: AbortSignal;
}> & (Readonly<{ serverId: string }> | Readonly<{ target: ResolvedHomeTarget }>)): Promise<string | null> {
  const resolved = 'target' in input ? input.target : undefined;
  const serverId = 'serverId' in input ? input.serverId : resolved?.profileId;
  const profile = serverId ? (await readSettingsWithServerProfileObservations()).servers?.[serverId] : undefined;
  if ((serverId && !profile) || profile?.homeConnectionDescriptorAuthority === 'advisory') return null;
  const descriptor = resolved?.descriptor ?? profile?.homeConnectionDescriptor;
  if (descriptor && (descriptor.homeServerIdentityId !== input.serverIdentityId
      || (profile && profile.homeConnectionDescriptorAuthority !== 'exact'))) return null;
  const target = resolveHomeCertificateTarget({
    savedApplicationUrl: resolved?.applicationUrl ?? profile?.serverUrl,
    descriptor,
    credentialDestination: resolved?.credentialDestination,
  });
  if (target.status !== 'ready') return null;
  input.signal?.throwIfAborted();
  if (input.verifiedEndpointUrl && normalizeBaseUrl(input.verifiedEndpointUrl) === target.applicationUrl) {
    return target.applicationUrl;
  }
  const observed = await observeServerFeaturesSnapshot({
    serverUrl: target.applicationUrl,
    redirect: 'error',
    ...(input.signal ? { signal: input.signal } : {}),
  });
  try {
    assertResolvedHomeTargetIdentity({ homeServerIdentityId: input.serverIdentityId }, readServerIdentityIdFromFeaturesSnapshot(observed));
    return target.applicationUrl;
  } catch (error) {
    if (error instanceof HomeTargetResolutionError) return null;
    throw error;
  }
}
