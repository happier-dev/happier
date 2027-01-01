import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { SessionRolesV1Schema } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import type { SessionRolesV1 } from '@happier-dev/protocol';

import { HAPPIER_SESSION_CREATE_ROLES_ENV_KEY } from './sessionCreateRolesEnvKey';

export { HAPPIER_SESSION_CREATE_ROLES_ENV_KEY } from './sessionCreateRolesEnvKey';

/** Fresh creation only; malformed host content never becomes an unconfigured worker. */
export function readSessionCreateRolesFromEnv(env: NodeJS.ProcessEnv = sessionProcessEnvironment()): SessionRolesV1 | undefined {
  const raw = env[HAPPIER_SESSION_CREATE_ROLES_ENV_KEY];
  return raw === undefined ? undefined : SessionRolesV1Schema.parse(JSON.parse(raw));
}
