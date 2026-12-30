import {
  HomeTargetResolutionError,
  resolveHomeTarget,
  type HomeTargetInput,
  type ResolvedHomeTarget,
} from '@happier-dev/cli-common/homeTarget';
import { resolveDescriptorApplicationOrigin } from '@happier-dev/cli-common/homeEnrollment';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol';
import { isHomeCredentialDestinationAllowedV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { createServerAddressComparableKey } from '@happier-dev/protocol/server/urls/serverUrlComparableKey';

import { configuration } from '@/configuration';
import { resolveServerProfileApiUrl } from '@/configuration/serverSelection';
import { describeNoActiveHome, getServerProfile, type ServerProfile } from '@/server/serverProfiles';
import { resolveRetainedHttpsProfileUrl } from '@/server/serverProfileObservationsFile';

export function withCliInvocationHomeEndpoints(profile: ServerProfile): ServerProfile {
  // Configuration owns environment precedence. Retain the saved identity and
  // re-read ordinary endpoint edits when no invocation override was supplied.
  if (profile.id !== configuration.activeServerId
    || createServerAddressComparableKey(profile.serverUrl) !== createServerAddressComparableKey(configuration.serverUrl)) return profile;
  return {
    ...profile,
    ...(process.env.HAPPIER_LOCAL_SERVER_URL?.trim() ? { localServerUrl: configuration.apiServerUrl } : {}),
    ...(process.env.HAPPIER_WEBAPP_URL?.trim() ? { webappUrl: configuration.webappUrl } : {}),
  };
}

export async function readSavedCliHomeProfile(profileRef: string): Promise<ServerProfile | null> {
  try {
    return await getServerProfile(profileRef);
  } catch (error) {
    if (error instanceof Error && error.message.includes('not found')) {
      return null;
    }
    throw error;
  }
}

export async function resolveCliHomeTarget(input: HomeTargetInput): Promise<ResolvedHomeTarget> {
  return await resolveHomeTarget({ input, readSavedProfile: readSavedCliHomeProfile });
}

export type CliKeptHomeEnrollment = Readonly<{
  applicationUrl: string;
  redirect: 'error';
  publicFeaturesRedirect: 'same-origin' | 'error';
}> & (
  | Readonly<{ kind: 'https' }>
  | Readonly<{ kind: 'public_only'; gatewayUrl?: string }>
);

export type CliHomeEnrollmentSelection = Readonly<{
  target: ResolvedHomeTarget;
  keptEnrollment: CliKeptHomeEnrollment | null;
}>;

type CliHomeTargetWithProfile = CliHomeEnrollmentSelection & Readonly<{
  profile: ServerProfile | null;
  applicationUrl: string;
}>;

export async function resolveCliHomeEnrollmentSelection(
  input: HomeTargetInput,
  retainedDescriptor: HomeConnectionDescriptorV1 | null = null,
): Promise<CliHomeEnrollmentSelection> {
  if (input.kind === 'saved_profile') {
    const profile = await readSavedCliHomeProfile(input.profileRef);
    if (profile) return await resolveCliHomeTargetWithProfile(
      profile, profile.homeConnectionDescriptor ? null : retainedDescriptor,
    );
  }
  return { target: await resolveCliHomeTarget(input), keptEnrollment: null };
}

async function resolveCliHomeTargetWithProfile(
  saved: ServerProfile | null,
  retainedDescriptor: HomeConnectionDescriptorV1 | null,
): Promise<CliHomeTargetWithProfile> {
  const profile = saved ? withCliInvocationHomeEndpoints(saved) : null;
  const input: HomeTargetInput = retainedDescriptor
    ? { kind: 'descriptor', descriptor: retainedDescriptor, authority: 'trusted_enrollment' }
    : profile ? { kind: 'saved_profile', profileRef: profile.id }
      : { kind: 'https_url', url: configuration.serverUrl };
  const target = await resolveHomeTarget({ input, readSavedProfile: async () => profile });
  const applicationUrl = profile ? resolveServerProfileApiUrl(profile, target)
    : retainedDescriptor ? target.applicationUrl : configuration.apiServerUrl;
  // A local daemon forward is a routing hint. A credential-bearing enrollment
  // still needs the assertion-bound HTTPS audience from the retained Home.
  const savedDescriptor = profile?.homeConnectionDescriptor;
  const retainedHttps = savedDescriptor && profile?.homeConnectionDescriptorAuthority === 'exact'
    && savedDescriptor.homeServerIdentityId === target.homeServerIdentityId
    && savedDescriptor.canonicalServerUrl === target.canonicalAuthUrl
    && resolveRetainedHttpsProfileUrl(profile.serverUrl, target.canonicalAuthUrl);
  const applicationAllowed = !target.credentialDestination || isHomeCredentialDestinationAllowedV1(
    target.credentialDestination, { kind: 'https', applicationUrl },
  );
  const enrollmentTarget = retainedHttps || applicationAllowed
    ? { ...target, applicationUrl: retainedHttps || applicationUrl } : target;
  const declaredOrigin = target.descriptor ? resolveDescriptorApplicationOrigin(target.descriptor) : null;
  const keptEnrollment: CliKeptHomeEnrollment | null = profile?.keptApplicationUrl !== applicationUrl ? null : {
    applicationUrl,
    redirect: 'error',
    publicFeaturesRedirect: target.descriptor ? 'error' : 'same-origin',
    ...(applicationAllowed ? { kind: 'https' }
      : { kind: 'public_only', ...(declaredOrigin?.startsWith('https:') ? { gatewayUrl: declaredOrigin } : {}) }),
  };
  return { target: enrollmentTarget, profile, applicationUrl, keptEnrollment };
}

export async function resolveCurrentCliHomeTargetWithProfile(): Promise<CliHomeTargetWithProfile> {
  if (!configuration.serverUrl) throw new HomeTargetResolutionError('invalid_target', await describeNoActiveHome());
  return await resolveCliHomeTargetWithProfile(await readSavedCliHomeProfile(configuration.activeServerId), null);
}

export async function resolveSavedCliHomeEnrollmentSelection(profile: ServerProfile): Promise<CliHomeEnrollmentSelection> {
  return await resolveCliHomeTargetWithProfile(profile, null);
}

export async function resolveRetainedCliHomeEnrollmentSelection(descriptor: HomeConnectionDescriptorV1): Promise<CliHomeEnrollmentSelection> {
  return await resolveCliHomeTargetWithProfile(await readSavedCliHomeProfile(configuration.activeServerId), descriptor);
}

/** The carrier policy chooses between this target's declared HTTPS address and Iroh. */
export async function resolveCurrentCliHomeTargetWithIroh(): Promise<ResolvedHomeTarget | undefined> {
  const profile = await readSavedCliHomeProfile(configuration.activeServerId);
  const descriptor = profile?.homeConnectionDescriptor;
  if (!descriptor?.endpoints.some(endpoint => endpoint.kind === 'iroh')) return undefined;

  const { target, applicationUrl } = await resolveCliHomeTargetWithProfile(profile, null);
  // The profile can separately select a direct local forward for ordinary requests.
  const declaredUrl = resolveDescriptorApplicationOrigin(descriptor) ?? target.canonicalAuthUrl;
  return createServerAddressComparableKey(applicationUrl) === createServerAddressComparableKey(declaredUrl) ? target : undefined;
}

export async function resolveCurrentCliHomeTarget(): Promise<ResolvedHomeTarget> {
  return (await resolveCurrentCliHomeTargetWithProfile()).target;
}
