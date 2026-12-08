import {
  resolveHomeTarget,
  type HomeTargetInput,
  type ResolvedHomeTarget,
} from '@happier-dev/cli-common/homeTarget';

import { configuration } from '@/configuration';
import { getServerProfile, type ServerProfile } from '@/server/serverProfiles';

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
}>> {
  const profile = await readSavedCliHomeProfile(configuration.activeServerId);
  const target = profile
    ? await resolveHomeTarget({
      input: { kind: 'saved_profile', profileRef: profile.id },
      readSavedProfile: async () => profile,
    })
    : await resolveCliHomeTarget({ kind: 'https_url', url: configuration.serverUrl });
  return { target, profile };
}

export async function resolveCurrentCliHomeTarget(): Promise<ResolvedHomeTarget> {
  return (await resolveCurrentCliHomeTargetWithProfile()).target;
}
