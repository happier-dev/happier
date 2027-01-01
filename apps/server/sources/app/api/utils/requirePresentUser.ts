import { z } from "zod/mini";
import { hasFullMachineCustody, readRequestMachineDriveReach, type MachineDrivePolicy } from "@/app/machines/machineDriveReach";
import { hasVerifiedMachineBinding, isMachineCliSignIn } from "@/app/auth/accountSignIns";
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
 * The credential kind behind a write that only the person may make. Another person's computer works
 * with an ordinary kind, under the sign-in the Home made for it or in an Action it signs, but what
 * it writes is never the person's own. Their own computer's signed Actions are.
 */
export function readPersonWriterTokenKind(writer: Readonly<{
    authTokenKind?: unknown;
    authOtherComputer?: unknown;
    userId?: string;
    externalActionExecutionCustodianAccountId?: string;
}>): unknown {
    const signedByOtherComputer = writer.externalActionExecutionCustodianAccountId !== undefined
        && writer.externalActionExecutionCustodianAccountId !== writer.userId;
    return writer.authOtherComputer || signedByOtherComputer ? undefined : writer.authTokenKind;
}

/**
 * The one decision that the person themself made this request: their own current
 * Account (app) or terminal (CLI login) credential at present-user authority. An
 * agent- or plugin-originated call carries the `account_automation` ceiling, an
 * Agent Session runner carries its runtime principal, and an admitted Action
 * continuation was already authorized; none of these is the present person.
 * Accepted: an agent shell that uses the person's own CLI login on their Machine
 * without the ceiling is indistinguishable from the person (owner ruling 12-15).
 */
export function isVerifiedPresentPersonRequest(request: Readonly<{
    authTokenKind?: unknown;
    authAuthority?: unknown;
    authTokenLegacy?: unknown;
    sessionRuntimePrincipal?: unknown;
    externalActionExecutionAuthorized?: unknown;
}>): boolean {
    return isPresentUserAuthTokenKind(request.authTokenKind) && request.authAuthority === "present_user"
        && request.authTokenLegacy === false && !request.sessionRuntimePrincipal
        && request.externalActionExecutionAuthorized !== true;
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

/**
 * A sign-in the Home made for another person's computer runs this Account's work there. It never
 * opens another way into the Account (another sign-in, a linked identity, a registered Machine or
 * runner), gives a plugin or person lasting access, ends an identity or API token, or changes
 * the whole Account (its encryption, paid servers, accepted terms) or what its other Machines may do.
 * This covers the sign-in used directly. A signed Action carries no such mark, and that computer
 * signs it itself: approved work still passes, and the Home does not check the approval here.
 */
export async function requireOwnSignIn(
    request: AuthenticatedRouteRequest & Readonly<{ authOtherComputer?: unknown }>,
    reply: AuthenticatedRouteReply,
): Promise<unknown> {
    return request.authOtherComputer ? refuseOtherComputerSignIn(request, reply) : requirePresentUser(request, reply);
}

/** Only that refusal, for a route that other credentials (an API token's Action) may use too. */
export async function refuseOtherComputerSignIn(
    request: Readonly<{ authOtherComputer?: unknown }>,
    reply: AuthenticatedRouteReply,
): Promise<unknown> {
    return request.authOtherComputer ? reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR }) : undefined;
}

/** Machine custody cannot exercise the app's administrative authority. */
export function isNonMachinePresentUserSignIn(request: AuthenticatedRouteRequest & Readonly<{
    authAuthority?: unknown;
    authMachineId?: string | null;
    authTokenLegacy?: unknown;
}>): boolean {
    return request.authTokenKind === 'account' && request.authAuthority === 'present_user'
        && request.authTokenLegacy === false
        && request.authMachineId !== undefined && !hasVerifiedMachineBinding(request.authMachineId);
}

export async function requireNonMachinePresentUserSignIn(
    request: Parameters<typeof isNonMachinePresentUserSignIn>[0],
    reply: AuthenticatedRouteReply,
): Promise<unknown> {
    if (isNonMachinePresentUserSignIn(request)) return undefined;
    return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
}

export async function requireFullAppPresentUserSignIn(
    request: Parameters<typeof isNonMachinePresentUserSignIn>[0] & Readonly<{
        authSignInId?: string; authOtherComputer?: unknown;
    }>,
    reply: AuthenticatedRouteReply,
): Promise<unknown> {
    if (request.authSignInId && !request.authOtherComputer) return requireNonMachinePresentUserSignIn(request, reply);
    return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
}

/**
 * This computer's own CLI sign-in: a terminal, or the Account sign-in a recovery key or
 * password login stores once Home has tied it to its Machine (`Machine.signInId`). Both keep
 * what a terminal has where this is asked; an Account sign-in with no Machine is the app and
 * gains nothing here.
 */
export function isDirectMachineSignIn(request: AuthenticatedRouteRequest & Readonly<{
    authMachineId?: string | null;
    authSignInId?: string;
    authTerminalCredential?: unknown;
    authTokenLegacy?: unknown;
    authOtherComputer?: unknown;
    externalActionExecutionAuthorized?: unknown;
}>): boolean {
    return isMachineCliSignIn(request) && !request.authOtherComputer
        && request.authTokenLegacy === false && request.authSignInId !== undefined
        && request.authTerminalCredential === undefined && !request.externalActionExecutionAuthorized;
}

type PairingSignInFacts = AuthenticatedRouteRequest & Readonly<{
    authAuthority?: unknown;
    authSignInId?: string;
    authTerminalCredential?: unknown;
    authTokenLegacy?: unknown;
}>;

/** Device approval requires current, interactive Account authority. A Full Machine
 * has Account custody, while a Restricted Machine has only installation custody. */
export function isPairingPresentUserSignIn(
    request: PairingSignInFacts,
    machineId: string | null | undefined,
    machineDriveReach: MachineDrivePolicy | undefined,
): boolean {
    if (!isPresentUserAuthTokenKind(request.authTokenKind) || request.authAuthority !== "present_user"
        || request.authTokenLegacy !== false || !request.authSignInId || request.authTerminalCredential !== undefined) return false;
    if (machineId === null) return request.authTokenKind === "account";
    return machineId !== undefined && hasFullMachineCustody(machineDriveReach);
}

export async function requirePairingPresentUserSignIn(
    request: PairingSignInFacts & Readonly<{ authMachineId?: string | null }>,
    reply: AuthenticatedRouteReply,
): Promise<unknown> {
    if (isPairingPresentUserSignIn(request, request.authMachineId, readRequestMachineDriveReach(request))) return undefined;
    return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
}
