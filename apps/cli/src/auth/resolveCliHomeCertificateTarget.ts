import { assertResolvedHomeTargetIdentity, HomeTargetResolutionError, resolveHomeCertificateTarget } from '@happier-dev/cli-common/homeTarget';
import { normalizeBaseUrl } from '@/diagnostics/httpClient';
import { observeServerFeaturesSnapshot, readServerIdentityIdFromFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readSettingsWithServerProfileObservations } from '@/persistence';

/** Uses the selected profile without changing ordinary Home transport. */
export async function resolveCliHomeCertificateTarget(input: Readonly<{
  serverId: string;
  serverIdentityId: string;
  /** A bound host can reuse its authenticated observation of this exact endpoint. */
  verifiedEndpointUrl?: string;
  signal?: AbortSignal;
}>): Promise<string | null> {
  const profile = (await readSettingsWithServerProfileObservations()).servers?.[input.serverId];
  if (!profile || profile.homeConnectionDescriptorAuthority === 'advisory') return null;
  const descriptor = profile.homeConnectionDescriptor;
  if (descriptor &&
      (profile.homeConnectionDescriptorAuthority !== 'exact' || descriptor.homeServerIdentityId !== input.serverIdentityId)) {
    return null;
  }
  const target = resolveHomeCertificateTarget({
    savedApplicationUrl: profile.serverUrl,
    descriptor,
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
