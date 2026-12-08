import { z } from "zod/mini";
import { PRESENT_USER_REQUIRED_ERROR } from "./apiTokenRouteAdmission";

export { PRESENT_USER_REQUIRED_ERROR } from "./apiTokenRouteAdmission";

// Route imports can reach this guard while the admission module is still initializing.
// Resolve its shared error code at parse time rather than capture an undefined literal.
export const PresentUserRequiredResponseSchema = z.lazy(() => z.strictObject({
    error: z.literal(PRESENT_USER_REQUIRED_ERROR),
}));

type AuthenticatedRouteRequest = Readonly<{
    /** Current verifier projection; absent or unknown provenance fails closed. */
    authTokenKind?: unknown;
}>;

type AuthenticatedRouteReply = Readonly<{
    code: (statusCode: 403) => {
        send: (payload: Readonly<{ error: typeof PRESENT_USER_REQUIRED_ERROR }>) => unknown;
    };
}>;

/**
 * A person-class credential: an Account (app) or terminal (CLI login) credential. Scoped
 * credentials are never a person: API tokens, Account Directory credentials (identity
 * operations only), ephemeral Session runners, and missing or unknown provenance.
 * The route guard below and the Session consent write gate share this one decision.
 */
export function isPresentUserAuthTokenKind(authTokenKind: unknown): boolean {
    return authTokenKind === "account" || authTokenKind === "terminal";
}

/**
 * Admits only a person-class credential: an Account (app) or terminal (CLI
 * login) credential, whatever its per-invocation authority. An
 * `account_automation` authority ceiling attributes an agent- or
 * plugin-originated call; the host Action executor's per-Action approval
 * policy gates that call, so the ceiling does not make this route refuse.
 * Authentication remains responsible for absent and invalid bearers.
 */
export async function requirePresentUser(
    request: AuthenticatedRouteRequest,
    reply: AuthenticatedRouteReply,
): Promise<unknown> {
    if (isPresentUserAuthTokenKind(request.authTokenKind)) return undefined;
    return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
}

/** Machine custody cannot exercise the app's administrative authority. */
export function isNonMachinePresentUserSignIn(request: AuthenticatedRouteRequest & Readonly<{
    authAuthority?: unknown;
    authMachineId?: unknown;
    authTokenLegacy?: unknown;
}>): boolean {
    return request.authTokenKind === 'account' && request.authAuthority === 'present_user'
        && request.authTokenLegacy === false && request.authMachineId === null;
}

export async function requireNonMachinePresentUserSignIn(
    request: Parameters<typeof isNonMachinePresentUserSignIn>[0],
    reply: AuthenticatedRouteReply,
): Promise<unknown> {
    if (isNonMachinePresentUserSignIn(request)) return undefined;
    return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
}
