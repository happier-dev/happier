import { stripInheritedConnectedServiceEnvironment } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { parseExplicitSpawnEnvKeysFromProcessEnv } from '@/daemon/spawn/spawnExplicitEnvKeysMarker';
import type { BackendIsolationBundle, BackendIsolationRequest } from './types';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createAllowedEnvKeySet, isAllowedEnvKey } from '@/utils/env/envKeyAllowlist';

function readDefinedProcessEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(sessionProcessEnvironment())) {
    if (typeof value === 'string') {
      env[key] = value;
    }
  }
  return env;
}

/**
 * These become the Run's own launch values, which a Session keeps free of ambient Provider
 * credentials. The spawn marker names what the person or their selection set for this Session.
 */
export function resolveBackendIsolationBundle(request: BackendIsolationRequest): BackendIsolationBundle {
  const inherited = readDefinedProcessEnv();
  const env = stripInheritedConnectedServiceEnvironment(inherited);
  if (!request.providerEnvironmentKeys?.length) return { env };
  const providerKeys = createAllowedEnvKeySet(request.providerEnvironmentKeys);
  const explicitKeys = createAllowedEnvKeySet(parseExplicitSpawnEnvKeysFromProcessEnv(inherited) ?? []);
  return { env: Object.fromEntries(Object.entries(env).filter(([key]) =>
    !isAllowedEnvKey(key, providerKeys) || isAllowedEnvKey(key, explicitKeys))) };
}
