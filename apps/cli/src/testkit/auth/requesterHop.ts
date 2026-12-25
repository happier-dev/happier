import { AUTH_TOKEN_KIND_AUTHORITIES, type AuthTokenKind } from '@happier-dev/protocol';

type AccountSignIn<Encryption extends object = never> = Readonly<{
    accountId: string;
    kind?: AuthTokenKind;
    tokenEpoch?: number;
    encryption?: Encryption | null;
    storedSession?: boolean;
}>;

/** Home transport fixtures accept these test bearers. Consumers use the production credential readers. */
export function createRequesterHopAccount(input: AccountSignIn): Readonly<{
    accountId: string;
    credentials: { token: string; credentialProvenance?: 'stored_session'; encryption: null };
}>;
export function createRequesterHopAccount<Encryption extends object>(input: AccountSignIn<Encryption>): Readonly<{
    accountId: string;
    credentials: { token: string; credentialProvenance?: 'stored_session'; encryption: Encryption }
        | { token: string; credentialProvenance?: 'stored_session'; encryption: null };
}>;
export function createRequesterHopAccount<Encryption extends object>(
    { accountId, kind, tokenEpoch, encryption, storedSession }: AccountSignIn<Encryption>,
) {
    const payload = {
        sub: accountId,
        ...(tokenEpoch === undefined ? {} : { tokenEpoch }),
        ...(kind ? { provenance: { v: 1, kind, authority: AUTH_TOKEN_KIND_AUTHORITIES[kind] } } : {}),
    };
    const bearer = {
        token: `e30.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`,
        ...(storedSession ? { credentialProvenance: 'stored_session' as const } : {}),
    };
    return { accountId, credentials: encryption ? { ...bearer, encryption } : { ...bearer, encryption: null } };
}

/** Keep the expected Home identity separate from the sign-in supplied at the hop. */
export function createRequesterHopFixture(options: Readonly<{
    installed: AccountSignIn;
    requester: AccountSignIn;
    foreign: AccountSignIn;
    sessionId: string;
}>) {
    const installed = createRequesterHopAccount(options.installed);
    const requester = createRequesterHopAccount(options.requester);
    const foreign = createRequesterHopAccount(options.foreign);
    return {
        installed,
        requester,
        foreign,
        atHop: requester,
        agentSession: { kind: 'session' as const, sessionId: options.sessionId },
    };
}
