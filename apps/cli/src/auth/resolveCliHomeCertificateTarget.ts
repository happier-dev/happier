import { assertResolvedHomeTargetIdentity, HomeTargetResolutionError, resolveHomeCertificateTarget, type HomeCertificateTarget, type ResolvedHomeTarget } from '@happier-dev/cli-common/homeTarget';
import { assertOrganizationPolicyEndpointAllowed, OrganizationPolicyActionError } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { configuration } from '@/configuration';
import { resolveObservedServerProfileUrls, resolveRetainedHttpsProfileUrl } from '@/server/serverProfileObservationsFile';
import { normalizeBaseUrl } from '@/diagnostics/httpClient';
import { observeServerFeaturesSnapshot, readServerIdentityIdFromFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readSettingsWithServerProfileObservations } from '@/persistence';

type CliHomeCertificateTarget =
  | Readonly<{ status: 'ready'; applicationUrl: string }>
  | Readonly<{ status: 'unavailable'; gatewayUrl?: string }>;

const unavailable = { status: 'unavailable' } as const;

export const certificateAddressUnavailable = 'Certificate sign-in needs a verified HTTPS address for this Home. Choose another way to continue.';
export const certificateGatewayNeeded = (gateway?: string) => gateway
  ? `This Home accepts certificates at ${gateway}, not at the address you use. Choose another way to continue.`
  : certificateAddressUnavailable;

type CertificateSelection = Readonly<{
  serverIdentityId: string;
  keptApplicationUrl?: string;
}> & (Readonly<{ serverId: string }> | Readonly<{ target: ResolvedHomeTarget }>);

const noCertificateAddress = { status: 'unavailable', reason: 'no_approved_application_origin' } as const;

export async function planCliHomeCertificateTarget(input: CertificateSelection): Promise<HomeCertificateTarget> {
  const resolved = 'target' in input ? input.target : undefined;
  const serverId = 'serverId' in input ? input.serverId : resolved?.profileId;
  const profile = serverId ? (await readSettingsWithServerProfileObservations()).servers?.[serverId] : undefined;
  if ((serverId && !profile) || profile?.homeConnectionDescriptorAuthority === 'advisory') return noCertificateAddress;
  const descriptor = resolved?.descriptor ?? profile?.homeConnectionDescriptor;
  if (descriptor && (descriptor.homeServerIdentityId !== input.serverIdentityId
      || (profile && profile.homeConnectionDescriptorAuthority !== 'exact'))) return noCertificateAddress;
  const retained = input.keptApplicationUrl ?? (profile && descriptor
    ? resolveObservedServerProfileUrls(profile, descriptor).keptApplicationUrl
      ?? resolveRetainedHttpsProfileUrl(profile.serverUrl, descriptor.canonicalServerUrl)
    : undefined);
  return resolveHomeCertificateTarget({
    applicationUrl: retained || (resolved?.applicationUrl ?? profile?.serverUrl),
    applicationUrlWasKept: Boolean(retained),
    descriptor,
    credentialDestination: resolved?.credentialDestination,
  });
}

/** Uses the selected certificate address without changing ordinary Home transport. */
export async function resolveCliHomeCertificateTarget(input: CertificateSelection & Readonly<{
  plan?: HomeCertificateTarget;
  /** A bound host can reuse its authenticated observation of this exact endpoint. */
  verifiedEndpointUrl?: string;
  signal?: AbortSignal;
  confirmGateway?: (applicationUrl: string) => Promise<boolean>;
}>): Promise<CliHomeCertificateTarget> {
  const target = input.plan ?? await planCliHomeCertificateTarget(input);
  if (target.status === 'unavailable') return unavailable;
  input.signal?.throwIfAborted();
  if (target.status === 'confirmation_required') {
    const refusal = { status: 'unavailable', gatewayUrl: target.applicationUrl } as const;
    if (!input.confirmGateway) return refusal;
    try {
      assertOrganizationPolicyEndpointAllowed(configuration.organizationPolicy, 'home', target.applicationUrl);
    } catch (error) {
      if (error instanceof OrganizationPolicyActionError && error.code === 'organization_policy_locked') return refusal;
      throw error;
    }
    if (!await input.confirmGateway(target.applicationUrl)) return refusal;
  }
  input.signal?.throwIfAborted();
  if (input.verifiedEndpointUrl && normalizeBaseUrl(input.verifiedEndpointUrl) === target.applicationUrl) {
    return { status: 'ready', applicationUrl: target.applicationUrl };
  }
  const observed = await observeServerFeaturesSnapshot({
    serverUrl: target.applicationUrl,
    redirect: 'error',
    ...(input.signal ? { signal: input.signal } : {}),
  });
  try {
    assertResolvedHomeTargetIdentity({ homeServerIdentityId: input.serverIdentityId }, readServerIdentityIdFromFeaturesSnapshot(observed));
    return { status: 'ready', applicationUrl: target.applicationUrl };
  } catch (error) {
    if (error instanceof HomeTargetResolutionError) return unavailable;
    throw error;
  }
}
