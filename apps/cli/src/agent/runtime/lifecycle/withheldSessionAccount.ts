import type { StoredCredentials } from '@/persistence';

import { sessionProcessEnvironment } from './hostedSessionScopeStore';

/**
 * Stands where a Session's own sign-in file would be named when this Session has none on this Machine.
 * The stored sign-in owner reads that name before anything else and never falls back to the installed
 * Account. It covers this process and the Happier processes it starts itself. Agent launches drop the
 * name with the other Session control variables, so a `happier` command run by the Agent isn't covered.
 */
export const WITHHELD_SESSION_ACCOUNT = 'withheld';

/** Another person's Session, started without their sign-in: the installed Account is not this process's. */
export function isSessionAccountWithheld(): boolean {
  return sessionProcessEnvironment().HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE === WITHHELD_SESSION_ACCOUNT;
}

/** Carries no bearer: a request made with it is refused by the Home. */
export const WITHHELD_SESSION_CREDENTIALS: StoredCredentials = Object.freeze({ token: '', encryption: null });
