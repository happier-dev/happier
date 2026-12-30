import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveMtlsHomeAdmission } from "@/app/auth/methods/mtlsHomeAdmission";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { z } from "zod/mini";
import { AccountEncryptionMigrateExternalAuthBindingDigestV1Schema } from '@happier-dev/protocol/account/encryptionMigrate';
import { PasswordCredentialMutationDigestV1Schema } from '@happier-dev/protocol/auth/passwordMutationChallenge';
import { MtlsDirectHomeSignInInputV1Schema, MtlsDirectSignInInputV1Schema, MtlsDirectoryPlainSignInOptionsV1Schema, TeamInvitationAccountAdmissionV1Schema } from '@happier-dev/protocol/auth/accountAdmission';
import { AccountMtlsIdentityConnectChallengeV1Schema } from '@happier-dev/protocol/auth/accountSecurity';
import { HostedTermsAcceptanceSchema } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import {
    KEY_CHALLENGE_SIGNATURE_MAX_BASE64_LENGTH,
    KeyChallengeProofSuiteSchema,
} from '@happier-dev/protocol/auth/keyChallenge';

import type { Fastify } from "@/app/api/types";
import { readCurrentServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { renderPublicLinkNoticeHtml, wantsLinkNotice } from "@/app/api/routes/share/publicShareViewerLanding";
import { db } from "@/storage/db";
import { AccountSignInMissingError, auth } from "@/app/auth/auth";
import { AuthenticationEvidenceLimitError, mergeCurrentAuthenticationEvidenceInTx } from "@/app/auth/authenticationEvidence";
import { qualifyTeamAuthenticationInTx } from "@/app/auth/entry/qualifyTeamAuthentication";
import { accountDirectoryAuthErrorHandler } from "@/app/accountDirectory/accountDirectoryErrors";
import { readAuthMtlsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { acceptsMtlsIdentityBinding, isMtlsForwardedAuthenticationEnabled, ownsMtlsLinkUnderAnotherSourceInTx, readMtlsMappingAdmission, readMtlsRequestEvidence, resolveUnrecordedMtlsMappingInTx } from "@/app/auth/providers/mtls/mtlsIdentity";
import { PresentUserRequiredResponseSchema, requireOwnSignIn } from "@/app/api/utils/requirePresentUser";
import {
    applySignedInMtlsIdentityInTx,
    MtlsIdentitySnapshotStaleError,
    ProviderAlreadyLinkedError,
    readMtlsIdentityForAccountInTx,
} from "@/app/auth/providers/accountIdentityLifecycle";
import { resolveKeylessAccountsEnabled } from "@/app/features/e2ee/resolveKeylessAccountsEnabled";
import {
    isTrulyKeylessPlainAccountRow,
} from "@/app/encryption/accountEncryptionMode";
import { buildPublicHomeUrl, resolveConfiguredPublicServerUrl } from "@/app/serverUrls/effectiveServerUrls";
import {
    acquireMtlsAuthenticationClaimInTx,
    beginMtlsBrowserHandoff,
    completeMtlsBrowserHandoffInTx,
    consumeAcquiredMtlsAuthenticationClaimInTx,
    createMtlsAccountClaimCodeInTx,
    createMtlsBrowserHandoffInTx,
    createMtlsClaimCode,
    MtlsBrowserPurposeSchema,
    MtlsEnrollmentClaimPurposeSchema,
    MtlsDirectoryClaimPurposeSchema,
    resolveDirectoryMtlsScope,
    type MtlsAuthenticationClaim,
    type MtlsIdentityClaimAuthorization,
    MtlsIdentityClaimPurposeSchema,
    MtlsIdentityTeamIdSchema,
    MtlsProofHashSchema,
    resolveMtlsSecurityBinding,
} from "./mtlsClaimCode";
import type { HomeGovernancePolicyRecord } from "@/app/home/governance/governancePolicy";
import { readHomeConfigEnvAndPolicyInTx, recordFirstMtlsMappingInTx } from "@/app/home/settings/homeSettings";
import {
    resolveTeamInvitationFreshAccountAdmissionReferenceInTx,
    TeamInvitationFreshAccountAdmissionAbort,
} from "@/app/teams/invitations/freshAccountAdmission";
import { TeamInvitationPostAuthContinuationV1Schema } from '@happier-dev/protocol/teams/invitation';
import { isTeamMembershipAdmissionEnabled } from "@/app/teams/memberships/membershipService";
import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE } from "@/app/teams/memberships/effectiveMembership";
import {
    finalizeMtlsAuthenticationInTx,
    isMtlsAcceptedByCurrentTeamPolicyInTx,
    MtlsFinalizationAbort,
} from "./finalizeMtlsAuthentication";
import {
    finalizeMtlsAccountEnrollmentInTx,
    MtlsEnrollmentIdentityUnavailable,
    resolveMtlsAccountEnrollmentInTx,
} from "./finalizeMtlsAccountEnrollment";
import { readRequestHomeEnv, readRequestHomeGovernancePolicy, readRequestHomeLoginEligibilityEnv } from "@/app/home/settings/requestHomeEnv";
import { prepareSameServiceHomeEntry } from "@/app/accountDirectory/accountDirectoryService";
import { FreshAccountProvisionAbort } from '@/app/auth/provisionFreshAccountInTx';

const MTLS_BROWSER_START_PATH = "/v1/auth/mtls/start";

const MTLS_FINALIZATION_FORBIDDEN_SCHEMA = z.object({
    error: z.enum(["e2ee-required", "not-eligible", "account-disabled", "terms_acceptance_required", "invalid-code", "keyed-authentication-required", "signup-provider-disabled"]),
    teamInvitation: z.optional(z.literal(true)),
});

const MTLS_STEP_UP_REQUEST_SCHEMA = z.discriminatedUnion("purpose", [
    z.strictObject({
        purpose: z.literal("account_encryption_first_key"),
        proofHash: z.string().check(z.regex(/^[0-9a-f]{64}$/)),
        requestDigest: AccountEncryptionMigrateExternalAuthBindingDigestV1Schema,
    }),
    z.strictObject({
        purpose: z.literal("account_password_enrollment"),
        proofHash: z.string().check(z.regex(/^[0-9a-f]{64}$/)),
        requestDigest: PasswordCredentialMutationDigestV1Schema,
    }),
]);

const MTLS_IDENTITY_START_SCHEMA = z.strictObject({
    purpose: MtlsIdentityClaimPurposeSchema,
    proofHash: MtlsProofHashSchema,
});

const MTLS_TEAM_IDENTITY_START_SCHEMA = z.extend(MTLS_IDENTITY_START_SCHEMA, {
    purpose: z.literal("account_identity_connect"),
    teamId: MtlsIdentityTeamIdSchema,
});

const MTLS_DIRECT_IDENTITY_START_SCHEMA = z.union([MTLS_IDENTITY_START_SCHEMA, MTLS_TEAM_IDENTITY_START_SCHEMA]);

const MTLS_ENROLLMENT_START_SCHEMA = z.strictObject({
    purpose: MtlsEnrollmentClaimPurposeSchema,
    proofHash: MtlsProofHashSchema,
    teamId: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(512))),
    admission: z.optional(TeamInvitationAccountAdmissionV1Schema),
    credentialKind: MtlsDirectHomeSignInInputV1Schema.shape.credentialKind,
});

const MTLS_CLAIM_PROOF_FIELDS = {
    code: z.string(),
    proof: z.string().check(z.minLength(1)),
};

const MTLS_IDENTITY_PREVIEW_SCHEMA = z.strictObject({
    purpose: MtlsIdentityClaimPurposeSchema,
    ...MTLS_CLAIM_PROOF_FIELDS,
});

const MTLS_BROWSER_START_BODY_SCHEMA = z.union([
    z.extend(MTLS_IDENTITY_START_SCHEMA, { returnTo: z.string() }),
    z.extend(MTLS_TEAM_IDENTITY_START_SCHEMA, { returnTo: z.string() }),
    z.strictObject({
        purpose: MtlsDirectoryClaimPurposeSchema,
        returnTo: z.string(),
        proofHash: MtlsProofHashSchema,
    }),
    z.strictObject({
        returnTo: z.string(),
        proofHash: MtlsProofHashSchema,
        teamId: z.string().check(z.trim(), z.minLength(1), z.maxLength(512)),
        purpose: z.optional(MtlsEnrollmentClaimPurposeSchema),
        admission: z.optional(TeamInvitationAccountAdmissionV1Schema),
    }),
]);

const MTLS_ENROLLMENT_CLAIM_STEP_SCHEMA = z.strictObject({
    purpose: MtlsEnrollmentClaimPurposeSchema,
    ...MTLS_CLAIM_PROOF_FIELDS,
    admissionReference: z.optional(z.string()),
});

const MTLS_ENROLLMENT_PROOF_FIELDS = {
    challengeId: z.string(),
    publicKey: z.string(),
    signature: z.string().check(z.maxLength(KEY_CHALLENGE_SIGNATURE_MAX_BASE64_LENGTH)),
    proofSuite: KeyChallengeProofSuiteSchema,
    contentPublicKey: z.string(),
    contentPublicKeySig: z.string(),
    termsAcceptance: z.optional(HostedTermsAcceptanceSchema),
};
const MTLS_DIRECTORY_CLAIM_FIELDS = {
    purpose: MtlsDirectoryClaimPurposeSchema,
    ...MTLS_CLAIM_PROOF_FIELDS,
};

const MTLS_CLAIM_REQUEST_SCHEMA = z.union([
    z.strictObject({
        ...MTLS_CLAIM_PROOF_FIELDS,
        admissionReference: z.optional(z.string()),
        provisionPlain: MtlsDirectHomeSignInInputV1Schema.shape.provisionPlain,
    }),
    MTLS_IDENTITY_PREVIEW_SCHEMA,
    MTLS_ENROLLMENT_CLAIM_STEP_SCHEMA,
    z.extend(MTLS_ENROLLMENT_CLAIM_STEP_SCHEMA, {
        ...MTLS_ENROLLMENT_PROOF_FIELDS,
        credentialKind: MtlsDirectHomeSignInInputV1Schema.shape.credentialKind,
    }),
    z.extend(MtlsDirectoryPlainSignInOptionsV1Schema, MTLS_DIRECTORY_CLAIM_FIELDS),
    z.strictObject({ ...MTLS_DIRECTORY_CLAIM_FIELDS, provisionE2ee: z.literal(true) }),
    z.strictObject({ ...MTLS_DIRECTORY_CLAIM_FIELDS, provisionE2ee: z.literal(true), ...MTLS_ENROLLMENT_PROOF_FIELDS }),
]);

function readClaimPurpose(body: unknown): unknown {
    return typeof body === "object" && body !== null && "purpose" in body ? body.purpose : undefined;
}

function isEnrollmentPurpose(body: unknown): boolean {
    return MtlsEnrollmentClaimPurposeSchema.safeParse(readClaimPurpose(body)).success;
}

function isIdentityPurpose(body: unknown): body is { purpose: MtlsIdentityClaimAuthorization["purpose"] } {
    return MtlsIdentityClaimPurposeSchema.safeParse(readClaimPurpose(body)).success;
}

function allowsMtlsIdentitySignIn(request: FastifyRequest, teamId: string | undefined): boolean {
    return teamId === undefined || (request.authTokenKind === "account" && request.authAuthority === "present_user");
}

async function canConnectMtlsIdentityInTx(tx: Tx, input: Readonly<{ env: NodeJS.ProcessEnv; homeGovernancePolicy: HomeGovernancePolicyRecord; accountId: string }>): Promise<boolean> {
    const account = await tx.account.findUnique({
        where: { id: input.accountId },
        select: { status: true, encryptionMode: true },
    });
    if (account?.status !== "active") return false;
    const admission = resolveMtlsHomeAdmission({
        env: input.env, homeAuthenticationPolicy: input.homeGovernancePolicy.authentication,
    });
    return admission.connect[account.encryptionMode === "e2ee" ? "e2ee" : "plain"];
}

async function prepareMtlsIdentityAuthorizationInTx(tx: Tx, input: Readonly<{
    env: NodeJS.ProcessEnv;
    homeGovernancePolicy: HomeGovernancePolicyRecord;
    ingressEnv: NodeJS.ProcessEnv;
    accountId: string;
    purpose: MtlsIdentityClaimAuthorization["purpose"];
    teamId?: string;
}>): Promise<Readonly<{ kind: "not-eligible" | "identity-changed" }> | Readonly<{
    kind: "prepared";
    scope: Omit<MtlsIdentityClaimAuthorization, "proofHash">;
}>> {
    if (resolveMtlsSecurityBinding(input.env) !== resolveMtlsSecurityBinding(input.ingressEnv)
        || !await canConnectMtlsIdentityInTx(tx, input)) return { kind: "not-eligible" };
    const current = await readMtlsIdentityForAccountInTx(tx, input.accountId);
    if (!input.teamId && input.purpose !== (current ? "account_identity_replace" : "account_identity_connect")) {
        return { kind: "identity-changed" };
    }
    return {
        kind: "prepared",
        scope: {
            purpose: input.purpose,
            accountId: input.accountId,
            expectedIdentityId: current?.id ?? null,
            ...(input.teamId ? { teamId: input.teamId } : {}),
        },
    };
}

function projectMtlsIdentityPreview(pending: string, purpose: MtlsIdentityClaimAuthorization["purpose"], identity: MtlsAuthenticationClaim["identity"]) {
    return {
        success: true as const,
        pending,
        intent: purpose === "account_identity_connect" ? "connect" as const : "replace" as const,
        identity: { displayName: identity.providerLogin ?? identity.profile.upn ?? identity.profile.email ?? identity.profile.subject },
    };
}

function effectivePort(url: URL): string {
    if (url.port) return url.port;
    const protocol = url.protocol.toLowerCase();
    if (protocol === "https:") return "443";
    if (protocol === "http:") return "80";
    return "";
}

function normalizePathPrefix(pathname: string): string {
    const raw = pathname || "/";
    const stripped = raw.replace(/\/+$/, "");
    return stripped && stripped !== "/" ? stripped : "";
}

function isPathPrefixMatch(params: { allowedPrefix: string; pathname: string }): boolean {
    const allowed = normalizePathPrefix(params.allowedPrefix);
    if (!allowed) return true;
    const path = params.pathname || "/";
    if (path === allowed) return true;
    if (path.startsWith(`${allowed}/`)) return true;
    return false;
}

function isAllowedReturnTo(params: { returnTo: string; allowPrefixes: readonly string[] }): boolean {
    const raw = params.returnTo.toString().trim();
    if (!raw) return false;

    let returnUrl: URL;
    try {
        returnUrl = new URL(raw);
    } catch {
        return false;
    }

    for (const allow of params.allowPrefixes) {
        const entry = allow.toString().trim();
        if (!entry) continue;

        // Allow custom-scheme prefixes like "happier://".
        const schemeOnlyMatch = entry.match(/^([a-z][a-z0-9+.-]*)\:\/\/$/i);
        if (schemeOnlyMatch) {
            const scheme = schemeOnlyMatch[1]!.toLowerCase();
            const actual = returnUrl.protocol.replace(/:$/, "").toLowerCase();
            if (actual === scheme) return true;
            continue;
        }

        // Allow prefix matching for non-http(s) deep link URLs (e.g. "happier:///mtls").
        // For http(s), prefix matching is unsafe (origin confusion), so those entries are parsed below.
        const looksLikeUrlPrefix = /^[a-z][a-z0-9+.-]*:\/\//i.test(entry);
        const isHttpPrefix = /^https?:\/\//i.test(entry);
        if (looksLikeUrlPrefix && !isHttpPrefix) {
            if (raw.toLowerCase().startsWith(entry.toLowerCase())) return true;
            continue;
        }

        let allowedUrl: URL;
        try {
            allowedUrl = new URL(entry);
        } catch {
            // Fail closed on invalid allowlist entries.
            continue;
        }

        const allowedProtocol = allowedUrl.protocol.toLowerCase();
        if (allowedProtocol !== "https:" && allowedProtocol !== "http:") {
            // Only http/https allowlist entries are supported here; other schemes should use the scheme-only form above.
            continue;
        }

        if (returnUrl.protocol.toLowerCase() !== allowedProtocol) continue;
        if (returnUrl.hostname.toLowerCase() !== allowedUrl.hostname.toLowerCase()) continue;
        if (effectivePort(returnUrl) !== effectivePort(allowedUrl)) continue;

        if (!isPathPrefixMatch({ allowedPrefix: allowedUrl.pathname, pathname: returnUrl.pathname })) continue;
        return true;
    }

    return false;
}

function resolveMtlsPublicGateway(env: NodeJS.ProcessEnv): string | null {
    const url = resolveConfiguredPublicServerUrl(env);
    return url?.startsWith("https://") ? url : null;
}

type MtlsBrowserStartQuery = Readonly<{
    returnTo: string;
    expectedHomeServerIdentityId?: string;
    proofHash?: string;
    admissionReference?: string;
    handoffReference?: string;
    purpose?: z.infer<typeof MtlsBrowserPurposeSchema>;
    teamId?: unknown;
    admission?: unknown;
    credentialKind?: unknown;
}>;

/** A person's browser is on this address: a refusal goes back to the allowed app address that explains it. */
function returnBrowserWithRefusal(
    reply: FastifyReply,
    returnTo: string,
    error: "mtls-required" | "not-eligible" | "invalid-code" | "method-off" | "different-home",
): FastifyReply {
    const url = new URL(returnTo);
    url.searchParams.set("error", error);
    return reply.redirect(url.toString());
}

/** The browser can't be sent back to an address the Home doesn't allow, so the person reads that here. */
function refuseReturnAddress(request: FastifyRequest, reply: FastifyReply): FastifyReply {
    reply.code(400);
    if (!wantsLinkNotice(request)) return reply.send({ error: "invalid-returnTo" });
    return reply.header("Cache-Control", "no-store").type("text/html; charset=utf-8").send(renderPublicLinkNoticeHtml({
        title: "This Home can’t send you back to this address",
        body: "Open Happier at its usual address and try again.",
    }));
}

export function registerMtlsAuthRoutes(app: Fastify): void {
    const authenticateIdentityOperation = async (request: FastifyRequest, reply: FastifyReply) => {
        await app.authenticate(request, reply);
        if (!reply.sent) await requireOwnSignIn(request, reply);
    };

    const captureIngressHomePolicy = async (request: FastifyRequest) => {
        await readRequestHomeLoginEligibilityEnv(request);
    };

    const refuseTurnedOff = async (request: FastifyRequest, reply: FastifyReply) => {
        const returnTo = request.method === "GET" ? (request.query as { returnTo?: unknown }).returnTo : undefined;
        const { returnToAllowPrefixes } = readAuthMtlsFeatureEnv(await readRequestHomeEnv(request));
        return typeof returnTo === "string" && isAllowedReturnTo({ returnTo, allowPrefixes: returnToAllowPrefixes })
            ? returnBrowserWithRefusal(reply, returnTo, "method-off")
            : reply.callNotFound();
    };

    const requireCertificateEntry = async (request: FastifyRequest, reply: FastifyReply) => {
        const env = await readRequestHomeLoginEligibilityEnv(request);
        if (!isMtlsForwardedAuthenticationEnabled(env)) return await refuseTurnedOff(request, reply);
        const input = request.method === "POST" ? request.body : request.query;
        if (isIdentityPurpose(input)) return;
        const { authentication } = await readRequestHomeGovernancePolicy(request);
        const admission = resolveMtlsHomeAdmission({ env, homeAuthenticationPolicy: authentication });
        const offered = readClaimPurpose(input) === "account_directory"
            || MtlsDirectSignInInputV1Schema.safeParse(input).data?.credentialKind === "account_directory"
            ? admission.keylessLogin || admission.restoreExisting || admission.provision.plain || admission.provision.e2ee
            : isEnrollmentPurpose(input)
            ? admission.provision.e2ee || admission.restoreExisting
            : admission.keylessLogin || admission.restoreExisting;
        if (!offered) {
            if (request.routeOptions.url === "/v1/auth/mtls") return reply.code(403).send({ error: "not-eligible" });
            return await refuseTurnedOff(request, reply);
        }
    };

    app.post(
        MTLS_BROWSER_START_PATH,
        {
            onRequest: captureIngressHomePolicy,
            preHandler: async (request, reply) => {
                await requireCertificateEntry(request, reply);
                if (!reply.sent && isIdentityPurpose(request.body)) await authenticateIdentityOperation(request, reply);
            },
            errorHandler: accountDirectoryAuthErrorHandler,
            schema: {
                body: MTLS_BROWSER_START_BODY_SCHEMA,
                response: {
                    200: z.union([
                        z.strictObject({ startUrl: z.string().check(z.minLength(1)), admissionReference: z.string().check(z.minLength(1)) }),
                        z.strictObject({ startUrl: z.string().check(z.minLength(1)) }),
                    ]),
                    400: z.object({ error: z.literal("invalid-returnTo") }),
                    401: z.object({ error: z.string(), code: z.optional(z.string()) }),
                    403: z.union([z.object({ error: z.literal("not-eligible") }), PresentUserRequiredResponseSchema]),
                    409: z.object({ error: z.literal("identity-changed") }),
                },
            },
        },
        async (request, reply) => {
            const requestHomeEnv = await readRequestHomeEnv(request);
            const body = request.body;
            const mtlsEnv = readAuthMtlsFeatureEnv(requestHomeEnv);
            if (!resolveMtlsPublicGateway(requestHomeEnv)
                || ("teamId" in body && !isIdentityPurpose(body) && !await isTeamMembershipAdmissionEnabled({ env: requestHomeEnv }))) {
                return reply.code(403).send({ error: "not-eligible" });
            }
            if (!isAllowedReturnTo({ returnTo: body.returnTo, allowPrefixes: mtlsEnv.returnToAllowPrefixes })) {
                return reply.code(400).send({ error: "invalid-returnTo" });
            }
            const startQuery = new URLSearchParams({ returnTo: body.returnTo });
            if (body.purpose) startQuery.set("purpose", body.purpose);
            if (body.purpose === "account_directory") {
                const scope = await resolveDirectoryMtlsScope(requestHomeEnv);
                if (!scope) return reply.code(403).send({ error: "not-eligible" });
                const reference = await inTx(tx => createMtlsBrowserHandoffInTx(tx, {
                    env: requestHomeEnv, scope, returnTo: body.returnTo, proofHash: body.proofHash,
                    ttlMs: mtlsEnv.claimTtlSeconds * 1000,
                }));
                startQuery.set("handoffReference", reference);
                return reply.send({ startUrl: `${MTLS_BROWSER_START_PATH}?${startQuery}` });
            }
            if (isIdentityPurpose(body)) {
                const teamId = "teamId" in body ? body.teamId : undefined;
                if (!allowsMtlsIdentitySignIn(request, teamId)) return reply.code(403).send({ error: "not-eligible" });
                const prepared = await inTx(async tx => {
                    const { env, homeGovernancePolicy } = await readHomeConfigEnvAndPolicyInTx(tx);
                    const authorization = await prepareMtlsIdentityAuthorizationInTx(tx, {
                        env, homeGovernancePolicy, ingressEnv: requestHomeEnv, accountId: request.userId, purpose: body.purpose,
                        ...(teamId === undefined ? {} : { teamId }),
                    });
                    if (authorization.kind !== "prepared") return authorization;
                    const reference = await createMtlsBrowserHandoffInTx(tx, {
                        env, scope: authorization.scope, returnTo: body.returnTo, proofHash: body.proofHash,
                        ttlMs: mtlsEnv.claimTtlSeconds * 1000,
                    });
                    return { kind: "handoff", reference } as const;
                });
                if (prepared.kind !== "handoff") {
                    return prepared.kind === "identity-changed"
                        ? reply.code(409).send({ error: "identity-changed" })
                        : reply.code(403).send({ error: "not-eligible" });
                }
                startQuery.set("handoffReference", prepared.reference);
                return reply.send({ startUrl: `${MTLS_BROWSER_START_PATH}?${startQuery}` });
            }
            const prepared = await inTx(async (tx) => {
                const invitation = body.admission?.kind === "team_invitation"
                    ? await resolveTeamInvitationFreshAccountAdmissionReferenceInTx(tx, body.admission)
                    : null;
                if (body.admission && !invitation) return null;
                if (invitation && invitation.teamId !== body.teamId) return null;
                const team = await tx.team.findUnique({
                    where: { id: body.teamId },
                    select: { id: true, archivedAt: true, admissionMode: true, authenticationPolicy: true },
                });
                if (!team || team.archivedAt !== null
                    || (invitation && team.admissionMode !== "invite_only")
                    || (!invitation && !await isMtlsAcceptedByCurrentTeamPolicyInTx(tx, team, false))) return null;
                return createMtlsBrowserHandoffInTx(tx, {
                    env: requestHomeEnv,
                    scope: { purpose: body.purpose ?? "sign_in" },
                    returnTo: body.returnTo,
                    proofHash: body.proofHash,
                    ttlMs: mtlsEnv.claimTtlSeconds * 1000,
                    team: { teamId: team.id, ...(invitation ? { invitation } : {}) },
                });
            });
            if (!prepared) return reply.code(403).send({ error: "not-eligible" });
            const admissionReference = prepared;
            startQuery.set("admissionReference", admissionReference);
            return reply.send({
                startUrl: `${MTLS_BROWSER_START_PATH}?${startQuery}`,
                admissionReference,
            });
        },
    );

    app.get(
        MTLS_BROWSER_START_PATH,
        {
            onRequest: requireCertificateEntry,
            schema: {
                querystring: z.object({
                    purpose: z.optional(MtlsBrowserPurposeSchema),
                    returnTo: z.string(),
                    expectedHomeServerIdentityId: z.optional(z.string()),
                    proofHash: z.optional(MtlsProofHashSchema),
                    admissionReference: z.optional(z.string()),
                    handoffReference: z.optional(z.string()),
                    teamId: z.optional(z.unknown()),
                    admission: z.optional(z.unknown()),
                    credentialKind: z.optional(z.unknown()),
                }),
                response: {
                    302: z.any(),
                    400: z.union([z.object({ error: z.literal("invalid-returnTo") }), z.string()]),
                },
            },
        },
        async (request, reply) => {
            const requestHomeEnv = await readRequestHomeEnv(request);
            const mtlsEnv = readAuthMtlsFeatureEnv(requestHomeEnv);
            const query = request.query as MtlsBrowserStartQuery;
            const { returnTo, proofHash, admissionReference, handoffReference, purpose } = query;
            if (!isAllowedReturnTo({ returnTo, allowPrefixes: mtlsEnv.returnToAllowPrefixes })) {
                return refuseReturnAddress(request, reply);
            }
            // The App could not read this gateway itself. Completion needs the reference this Home creates below.
            if (query.expectedHomeServerIdentityId !== undefined
                && query.expectedHomeServerIdentityId !== await readCurrentServerIdentityId()) {
                return returnBrowserWithRefusal(reply, returnTo, "different-home");
            }
            const gateway = resolveMtlsPublicGateway(requestHomeEnv);
            if (!gateway) return returnBrowserWithRefusal(reply, returnTo, "method-off");

            const directoryScope = purpose === "account_directory" ? await resolveDirectoryMtlsScope(requestHomeEnv) : null;
            if (purpose === "account_directory"
                && (!directoryScope || admissionReference || query.teamId !== undefined || query.admission !== undefined
                    || query.credentialKind !== undefined)) return returnBrowserWithRefusal(reply, returnTo, "not-eligible");
            const existing = admissionReference ?? handoffReference;
            const entry = MtlsEnrollmentClaimPurposeSchema.safeParse(purpose);
            if ([admissionReference, handoffReference, proofHash].filter(Boolean).length !== 1
                || (purpose && !entry.success && !directoryScope && !handoffReference)) {
                return returnBrowserWithRefusal(reply, returnTo, "invalid-code");
            }
            const reference = existing ?? (proofHash && await inTx(tx => createMtlsBrowserHandoffInTx(tx, {
                env: requestHomeEnv,
                scope: directoryScope ?? { purpose: entry.success ? entry.data : "sign_in" },
                returnTo,
                proofHash,
                ttlMs: mtlsEnv.claimTtlSeconds * 1000,
                initialStage: "browser_started",
            })));
            if (!reference || (existing && !await beginMtlsBrowserHandoff({
                env: requestHomeEnv, reference, returnTo, scope: directoryScope ?? { purpose: purpose === "account_directory" ? "sign_in" : purpose ?? "sign_in" },
            }))) {
                return returnBrowserWithRefusal(reply, returnTo, "invalid-code");
            }

            const completeUrl = buildPublicHomeUrl(gateway, "/v1/auth/mtls/complete");
            completeUrl.searchParams.set("returnTo", returnTo);
            completeUrl.searchParams.set("handoffReference", reference);
            if (purpose) completeUrl.searchParams.set("purpose", purpose);
            return reply.redirect(`${completeUrl.pathname}${completeUrl.search}`);
        },
    );

    app.get(
        "/v1/auth/mtls/complete",
        {
            onRequest: requireCertificateEntry,
            schema: {
                querystring: z.object({
                    purpose: z.optional(MtlsBrowserPurposeSchema),
                    returnTo: z.string(),
                    admissionReference: z.optional(z.string()),
                    handoffReference: z.optional(z.string()),
                    teamId: z.optional(z.unknown()),
                    admission: z.optional(z.unknown()),
                    credentialKind: z.optional(z.unknown()),
                }),
                response: {
                    302: z.any(),
                    400: z.union([z.object({ error: z.literal("invalid-returnTo") }), z.string()]),
                },
            },
        },
        async (request, reply) => {
            const requestHomeEnv = await readRequestHomeEnv(request);
            const mtlsEnv = readAuthMtlsFeatureEnv(requestHomeEnv);
            const query = request.query as MtlsBrowserStartQuery;
            const { returnTo, handoffReference, purpose } = query;
            if (!isAllowedReturnTo({ returnTo, allowPrefixes: mtlsEnv.returnToAllowPrefixes })) {
                return refuseReturnAddress(request, reply);
            }

            const directoryScope = purpose === "account_directory" ? await resolveDirectoryMtlsScope(requestHomeEnv) : null;
            if (purpose === "account_directory"
                && (!directoryScope || query.admissionReference !== undefined || query.teamId !== undefined
                    || query.admission !== undefined || query.credentialKind !== undefined)) {
                return returnBrowserWithRefusal(reply, returnTo, "not-eligible");
            }
            const evidence = readMtlsRequestEvidence({ env: requestHomeEnv, settings: mtlsEnv, headers: request.headers, request: request.raw });
            if (evidence.status === "certificate_required" || evidence.status === "connection_required") return returnBrowserWithRefusal(reply, returnTo, "mtls-required");
            if (evidence.status !== "recognized") return returnBrowserWithRefusal(reply, returnTo, "not-eligible");
            const completed = handoffReference && await inTx(tx => completeMtlsBrowserHandoffInTx(tx, {
                env: requestHomeEnv,
                settings: mtlsEnv,
                reference: handoffReference,
                returnTo,
                scope: directoryScope ?? { purpose: purpose === "account_directory" ? "sign_in" : purpose ?? "sign_in" },
                identity: evidence.identity,
            }));
            if (!completed) return returnBrowserWithRefusal(reply, returnTo, "invalid-code");

            const url = new URL(returnTo);
            url.searchParams.set("code", completed.code);
            if (completed.admissionReference) url.searchParams.set("admissionReference", completed.admissionReference);
            return reply.redirect(url.toString());
        },
    );

    app.post(
        "/v1/auth/mtls",
        {
            onRequest: captureIngressHomePolicy,
            errorHandler: accountDirectoryAuthErrorHandler,
            preHandler: async (request, reply) => {
                if (isIdentityPurpose(request.body)) return await authenticateIdentityOperation(request, reply);
                if (isEnrollmentPurpose(request.body)) return;
                await requireCertificateEntry(request, reply);
                if (reply.sent) return;
                if (["account_encryption_first_key", "account_password_enrollment"].includes(String(
                    (request.body as { purpose?: unknown } | undefined)?.purpose ?? "",
                ))) {
                    return await app.authenticate(request, reply);
                }
            },
            schema: {
                response: {
                    200: z.union([
                        AccountMtlsIdentityConnectChallengeV1Schema,
                        z.object({
                            success: z.literal(true),
                            token: z.string(),
                            teamId: z.optional(z.nullable(z.string())),
                            teamInvitationContinuation: z.optional(TeamInvitationPostAuthContinuationV1Schema),
                        }),
                        z.object({
                            success: z.literal(true),
                            pending: z.string(),
                        }),
                    ]),
                    400: z.object({
                        error:
                            z.literal(
                                "invalid-step-up-request",
                            ),
                    }),
                    401: z.union([
                        z.object({
                            error: z.literal("mtls-required"),
                        }),
                        z.object({
                            error: z.string(),
                            code: z.optional(z.string()),
                        }),
                    ]),
                    403: z.union([
                        MTLS_FINALIZATION_FORBIDDEN_SCHEMA,
                        PresentUserRequiredResponseSchema,
                    ]),
                    409: z.object({ error: z.enum(["restore-required", "identity-changed"]) }),
                },
            },
        },
        async (request, reply) => {
            const requestHomeEnv = await readRequestHomeEnv(request);
            const preview = MTLS_IDENTITY_PREVIEW_SCHEMA.safeParse(request.body);
            if (preview.success) {
                const { purpose, code, proof } = preview.data;
                const candidate = await inReadSnapshot(tx => acquireMtlsAuthenticationClaimInTx(tx, {
                    env: requestHomeEnv, code, proof, scope: { purpose, accountId: request.userId },
                }), { singleStatementRead: true });
                // The person's own sign-in is fine; only this check is refused. A 401 would tell the app the session ended.
                if (!candidate?.claim.returnTo) return reply.code(403).send({ error: "invalid-code" });
                return reply.send(projectMtlsIdentityPreview(code, purpose, candidate.claim.identity));
            }
            const evidence = readMtlsRequestEvidence({ env: requestHomeEnv, headers: request.headers, request: request.raw });
            if (evidence.status === "certificate_required" || evidence.status === "connection_required") {
                return reply.code(401).send({ error: "mtls-required" });
            }
            if (evidence.status !== "recognized") {
                return reply.code(403).send({ error: "not-eligible" });
            }
            const { identity, settings: mtlsEnv } = evidence;

            if (isIdentityPurpose(request.body)) {
                const parsed = MTLS_DIRECT_IDENTITY_START_SCHEMA.safeParse(request.body);
                if (!parsed.success) return reply.code(400).send({ error: "invalid-step-up-request" });
                const { purpose, proofHash } = parsed.data;
                const teamId = "teamId" in parsed.data ? parsed.data.teamId : undefined;
                if (!allowsMtlsIdentitySignIn(request, teamId)) return reply.code(403).send({ error: "not-eligible" });
                const prepared = await inTx(async tx => {
                    const { env, homeGovernancePolicy } = await readHomeConfigEnvAndPolicyInTx(tx);
                    const authorization = await prepareMtlsIdentityAuthorizationInTx(tx, {
                        env, homeGovernancePolicy, ingressEnv: requestHomeEnv, accountId: request.userId, purpose,
                        ...(teamId === undefined ? {} : { teamId }),
                    });
                    if (authorization.kind !== "prepared") return authorization;
                    const pending = await createMtlsAccountClaimCodeInTx(tx, {
                        env,
                        identity,
                        authorization: { ...authorization.scope, proofHash },
                        ttlMs: mtlsEnv.claimTtlSeconds * 1000,
                    });
                    return { kind: "pending", pending } as const;
                });
                if (prepared.kind !== "pending") {
                    return prepared.kind === "identity-changed"
                        ? reply.code(409).send({ error: "identity-changed" })
                        : reply.code(403).send({ error: "not-eligible" });
                }
                return reply.send(projectMtlsIdentityPreview(prepared.pending, purpose, identity));
            }

            if (isEnrollmentPurpose(request.body)) {
                const parsed = MTLS_ENROLLMENT_START_SCHEMA.safeParse(request.body);
                if (!parsed.success) return reply.code(400).send({ error: "invalid-step-up-request" });
                try {
                    const prepared = await inTx(async tx => {
                        const { env, homeGovernancePolicy } = await readHomeConfigEnvAndPolicyInTx(tx);
                        if (resolveMtlsSecurityBinding(env) !== resolveMtlsSecurityBinding(requestHomeEnv, mtlsEnv)) return null;
                        const { purpose, proofHash, admission, teamId, credentialKind } = parsed.data;
                        const invitation = admission ? await resolveTeamInvitationFreshAccountAdmissionReferenceInTx(tx, admission) : null;
                        if (admission && (!invitation || (teamId && invitation.teamId !== teamId))) return null;
                        const selectedTeamId = invitation?.teamId ?? teamId;
                        const team = selectedTeamId ? { teamId: selectedTeamId, ...(invitation ? { invitation } : {}) } : undefined;
                        const context = {
                            env, homeGovernancePolicy, identity, requestIp: request.ip,
                            ...(team ? { team } : {}),
                        };
                        const admissionState = await resolveMtlsAccountEnrollmentInTx(tx, context, "sign_in_existing");
                        if (admissionState.kind === "restore_required") throw new MtlsFinalizationAbort("restore-required");
                        if (admissionState.kind === "existing_plain") {
                            return await finalizeMtlsAuthenticationInTx(tx, { ...context, credentialKind }, admissionState.prepared);
                        }
                        const pending = await createMtlsAccountClaimCodeInTx(tx, {
                            env,
                            identity,
                            authorization: { purpose, proofHash, ...(team ? { team } : {}) },
                            ttlMs: mtlsEnv.claimTtlSeconds * 1000,
                        });
                        return { pending };
                    }, { isolationLevel: "Serializable" });
                    if (!prepared) return reply.code(403).send({ error: "not-eligible" });
                    if ("pending" in prepared) return reply.send({ success: true, pending: prepared.pending });
                    if ("restoreRequired" in prepared) return reply.code(409).send({ error: "restore-required" });
                    return reply.send({
                        success: true,
                        token: prepared.token,
                        ...(prepared.teamId !== undefined ? { teamId: prepared.teamId } : {}),
                        ...(prepared.teamInvitationContinuation ? { teamInvitationContinuation: prepared.teamInvitationContinuation } : {}),
                    });
                } catch (error) {
                    if (error instanceof TeamInvitationFreshAccountAdmissionAbort) return reply.code(403).send({ error: "not-eligible" });
                    if (!(error instanceof MtlsFinalizationAbort)) throw error;
                    if (error.code === "restore-required") return reply.code(409).send({ error: error.code });
                    if (error.code === "account-disabled") return reply.code(403).send({ error: error.code });
                    return reply.code(403).send({ error: "not-eligible" });
                }
            }

            const isStepUpRequest = ["account_encryption_first_key", "account_password_enrollment"].includes(String(
                (request.body as { purpose?: unknown } | undefined)?.purpose ?? "",
            ));
            const stepUpCandidate = MTLS_STEP_UP_REQUEST_SCHEMA.safeParse(request.body);
            if (
                isStepUpRequest
                && !stepUpCandidate.success
            ) {
                return reply.code(400).send({
                    error: "invalid-step-up-request",
                });
            }
            const stepUp = stepUpCandidate.success
                ? stepUpCandidate.data
                : null;
            const direct = MtlsDirectSignInInputV1Schema.safeParse(stepUp ? {} : request.body ?? {});
            if (!direct.success) return reply.code(400).send({ error: "invalid-step-up-request" });
            if (direct.data.credentialKind === "account_directory") {
                const body = direct.data;
                const scope = await resolveDirectoryMtlsScope(requestHomeEnv);
                if (!scope) return reply.code(403).send({ error: "not-eligible" });
                const preparation = await prepareSameServiceHomeEntry({ env: requestHomeEnv });
                try {
                    const finalized = await inTx(async tx => {
                        const { env, homeGovernancePolicy } = await readHomeConfigEnvAndPolicyInTx(tx);
                        if (resolveMtlsSecurityBinding(env) !== resolveMtlsSecurityBinding(requestHomeEnv, mtlsEnv)) {
                            throw new MtlsFinalizationAbort("not-eligible");
                        }
                        const context = { env, homeGovernancePolicy, identity, requestIp: request.ip };
                        if ("proofHash" in body) {
                            await resolveMtlsAccountEnrollmentInTx(tx, { ...context, directory: { preparation } }, "confirm_new");
                            return { pending: await createMtlsAccountClaimCodeInTx(tx, {
                                env, identity, authorization: { ...scope, proofHash: body.proofHash },
                                ttlMs: mtlsEnv.claimTtlSeconds * 1000,
                            }) };
                        }
                        return await finalizeMtlsAuthenticationInTx(tx, {
                            ...context,
                            provisionPlain: body.provisionPlain,
                            directory: { preparation, termsAcceptance: body.termsAcceptance },
                        });
                    }, { isolationLevel: "Serializable" });
                    if ("pending" in finalized) return reply.send({ success: true, pending: finalized.pending });
                    if ("restoreRequired" in finalized) return reply.code(409).send({ error: "restore-required" });
                    return reply.send({ success: true, token: finalized.token });
                } catch (error) {
                    if (error instanceof MtlsEnrollmentIdentityUnavailable) return reply.code(403).send({ error: "not-eligible" });
                    if (error instanceof FreshAccountProvisionAbort) {
                        if (error.code === "terms_acceptance_required" || error.code === "not-eligible") {
                            return reply.code(403).send({ error: error.code });
                        }
                        throw error;
                    }
                    if (!(error instanceof MtlsFinalizationAbort)) throw error;
                    if (error.code === "restore-required") return reply.code(409).send({ error: error.code });
                    return reply.code(403).send({ error: error.code });
                }
            }
            const { teamId: selectedTeam, admission: invitationAdmission, credentialKind, provisionPlain } = direct.data;
            if (stepUp) {
                const [linkedIdentity, account] =
                    await Promise.all([
                        db.accountIdentity.findFirst({
                            where: {
                                accountId: request.userId,
                                provider: "mtls",
                                providerUserId:
                                    identity.providerUserId,
                            },
                            select: { providerUserId: true, profile: true, eligibilityStatus: true },
                        }),
                        db.account.findUnique({
                            where: { id: request.userId },
                            select: {
                                publicKey: true,
                                encryptionMode: true,
                                contentPublicKey: true,
                                contentPublicKeySig: true,
                            },
                        }),
                    ]);
                if (
                    !linkedIdentity
                    || !acceptsMtlsIdentityBinding(requestHomeEnv, linkedIdentity, identity, mtlsEnv)
                    || !account
                    || !isTrulyKeylessPlainAccountRow(
                        account,
                    )
                    || !resolveMtlsHomeAdmission({
                        env: requestHomeEnv,
                        homeAuthenticationPolicy: (await readRequestHomeGovernancePolicy(request)).authentication,
                    }).keylessLogin
                ) {
                    return reply
                        .code(403)
                        .send({ error: "not-eligible" });
                }
                const pending = await createMtlsClaimCode({
                    env: requestHomeEnv,
                    settings: mtlsEnv,
                    userId: request.userId,
                    ttlMs: mtlsEnv.claimTtlSeconds * 1000,
                    stepUp: {
                        purpose: stepUp.purpose,
                        providerUserId:
                            identity.providerUserId,
                        proofHash: stepUp.proofHash,
                        requestDigest:
                            stepUp.requestDigest,
                    },
                });
                return reply.send({
                    success: true,
                    pending,
                });
            }

            try {
                const finalized = await inTx(async (tx) => {
                    const { env, homeGovernancePolicy } = await readHomeConfigEnvAndPolicyInTx(tx);
                    if (resolveMtlsSecurityBinding(env) !== resolveMtlsSecurityBinding(requestHomeEnv, mtlsEnv)) {
                        throw new MtlsFinalizationAbort("not-eligible");
                    }
                    const invitation = invitationAdmission
                        ? await resolveTeamInvitationFreshAccountAdmissionReferenceInTx(tx, invitationAdmission)
                        : null;
                    if (invitationAdmission && !invitation) throw new MtlsFinalizationAbort("not-eligible");
                    if (invitation && selectedTeam && invitation.teamId !== selectedTeam) {
                        throw new MtlsFinalizationAbort("not-eligible");
                    }
                    const team = invitation ? { teamId: invitation.teamId, invitation } : selectedTeam ? { teamId: selectedTeam } : undefined;
                    return await finalizeMtlsAuthenticationInTx(tx, {
                        identity,
                        requestIp: request.ip,
                        env,
                        homeGovernancePolicy,
                        credentialKind,
                        provisionPlain,
                        ...(team ? { team } : {}),
                    });
                }, { isolationLevel: "Serializable" /* mTLS finalization composes Account creation/currentness with invitation and Team-policy admission. */ });
                if ("restoreRequired" in finalized) return reply.code(409).send({ error: "restore-required" });
                return reply.send({
                    success: true,
                    token: finalized.token,
                    ...(finalized.teamId !== undefined ? { teamId: finalized.teamId } : {}),
                });
            } catch (error) {
                if (error instanceof FreshAccountProvisionAbort && error.code === 'terms_acceptance_required') {
                    return reply.code(403).send({ error: 'terms_acceptance_required' });
                }
                if (error instanceof TeamInvitationFreshAccountAdmissionAbort) {
                    return reply.code(403).send({ error: "not-eligible" });
                }
                if (!(error instanceof MtlsFinalizationAbort)) throw error;
                if (error.code === "restore-required") return reply.code(409).send({ error: "restore-required" });
                if (error.code === "account-disabled") return reply.code(403).send({ error: "account-disabled" });
                if (error.code === "e2ee-required" || error.code === "keyed-authentication-required") {
                    return reply.code(403).send({ error: error.code, teamInvitation: error.teamInvitation });
                }
                return reply.code(403).send({ error: "not-eligible" });
            }
        },
    );

    app.post(
        "/v1/auth/mtls/claim",
        {
            onRequest: captureIngressHomePolicy,
            errorHandler: accountDirectoryAuthErrorHandler,
            attachValidation: true,
            preHandler: async (request, reply) => {
                if (request.validationError || isEnrollmentPurpose(request.body)) return;
                if (isIdentityPurpose(request.body)) return await authenticateIdentityOperation(request, reply);
                return await requireCertificateEntry(request, reply);
            },
            schema: {
                body: MTLS_CLAIM_REQUEST_SCHEMA,
                response: {
                    200: z.union([
                        z.strictObject({
                            success: z.literal(true),
                            token: z.string(),
                            teamId: z.optional(z.nullable(z.string())),
                            teamInvitationContinuation: z.optional(TeamInvitationPostAuthContinuationV1Schema),
                        }),
                        z.strictObject({ success: z.literal(true), pending: z.string(), teamInvitation: z.optional(z.literal(true)) }),
                        z.strictObject({ success: z.literal(true), connected: z.literal(true) }),
                    ]),
                    400: z.object({ error: z.literal("invalid-code") }),
                    401: z.object({ error: z.string() }),
                    403: z.union([
                        MTLS_FINALIZATION_FORBIDDEN_SCHEMA,
                        PresentUserRequiredResponseSchema,
                    ]),
                    409: z.union([
                        z.strictObject({
                            error: z.literal("restore-required"),
                            teamInvitationContinuation: z.optional(TeamInvitationPostAuthContinuationV1Schema),
                        }),
                        z.strictObject({ error: z.enum(["identity-changed", "identity-unavailable", "credential_authentication_evidence_limit"]) }),
                    ]),
                },
            },
        },
        async (request, reply) => {
            if (request.validationError) return reply.code(400).send({ error: "invalid-code" });
            const body = request.body;
            const { code, proof } = body;
            const admissionReference = "admissionReference" in body ? body.admissionReference : undefined;
            const isDirectoryBody = "purpose" in body && body.purpose === "account_directory";
            const requestHomeEnv = isDirectoryBody ? await readRequestHomeEnv(request) : null;
            const directoryScope = requestHomeEnv ? await resolveDirectoryMtlsScope(requestHomeEnv) : null;
            if (isDirectoryBody && !directoryScope) return reply.code(403).send({ error: "not-eligible" });
            const preparation = requestHomeEnv ? await prepareSameServiceHomeEntry({ env: requestHomeEnv }) : null;
            try {
                const finalized = await inTx(async (tx) => {
                    const { env, homeGovernancePolicy } = await readHomeConfigEnvAndPolicyInTx(tx);
                    const scope = directoryScope ?? ("purpose" in body && body.purpose !== "account_directory"
                        ? body.purpose === "mtls_account_enrollment"
                            ? { purpose: body.purpose }
                            : { purpose: body.purpose, accountId: request.userId }
                        : undefined);
                    const acquired = await acquireMtlsAuthenticationClaimInTx(tx, {
                        env, code, proof, admissionReference,
                        ...(scope ? { scope } : {}),
                    });
                    if (!acquired) throw new MtlsFinalizationAbort("invalid-code");
                    const { authorization } = acquired.claim;
                    if (isDirectoryBody && preparation) {
                        const context = {
                            env, homeGovernancePolicy, identity: acquired.claim.identity, requestIp: request.ip,
                            directory: { preparation },
                        };
                        if ("challengeId" in body) return await finalizeMtlsAccountEnrollmentInTx(tx, context, acquired, body);
                        if ("provisionE2ee" in body) {
                            await resolveMtlsAccountEnrollmentInTx(tx, context, "confirm_new", acquired);
                            return { pending: code, teamInvitation: undefined };
                        }
                        return await finalizeMtlsAuthenticationInTx(tx, {
                            ...context,
                            provisionPlain: body.provisionPlain,
                            directory: { preparation, termsAcceptance: body.termsAcceptance },
                            claim: acquired,
                        });
                    }
                    if ("accountId" in authorization) {
                        const teamId = authorization.teamId;
                        if (!allowsMtlsIdentitySignIn(request, teamId)) throw new MtlsFinalizationAbort("not-eligible");
                        if (!await canConnectMtlsIdentityInTx(tx, { env, homeGovernancePolicy, accountId: request.userId })) throw new MtlsFinalizationAbort("not-eligible");
                        if (!await consumeAcquiredMtlsAuthenticationClaimInTx(tx, acquired)) throw new MtlsFinalizationAbort("invalid-code");
                        const settings = readAuthMtlsFeatureEnv(env);
                        const mapping = readMtlsMappingAdmission(env, settings);
                        if (mapping === "changed") throw new MtlsFinalizationAbort("not-eligible");
                        if (await ownsMtlsLinkUnderAnotherSourceInTx(tx, acquired.claim.identity.profile, settings, request.userId)) {
                            throw new ProviderAlreadyLinkedError();
                        }
                        if (authorization.expectedIdentityId === null
                            && await resolveUnrecordedMtlsMappingInTx(tx, env, mapping) === "first_link") {
                            await recordFirstMtlsMappingInTx(tx, settings);
                        }
                        const connected = await applySignedInMtlsIdentityInTx(tx, {
                            accountId: request.userId,
                            expectedIdentityId: authorization.expectedIdentityId,
                            identity: acquired.claim.identity,
                            ...(teamId ? { teamConnectEnv: env } : {}),
                        });
                        if (!connected) throw new MtlsFinalizationAbort("not-eligible");
                        if (!teamId) return { connected: true as const };
                        if (!await isTeamMembershipAdmissionEnabled({ tx, env })) throw new MtlsFinalizationAbort("not-eligible");
                        const membership = await tx.teamMembership.findFirst({
                            where: { ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE, teamId, accountId: request.userId },
                            select: { team: { select: { id: true, authenticationPolicy: true } } },
                        });
                        if (!membership) throw new MtlsFinalizationAbort("not-eligible");
                        const newlyVerified = [{ kind: "home_method", methodId: "mtls" }] as const;
                        const qualification = await qualifyTeamAuthenticationInTx(tx, {
                            env,
                            homeGovernancePolicy,
                            team: membership.team,
                            accountId: request.userId,
                            verifiedCredentialEvidence: newlyVerified,
                            operationContext: { kind: "present_user" },
                        });
                        if (qualification.status !== "satisfied") throw new MtlsFinalizationAbort("not-eligible");
                        const authenticationEvidence = await mergeCurrentAuthenticationEvidenceInTx(tx, {
                            env,
                            accountId: request.userId,
                            initiating: request.authTokenAuthenticationEvidence,
                            newlyVerified,
                        });
                        const token = await auth.createTokenInTx(tx, request.userId, undefined, {
                            signIn: { replaces: { signInId: request.authSignInId, tokenEpoch: request.authTokenEpoch } },
                            kind: "account",
                            authority: "present_user",
                            authenticationEvidence,
                        });
                        return { token, teamId };
                    }
                    if (authorization.purpose === "mtls_account_enrollment" && "purpose" in body && body.purpose === authorization.purpose) {
                        const team = acquired.claim.team ?? authorization.team;
                        const context = {
                            env,
                            homeGovernancePolicy,
                            identity: acquired.claim.identity,
                            requestIp: request.ip,
                            ...(team ? { team } : {}),
                        };
                        if ("challengeId" in body) return await finalizeMtlsAccountEnrollmentInTx(tx, context, acquired, body);
                        const admission = await resolveMtlsAccountEnrollmentInTx(tx, context, "sign_in_existing", acquired);
                        if (admission.kind === "restore_required") {
                            return { restoreRequired: true as const, teamInvitationContinuation: admission.teamInvitationContinuation };
                        }
                        if (admission.kind === "existing_plain") {
                            return await finalizeMtlsAuthenticationInTx(tx, { ...context, claim: acquired }, admission.prepared);
                        }
                        return { pending: body.code, teamInvitation: team?.invitation ? true as const : undefined };
                    }
                    const team = acquired.claim.team;
                    return await finalizeMtlsAuthenticationInTx(tx, {
                        identity: acquired.claim.identity,
                        requestIp: request.ip,
                        claim: acquired,
                        provisionPlain: "provisionPlain" in body ? body.provisionPlain : undefined,
                        env,
                        homeGovernancePolicy,
                        ...(team ? {
                            team: {
                                teamId: team.teamId,
                                ...(team.invitation ? { invitation: team.invitation } : {}),
                            },
                        } : {}),
                    });
                }, { isolationLevel: "Serializable" /* mTLS claim consumption, Account currentness and Team admission form one finalization. */ });
                if ("restoreRequired" in finalized) return reply.code(409).send({
                    error: "restore-required",
                    teamInvitationContinuation: finalized.teamInvitationContinuation,
                });
                if ("connected" in finalized) return reply.send({ success: true, connected: true });
                if ("pending" in finalized) return reply.send({
                    success: true,
                    pending: finalized.pending,
                    ...(finalized.teamInvitation ? { teamInvitation: finalized.teamInvitation } : {}),
                });
                return reply.send({
                    success: true,
                    token: finalized.token,
                    ...(finalized.teamId !== undefined ? { teamId: finalized.teamId } : {}),
                    ...(finalized.teamInvitationContinuation
                        ? { teamInvitationContinuation: finalized.teamInvitationContinuation }
                        : {}),
                });
            } catch (error) {
                if (error instanceof AccountSignInMissingError) return reply.code(401).send({ error: "Invalid token" });
                if (error instanceof AuthenticationEvidenceLimitError) return reply.code(409).send({ error: error.code });
                if (error instanceof MtlsIdentitySnapshotStaleError) return reply.code(409).send({ error: "identity-changed" });
                if ("purpose" in body && (error instanceof ProviderAlreadyLinkedError || error instanceof MtlsEnrollmentIdentityUnavailable)) {
                    return reply.code(409).send({ error: "identity-unavailable" });
                }
                if (error instanceof FreshAccountProvisionAbort
                    && (error.code === 'terms_acceptance_required' || isDirectoryBody && error.code === 'not-eligible')) {
                    return reply.code(403).send({ error: error.code });
                }
                if (error instanceof TeamInvitationFreshAccountAdmissionAbort) {
                    return reply.code(401).send({ error: "invalid-code" });
                }
                if (!(error instanceof MtlsFinalizationAbort)) throw error;
                if (error.code === "restore-required") return reply.code(409).send({ error: "restore-required" });
                if (error.code === "account-disabled") return reply.code(403).send({ error: "account-disabled" });
                if (error.code === "e2ee-required") return reply.code(403).send({ error: "e2ee-required" });
                if (["not-eligible", "keyed-authentication-required", "signup-provider-disabled"].includes(error.code)) {
                    return reply.code(403).send({ error: error.code, teamInvitation: error.teamInvitation });
                }
                if (isIdentityPurpose(body)) return reply.code(403).send({ error: "invalid-code" });
                return reply.code(401).send({ error: "invalid-code" });
            }
        },
    );
}
