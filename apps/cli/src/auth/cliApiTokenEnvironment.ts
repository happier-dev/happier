import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import {
  CLI_API_TOKEN_ENV,
  takeCliApiTokenEnvironmentFrom,
} from './cliApiTokenEnvironmentCore';

export {
  CLI_API_TOKEN_ENV,
  CLI_API_TOKEN_HANDOFF_ENV,
  stripCliApiTokenEnvironment,
  takeCliApiTokenEnvironmentFrom,
} from './cliApiTokenEnvironmentCore';

/**
 * Takes the selected continuation token (if any) ahead of the ambient token,
 * then clears both variables from the selected environment so generic descendants
 * cannot inherit either spelling. Validation stays at dispatch so a valid
 * explicit flag still wins over malformed ambient input.
 */
export function takeCliApiTokenEnvironment(
  environment: NodeJS.ProcessEnv = sessionProcessEnvironment(),
): Readonly<{ token: string; source: typeof CLI_API_TOKEN_ENV }> | null {
  return takeCliApiTokenEnvironmentFrom(environment);
}
