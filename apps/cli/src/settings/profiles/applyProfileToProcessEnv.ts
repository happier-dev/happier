import {
  HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR,
  parseExplicitSpawnEnvKeysFromProcessEnv,
} from '@/daemon/spawn/spawnExplicitEnvKeysMarker';

export function applyProfileToProcessEnv(params: Readonly<{
  profileId: string;
  envOverlayExpanded: Record<string, string>;
}>): ReadonlyArray<string> {
  process.env.HAPPIER_SESSION_PROFILE_ID = params.profileId;

  const appliedKeys: string[] = [];
  for (const [key, value] of Object.entries(params.envOverlayExpanded)) {
    if (typeof value !== 'string') continue;
    process.env[key] = value;
    appliedKeys.push(key);
  }

  // As for a start by the daemon: the agent's launcher has to know what was chosen for this Session.
  process.env[HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR] = JSON.stringify([
    ...new Set([...parseExplicitSpawnEnvKeysFromProcessEnv(process.env), ...appliedKeys]),
  ]);

  return appliedKeys;
}

