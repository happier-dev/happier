import {
  resolveHomeTarget,
  type HomeTargetInput,
  type ResolvedHomeTarget,
} from '@happier-dev/cli-common/homeTarget';
import { isHomeCredentialDestinationAllowedV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { createServerUrlComparableKey } from '@happier-dev/protocol/server/urls/serverUrlComparableKey';

import { configuration } from '@/configuration';
import { resolveServerProfileApiUrl } from '@/configuration/serverSelection';
import { getServerProfile, type ServerProfile } from '@/server/serverProfiles';

export function withCliInvocationHomeEndpoints(profile: ServerProfile): ServerProfile {
  // Configuration owns environment precedence. Retain the saved identity and
  // re-read ordinary endpoint edits when no invocation override was supplied.
  if (profile.id !== configuration.activeServerId
    || createServerUrlComparableKey(profile.serverUrl) !== createServerUrlComparableKey(configuration.serverUrl)) return profile;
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

export async function resolveCurrentCliHomeTargetWithProfile(): Promise<Readonly<{
  target: ResolvedHomeTarget;
  profile: ServerProfile | null;
  applicationUrl: string;
}>> {
  const saved = await readSavedCliHomeProfile(configuration.activeServerId);
  const profile = saved ? withCliInvocationHomeEndpoints(saved) : null;
  const target = profile
    ? await resolveHomeTarget({
      input: { kind: 'saved_profile', profileRef: profile.id },
      readSavedProfile: async () => profile,
    })
    : await resolveCliHomeTarget({ kind: 'https_url', url: configuration.serverUrl });
  const applicationUrl = profile ? resolveServerProfileApiUrl(profile, target) : configuration.apiServerUrl;
  // A local daemon forward is a routing hint. A credential-bearing enrollment
  // still needs the assertion-bound HTTPS audience from the retained Home.
  const enrollmentTarget = !target.credentialDestination || isHomeCredentialDestinationAllowedV1(
    target.credentialDestination, { kind: 'https', applicationUrl },
  ) ? { ...target, applicationUrl } : target;
  return { target: enrollmentTarget, profile, applicationUrl };
}

export async function resolveCurrentCliHomeTarget(): Promise<ResolvedHomeTarget> {
  return (await resolveCurrentCliHomeTargetWithProfile()).target;
}
