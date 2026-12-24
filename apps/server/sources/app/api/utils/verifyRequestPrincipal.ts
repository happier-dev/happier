import {
    AUTH_TOKEN_AUTHENTICATION_EVIDENCE_MAX_ITEMS,
    AUTH_TOKEN_KIND_AUTHORITIES,
    authTokenAuthenticationEvidenceIdentityV1,
    type AuthTokenAuthority,
    type AuthTokenKind,
    type AuthTokenProvenanceAny,
    type AuthTokenAuthenticationEvidenceV1,
} from '@happier-dev/protocol/auth/authToken';

import {
    auth,
    type AuthTokenVerificationDisposition,
    type VerifiedApiTokenPrincipal,
    type VerifiedAuthToken,
} from "@/app/auth/auth";
import type { VerifiedEphemeralSessionRunnerPrincipal } from "@happier-dev/protocol/ephemeralRunner/principal";
import { enforceLoginEligibility, tryEnforceLoginEligibilitySync } from "@/app/auth/enforceLoginEligibility";
import type { LoginEligibilityResult } from "@/app/auth/loginEligibilityResult";

type MemoizedRequestTokenDisposition = Readonly<{
    token: string;
    allowLegacyHome: boolean;
    disposition: AuthTokenVerificationDisposition;
}>;

const requestTokenDispositionSymbol = Symbol("request-token-disposition");
type RequestWithMemoizedTokenDisposition = {
    [requestTokenDispositionSymbol]?: MemoizedRequestTokenDisposition;
};
const requestTokenDispositionFallbackWeakMap = new WeakMap<object, MemoizedRequestTokenDisposition>();
let hasNonExtensibleMemoizedRequest = false;

function readMemoizedRequestTokenDisposition(
    request: object | null | undefined,
): MemoizedRequestTokenDisposition | undefined {
    if (!request) return undefined;
    const direct = (request as RequestWithMemoizedTokenDisposition)[requestTokenDispositionSymbol];
    if (direct !== undefined) return direct;
    return hasNonExtensibleMemoizedRequest ? requestTokenDispositionFallbackWeakMap.get(request) : undefined;
}

function writeMemoizedRequestTokenDisposition(
    request: object,
    entry: MemoizedRequestTokenDisposition,
): void {
    if (Object.isExtensible(request)) {
        (request as RequestWithMemoizedTokenDisposition)[requestTokenDispositionSymbol] = entry;
    } else {
        hasNonExtensibleMemoizedRequest = true;
        requestTokenDispositionFallbackWeakMap.set(request, entry);
    }
}

/**
 * Verify a request's bearer token disposition at most once per HTTP request
 * object for the exact `(token, allowLegacyHome)` pair.
 *
 * Shared between rate-limit key generation (`onRequest`) and `verifyRequestPrincipal`
 * (`preHandler`) so an authenticated, rate-limited request avoids verifying the
 * same bearer token and AccountSignIn row twice. Scoped strictly to one request
 * object — never cached across requests.
 */
export async function verifyRequestTokenDispositionOnce(
    request: object | null | undefined,
    token: string,
    options: Readonly<{ allowLegacyHome: boolean }>,
): Promise<AuthTokenVerificationDisposition> {
    const cached = readMemoizedRequestTokenDisposition(request);
    if (
        cached
        && cached.token === token
        && cached.allowLegacyHome === options.allowLegacyHome
    ) {
        return cached.disposition;
    }
    const disposition = await auth.verifyTokenDisposition(token, options);
    if (request) {
        writeMemoizedRequestTokenDisposition(request, {
            token,
            allowLegacyHome: options.allowLegacyHome,
            disposition,
        });
    }
    return disposition;
}

/**
 * The one bearer-credential verification every HTTP entry point performs.
 *
 * The authenticating decorator and the public auth-entry projection ask exactly
 * the same question — is this an actual, currently eligible Home credential, and
 * which closed provenance did the server itself sign — so it is answered once
 * here. A second verifier is the split brain this module exists to prevent: a
 * public route that decided membership disclosure from a differently-parsed
 * credential would be a security divergence, not a convenience.
 *
 * What this module deliberately does not do is decide HTTP status, route
 * admission, or what an unverified caller may see. Rejection shape belongs to
 * the decorator; treating absence as anonymity belongs to the optional caller.
 */

export type VerifiedRequestPrincipal = Readonly<{
    accountId: string;
    tokenEpoch?: number;
    signIn?: VerifiedAuthToken["signIn"];
    predecessorMachine?: VerifiedAuthToken["predecessorMachine"];
    restrictedMachine?: VerifiedAuthToken["restrictedMachine"];
    otherComputer?: VerifiedAuthToken["otherComputer"];
    legacySignIn?: true;
    terminalPairingClaimConsumed?: true;
    kind: AuthTokenKind;
    authority: AuthTokenProvenanceAny["authority"];
    legacy: boolean;
    apiTokenPrincipal: VerifiedApiTokenPrincipal | null;
    sessionRuntimePrincipal: VerifiedEphemeralSessionRunnerPrincipal | null;
    authenticationEvidence?: readonly AuthTokenAuthenticationEvidenceV1[];
    terminalCredential?: VerifiedAuthToken["terminalCredential"];
}>;

export type RequestPrincipalVerification =
    /** No bearer credential was presented at all. */
    | Readonly<{ status: "absent" }>
    /**
     * A credential was presented but is not a currently valid, server-signed
     * Home credential, or its provenance is missing/unknown. Unknown provenance
     * is invalid rather than an ordinary Account credential.
     */
    | Readonly<{ status: "invalid" }>
    /** A verified restricted credential whose live scope is no longer current. */
    | Readonly<{
        status: "rejected_restricted";
        kind: "ephemeral_session_runner";
    }>
    /** The credential verified, but its Account may not currently sign in. */
    | Readonly<{ status: "ineligible"; eligibility: Extract<LoginEligibilityResult, { ok: false }> }>
    | Readonly<{ status: "verified"; principal: VerifiedRequestPrincipal }>;

type VerifiedTokenProvenance = Readonly<{
    userId: string;
    tokenEpoch?: number;
    signIn?: VerifiedAuthToken["signIn"];
    predecessorMachine?: VerifiedAuthToken["predecessorMachine"];
    restrictedMachine?: VerifiedAuthToken["restrictedMachine"];
    otherComputer?: VerifiedAuthToken["otherComputer"];
    legacySignIn?: VerifiedAuthToken["legacySignIn"];
    terminalCredential?: VerifiedAuthToken["terminalCredential"];
    extras?: unknown;
    authTokenKind?: unknown;
    authority?: unknown;
    authTokenMintedAuthority?: unknown;
    legacy: boolean;
    apiTokenPrincipal?: VerifiedApiTokenPrincipal;
    ephemeralSessionRunnerPrincipal?: VerifiedEphemeralSessionRunnerPrincipal;
    authenticationEvidence?: readonly AuthTokenAuthenticationEvidenceV1[];
}>;

function parseClosedAuthTokenAuthority(value: unknown): AuthTokenAuthority | null {
    return value === "present_user" || value === "account_automation" || value === "session_runtime"
        ? value
        : null;
}

function parseClosedAuthTokenKind(value: unknown): AuthTokenKind | null {
    return typeof value === "string" && Object.prototype.hasOwnProperty.call(AUTH_TOKEN_KIND_AUTHORITIES, value)
        ? (value as AuthTokenKind)
        : null;
}

function parseTrimmedEvidenceString(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed.length >= 1 && trimmed.length <= 512 ? trimmed : null;
}

const verifiedFrozenEvidenceCache = new WeakMap<
    readonly AuthTokenAuthenticationEvidenceV1[],
    AuthTokenAuthenticationEvidenceV1[] | null
>();

function parseStrictAuthenticationEvidenceSet(
    raw: unknown,
): AuthTokenAuthenticationEvidenceV1[] | null {
    if (Array.isArray(raw)) {
        // Only frozen arrays are ever inserted below, and frozenness is monotonic in JS,
        // so a WeakMap hit avoids the C++ Object.isFrozen descriptor walk on every request.
        const cached = verifiedFrozenEvidenceCache.get(raw);
        if (cached !== undefined) return cached;
    }
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > AUTH_TOKEN_AUTHENTICATION_EVIDENCE_MAX_ITEMS) {
        return null;
    }
    const len = raw.length;
    const parsed: AuthTokenAuthenticationEvidenceV1[] = new Array(len);
    const seen = len > 1 ? new Set<string>() : null;
    for (let i = 0; i < len; i += 1) {
        const entry = raw[i];
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return null;
        const record = entry as Record<string, unknown>;
        let keyCount = 0;
        for (const k in record) {
            if (Object.prototype.hasOwnProperty.call(record, k)) keyCount += 1;
        }
        let item: AuthTokenAuthenticationEvidenceV1;
        if (record.kind === "home_method") {
            if (keyCount !== 2) return null;
            const methodId = parseTrimmedEvidenceString(record.methodId);
            if (methodId === null) return null;
            item = { kind: "home_method", methodId };
        } else if (record.kind === "provider") {
            const hasTeamConnectionId = Object.prototype.hasOwnProperty.call(record, "teamConnectionId");
            if (keyCount !== (hasTeamConnectionId ? 5 : 4)) return null;
            const providerId = parseTrimmedEvidenceString(record.providerId);
            const identityId = parseTrimmedEvidenceString(record.identityId);
            const runtimeFingerprint = parseTrimmedEvidenceString(record.runtimeFingerprint);
            if (providerId === null || identityId === null || runtimeFingerprint === null) return null;
            if (hasTeamConnectionId && record.teamConnectionId !== undefined) {
                const teamConnectionId = parseTrimmedEvidenceString(record.teamConnectionId);
                if (teamConnectionId === null) return null;
                item = { kind: "provider", providerId, identityId, runtimeFingerprint, teamConnectionId };
            } else {
                item = { kind: "provider", providerId, identityId, runtimeFingerprint };
            }
        } else {
            return null;
        }
        if (seen !== null) {
            const identity = authTokenAuthenticationEvidenceIdentityV1(item);
            if (seen.has(identity)) return null;
            seen.add(identity);
        }
        parsed[i] = item;
    }
    if (Object.isFrozen(raw)) {
        for (let i = 0; i < len; i += 1) Object.freeze(parsed[i]);
        Object.freeze(parsed);
        verifiedFrozenEvidenceCache.set(raw as readonly AuthTokenAuthenticationEvidenceV1[], parsed);
    }
    return parsed;
}

function resolveVerifiedAuthTokenKind(
    verified: VerifiedTokenProvenance,
): AuthTokenKind | null {
    const kind = parseClosedAuthTokenKind(verified.authTokenKind);
    const authority = parseClosedAuthTokenAuthority(verified.authTokenMintedAuthority ?? verified.authority);
    if (!kind || !authority || AUTH_TOKEN_KIND_AUTHORITIES[kind] !== authority) return null;

    // Database-backed API tokens are resolved by their row owner and are not
    // signed-session V2 tokens. Reuse the closed kind/authority mapping only
    // to validate that explicit principal; never route it through the signed
    // provenance reader or invent authentication evidence for it.
    if (verified.apiTokenPrincipal) {
        if (verified.legacy || kind !== "api_token") return null;
        return kind;
    }
    if (verified.legacy || verified.authenticationEvidence === undefined) {
        return kind;
    }
    return parseStrictAuthenticationEvidenceSet(verified.authenticationEvidence) ? kind : null;
}

/**
 * An automation principal is only usable when the token owner's own row agrees
 * with the signed credential. A mismatch is a rejected credential rather than a
 * downgrade to an ordinary Account.
 */
export function resolveVerifiedApiTokenPrincipal(
    verified: VerifiedTokenProvenance,
    tokenKind: AuthTokenKind,
): VerifiedApiTokenPrincipal | null {
    if (tokenKind !== "api_token") return null;
    const principal = verified.apiTokenPrincipal;
    if (
        !principal
        || principal.authority !== "account_automation"
        || principal.accountId !== verified.userId
        || !principal.accountId.trim()
        || !principal.principalId.trim()
        || !principal.credentialId.trim()
    ) {
        return null;
    }
    return principal;
}

/**
 * `null` means no bearer credential was presented. An empty bearer value is a
 * presented credential that fails verification, which is a different outcome
 * from absence and must not be collapsed into it.
 */
export function readBearerCredential(authorizationHeader: unknown): string | null {
    if (typeof authorizationHeader !== "string" || !authorizationHeader.startsWith("Bearer ")) {
        return null;
    }
    return authorizationHeader.substring(7);
}

const ALLOW_LEGACY_HOME_OPTIONS: Readonly<{ allowLegacyHome: boolean }> = Object.freeze({ allowLegacyHome: true });
const STRICT_HOME_OPTIONS: Readonly<{ allowLegacyHome: boolean }> = Object.freeze({ allowLegacyHome: false });

/**
 * Verify one request's bearer credential through the canonical token and
 * login-eligibility owners.
 *
 * `allowLegacyHomeToken` preserves ordinary-Home compatibility without
 * granting pre-marker credentials authority in route families (including
 * Account Directory and Teams) that require the strict current verifier.
 */
export async function verifyRequestPrincipal(input: Readonly<{
    authorizationHeader: unknown;
    allowLegacyHomeToken: boolean;
    /** The request's Home overlay reader, which carries the live sign-in policy. */
    readEnv: () => Promise<NodeJS.ProcessEnv>;
    /** Optional HTTP request object for per-request token-disposition reuse. */
    request?: object;
    /** Optional pre-parsed bearer token from `readBearerCredential(authorizationHeader)`. */
    bearerToken?: string;
}>): Promise<RequestPrincipalVerification> {
    const token = input.bearerToken !== undefined ? input.bearerToken : readBearerCredential(input.authorizationHeader);
    if (token === null) return { status: "absent" };

    let disposition: AuthTokenVerificationDisposition;
    const cachedEntry = readMemoizedRequestTokenDisposition(input.request);
    if (
        cachedEntry !== undefined
        && cachedEntry.token === token
        && cachedEntry.allowLegacyHome === input.allowLegacyHomeToken
    ) {
        disposition = cachedEntry.disposition;
    } else {
        disposition = await auth.verifyTokenDisposition(
            token,
            input.allowLegacyHomeToken ? ALLOW_LEGACY_HOME_OPTIONS : STRICT_HOME_OPTIONS,
        );
        if (input.request) {
            writeMemoizedRequestTokenDisposition(input.request, {
                token,
                allowLegacyHome: input.allowLegacyHomeToken,
                disposition,
            });
        }
    }
    if (disposition.status === "rejected_restricted") {
        return { status: "rejected_restricted", kind: disposition.authTokenKind };
    }
    if (disposition.status === "invalid") return { status: "invalid" };
    const verified: VerifiedTokenProvenance = disposition.credential;

    // Provenance is resolved before eligibility or any consumer can observe the
    // subject, so a missing or future marker cannot default to an ordinary
    // Account credential.
    const kind = resolveVerifiedAuthTokenKind(verified);
    if (!kind) return { status: "invalid" };
    const effectiveAuthority = parseClosedAuthTokenAuthority(verified.authority);
    if (!effectiveAuthority) return { status: "invalid" };

    const sessionRuntimePrincipal = kind === "ephemeral_session_runner"
        ? verified.ephemeralSessionRunnerPrincipal ?? null
        : null;
    if (
        kind === "ephemeral_session_runner"
        && (
            sessionRuntimePrincipal === null
            || sessionRuntimePrincipal.accountId !== verified.userId
        )
    ) return { status: "invalid" };

    const eligibility = tryEnforceLoginEligibilitySync(verified.userId, disposition.credential)
        ?? await enforceLoginEligibility({
            accountId: verified.userId,
            readEnv: input.readEnv,
            verifiedCredential: disposition.credential,
        });
    if (!eligibility.ok) return { status: "ineligible", eligibility };

    const extras = verified.extras;
    const terminalPairingClaimConsumed = kind === "terminal" && verified.signIn
        && extras !== null && typeof extras === "object"
        && "terminalPairingClaimConsumedV1" in extras && extras.terminalPairingClaimConsumedV1 === true
        && "session" in extras && extras.session === verified.signIn.id
        && !("deploymentAppEnrollment" in extras);

    const principal: {
        accountId: string;
        tokenEpoch?: number;
        signIn?: VerifiedAuthToken["signIn"];
        predecessorMachine?: VerifiedAuthToken["predecessorMachine"];
        restrictedMachine?: VerifiedAuthToken["restrictedMachine"];
        otherComputer?: VerifiedAuthToken["otherComputer"];
        legacySignIn?: true;
        terminalPairingClaimConsumed?: true;
        kind: AuthTokenKind;
        authority: AuthTokenProvenanceAny["authority"];
        legacy: boolean;
        apiTokenPrincipal: VerifiedApiTokenPrincipal | null;
        sessionRuntimePrincipal: VerifiedEphemeralSessionRunnerPrincipal | null;
        authenticationEvidence?: readonly AuthTokenAuthenticationEvidenceV1[];
        terminalCredential?: VerifiedAuthToken["terminalCredential"];
    } = {
        accountId: verified.userId,
        kind,
        authority: effectiveAuthority,
        legacy: verified.legacy,
        apiTokenPrincipal: resolveVerifiedApiTokenPrincipal(verified, kind),
        sessionRuntimePrincipal,
    };
    if (verified.tokenEpoch !== undefined) principal.tokenEpoch = verified.tokenEpoch;
    if (verified.signIn) principal.signIn = verified.signIn;
    if (verified.predecessorMachine) principal.predecessorMachine = verified.predecessorMachine;
    if (verified.restrictedMachine) principal.restrictedMachine = verified.restrictedMachine;
    if (verified.otherComputer) principal.otherComputer = verified.otherComputer;
    if (verified.legacySignIn) principal.legacySignIn = true;
    if (terminalPairingClaimConsumed) principal.terminalPairingClaimConsumed = true;
    if (verified.terminalCredential) principal.terminalCredential = verified.terminalCredential;
    if (verified.authenticationEvidence) principal.authenticationEvidence = verified.authenticationEvidence;

    return {
        status: "verified",
        principal,
    };
}
