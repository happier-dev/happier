import type { StoredCredentials } from '@/persistence';

import { sessionProcessEnvironment } from './hostedSessionScopeStore';

/**
 * Stands where a Session's own sign-in file would be named when this Session has none on this Machine.
 * The stored sign-in owner reads that name before anything else and never falls back to the installed
 * Account. It covers this process, the Happier processes it starts itself and the Agent's launch environment,
 * so a `happier` command the Agent runs is refused too. The Agent runs as the Machine owner's operating-system
 * user, so one that removes the name or reads the owner's sign-in file directly still reaches it.
 */
export const WITHHELD_SESSION_ACCOUNT = 'withheld';

/** Another person's Session, started without their sign-in: the installed Account is not this process's. */
export function isSessionAccountWithheld(): boolean {
  return sessionProcessEnvironment().HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE === WITHHELD_SESSION_ACCOUNT;
}

/** Carries no bearer: a request made with it is refused by the Home. */
export const WITHHELD_SESSION_CREDENTIALS: StoredCredentials = Object.freeze({ token: '', encryption: null });
