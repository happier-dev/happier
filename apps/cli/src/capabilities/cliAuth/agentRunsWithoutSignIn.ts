import type { CliAuthSpec, CliAuthStatus } from './types';

/** Whether this installed Agent starts without a sign-in: by its own declaration, or as its current settings answer. */
export function agentRunsWithoutSignIn(
  spec: Pick<CliAuthSpec, 'worksWithoutSignIn'> | null | undefined,
  status: Pick<CliAuthStatus, 'signInRequired'> | null | undefined,
): boolean {
  return spec?.worksWithoutSignIn === true || status?.signInRequired === false;
}
