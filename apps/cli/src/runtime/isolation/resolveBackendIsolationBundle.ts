import { stripInheritedConnectedServiceEnvironmentWithRemovedKeys } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import type { BackendIsolationBundle, BackendIsolationRequest } from './types';

function readDefinedProcessEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') {
      env[key] = value;
    }
  }
  return env;
}

/**
 * The generic base of every isolated run; a backend's `resolveIsolation` contribution builds on it.
 * Execution runs get their connected accounts from the daemon materializer, so inherited ones are
 * scrubbed. An ephemeral task runs on its session's behalf and keeps that session's account.
 */
export function resolveBackendIsolationBundle(request: BackendIsolationRequest): BackendIsolationBundle {
  const env = readDefinedProcessEnv();
  if (request.scope === 'ephemeral_task') {
    return { env };
  }
  const stripped = stripInheritedConnectedServiceEnvironmentWithRemovedKeys(env);
  return {
    env: stripped.env,
    ...(stripped.removedKeys.length > 0 ? { unsetEnv: stripped.removedKeys } : {}),
  };
}
