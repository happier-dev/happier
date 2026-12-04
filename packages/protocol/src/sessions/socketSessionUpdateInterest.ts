export const SESSION_UPDATE_INTEREST_SOCKET_AUTH_FIELD = 'sessionUpdateInterest';

export function readSessionUpdateInterestFromSocketAuth(auth: Readonly<Record<string, unknown>>): string | undefined {
    const interest = auth[SESSION_UPDATE_INTEREST_SOCKET_AUTH_FIELD];
    return typeof interest === 'string' && interest.length > 0 && interest === interest.trim()
        ? interest
        : undefined;
}
