import { readActionCredentialScopeDeniedHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { PREPARE_INITIAL_SESSION_GRANT_RECIPIENT_PATH_V1, SessionAccessErrorCodeV1Schema } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { materializeSessionInitialAccessCreateFields, SessionInitialAccessEnvelopeHostError } from '@happier-dev/protocol/sessions/access/sessionInitialAccessCreateV1';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';

/** Prepares create-time recipient envelopes on the same captured Home and Account as the Session birth. */
export function prepareSessionInitialAccess(input: Omit<Parameters<typeof materializeSessionInitialAccessCreateFields>[0], 'readRecipient'> & Readonly<{
    credentials: AuthCredentials;
    request(path: string, init: RequestInit): Promise<Response>;
    assertCurrent(): void;
}>) {
    return materializeSessionInitialAccessCreateFields({
        ...input,
        readRecipient: accountId => readInitialSessionGrantRecipient({ ...input, primaryTeamId: input.fields.primaryTeamId }, accountId),
    });
}

export async function readInitialSessionGrantRecipient(input: Readonly<{
    credentials: AuthCredentials;
    request(path: string, init: RequestInit): Promise<Response>;
    assertCurrent(): void;
    primaryTeamId?: string | null;
}>, accountId: string): Promise<unknown> {
    input.assertCurrent();
    const response = await input.request(PREPARE_INITIAL_SESSION_GRANT_RECIPIENT_PATH_V1, {
        method: 'POST', headers: { Authorization: `Bearer ${input.credentials.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipientAccountId: accountId, primaryTeamId: input.primaryTeamId }),
    });
    const body: unknown = await response.json();
    input.assertCurrent();
    if (response.ok) return body;
    const scopeDenial = readActionCredentialScopeDeniedHttpFailureV1(response.status, body);
    if (scopeDenial) throw new SessionInitialAccessEnvelopeHostError(scopeDenial.errorCode, response.status);
    const rejection = SessionAccessErrorCodeV1Schema.safeParse(body && typeof body === 'object' && 'error' in body ? body.error : undefined);
    if (rejection.success) throw Object.assign(new Error(rejection.data), { code: rejection.data, status: response.status });
    if (response.status === 401 || response.status === 403) throw new SessionInitialAccessEnvelopeHostError('not_authenticated', response.status);
    if (response.status === 404) throw new SessionInitialAccessEnvelopeHostError('unsupported_action', 404);
    throw new SessionInitialAccessEnvelopeHostError('session_access_request_failed', response.status);
}
