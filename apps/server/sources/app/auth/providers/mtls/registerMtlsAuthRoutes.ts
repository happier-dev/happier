import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveEffectiveAuthMethodDecisions } from "@/app/auth/methods/effectiveAuthMethods";
import { inTx } from "@/storage/inTx";
import { z } from "zod/mini";
import { AccountEncryptionMigrateExternalAuthBindingDigestV1Schema } from '@happier-dev/protocol/account/encryptionMigrate';
import { PasswordCredentialMutationDigestV1Schema } from '@happier-dev/protocol/auth/passwordMutationChallenge';
import { MtlsDirectSignInInputV1Schema, TeamInvitationAccountAdmissionV1Schema } from '@happier-dev/protocol/auth/accountAdmission';
import { type NativeAccountAdmissionV1 } from '@happier-dev/protocol/auth/nativeAuthEmailRoutes';
import { HostedTermsAcceptanceSchema } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import {
    KEY_CHALLENGE_SIGNATURE_MAX_BASE64_LENGTH,
    KeyChallengeProofSuiteSchema,
} from '@happier-dev/protocol/auth/keyChallenge';

import type { Fastify } from "@/app/api/types";
import { db } from "@/storage/db";
import { auth } from "@/app/auth/auth";
import { accountDirectoryAuthErrorHandler } from "@/app/accountDirectory/accountDirectoryErrors";
import { readAuthMtlsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { acceptsMtlsIdentityBinding, isMtlsForwardedAuthenticationEnabled, isMtlsLoginEnabled, readMtlsRequestEvidence } from "@/app/auth/providers/mtls/mtlsIdentity";
import { ProviderAlreadyLinkedError } from "@/app/auth/providers/accountIdentityLifecycle";
import { resolveKeylessAccountsEnabled } from "@/app/features/e2ee/resolveKeylessAccountsEnabled";
import {
    isTrulyKeylessPlainAccountRow,
} from "@/app/encryption/accountEncryptionMode";
import { buildPublicHomeUrl, resolveConfiguredPublicServerUrl } from "@/app/serverUrls/effectiveServerUrls";
import {
    acquireMtlsAuthenticationClaimInTx,
    beginMtlsBrowserHandoff,
    completeMtlsBrowserHandoffInTx,
    createMtlsAccountClaimCodeInTx,
    createMtlsBrowserHandoffInTx,
    createMtlsClaimCode,
    MtlsEnrollmentClaimPurposeSchema,
    type MtlsBrowserScope,
    MtlsProofHashSchema,
    resolveMtlsSecurityBinding,
} from "./mtlsClaimCode";
import { readHomeConfigEnvAndPolicyInTx } from "@/app/home/settings/homeSettings";
import { isEffectiveHomeAuthMethodActionEnabled } from "@/app/auth/methods/effectiveHomeAuthMethods";
import {
    resolveTeamInvitationFreshAccountAdmissionReferenceInTx,
    TeamInvitationFreshAccountAdmissionAbort,
} from "@/app/teams/invitations/freshAccountAdmission";
import { TeamInvitationPostAuthContinuationV1Schema } from '@happier-dev/protocol/teams/invitation';
import { isTeamMembershipAdmissionEnabled } from "@/app/teams/memberships/membershipService";
import {
    finalizeMtlsAuthenticationInTx,
    isMtlsAcceptedByCurrentTeamPolicyInTx,
    MtlsFinalizationAbort,
} from "./finalizeMtlsAuthentication";
import {
    finalizeMtlsAccountEnrollmentInTx,
    MtlsEnrollmentIdentityUnavailable,
    resolveMtlsAccountEnrollmentInTx,
    signInExistingPlainMtlsAccountInTx,
} from "./finalizeMtlsAccountEnrollment";
import { readRequestHomeEnv, readRequestHomeGovernancePolicy, readRequestHomeLoginEligibilityEnv } from "@/app/home/settings/requestHomeEnv";
import { FreshAccountProvisionAbort } from '@/app/auth/provisionFreshAccountInTx';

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

const MTLS_ENROLLMENT_START_SCHEMA = z.strictObject({
    purpose: MtlsEnrollmentClaimPurposeSchema,
    proofHash: MtlsProofHashSchema,
    teamId: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(512))),
    admission: z.optional(TeamInvitationAccountAdmissionV1Schema),
});

const MTLS_ENROLLMENT_CLAIM_STEP_SCHEMA = z.strictObject({
    purpose: MtlsEnrollmentClaimPurposeSchema,
    code: z.string(),
    proof: z.string().check(z.minLength(1)),
    admissionReference: z.optional(z.string()),
});

const MTLS_CLAIM_REQUEST_SCHEMA = z.union([
    z.strictObject({ code: z.string(), proof: z.string().check(z.minLength(1)), admissionReference: z.optional(z.string()) }),
    MTLS_ENROLLMENT_CLAIM_STEP_SCHEMA,
    z.extend(MTLS_ENROLLMENT_CLAIM_STEP_SCHEMA, {
        challengeId: z.string(),
        publicKey: z.string(),
        signature: z.string().check(z.maxLength(KEY_CHALLENGE_SIGNATURE_MAX_BASE64_LENGTH)),
        proofSuite: KeyChallengeProofSuiteSchema,
        contentPublicKey: z.string(),
        contentPublicKeySig: z.string(),
        termsAcceptance: z.optional(HostedTermsAcceptanceSchema),
    }),
]);

function readClaimPurpose(body: unknown): unknown {
    return typeof body === "object" && body !== null && "purpose" in body ? body.purpose : undefined;
}

function isEnrollmentPurpose(body: unknown): boolean {
    return MtlsEnrollmentClaimPurposeSchema.safeParse(readClaimPurpose(body)).success;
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
    proofHash?: string;
    admissionReference?: string;
    handoffReference?: string;
    purpose?: z.infer<typeof MtlsEnrollmentClaimPurposeSchema>;
}>;

export function registerMtlsAuthRoutes(app: Fastify): void {
    const captureIngressHomePolicy = async (request: FastifyRequest) => {
        await readRequestHomeLoginEligibilityEnv(request);
    };

    const requireLiveMethod = async (request: FastifyRequest, reply: FastifyReply) => {
        const env = await readRequestHomeLoginEligibilityEnv(request);
        if (!isMtlsLoginEnabled(env)) return reply.callNotFound();
        const { authentication } = await readRequestHomeGovernancePolicy(request);
        const live = resolveEffectiveAuthMethodDecisions({ env, homeAuthenticationPolicy: authentication })
            .some(method => method.id === "mtls" && method.actions.some(action => action.id === "login" && action.enabled));
        if (!live) {
            if (request.routeOptions.url === "/v1/auth/mtls") return reply.code(403).send({ error: "not-eligible" });
            return reply.callNotFound();
        }
    };

    const requireBrowserMethod = async (request: FastifyRequest, reply: FastifyReply) => {
        const input = request.method === "POST" ? request.body : request.query;
        if (!isEnrollmentPurpose(input)) {
            return await requireLiveMethod(request, reply);
        }
        const env = await readRequestHomeLoginEligibilityEnv(request);
        if (!isMtlsForwardedAuthenticationEnabled(env)) return reply.callNotFound();
    };

    app.post(
        "/v1/auth/mtls/start",
        {
            onRequest: captureIngressHomePolicy,
            preHandler: requireBrowserMethod,
            schema: {
                body: z.strictObject({
                    returnTo: z.string(),
                    proofHash: MtlsProofHashSchema,
                    teamId: z.string().check(z.trim(), z.minLength(1), z.maxLength(512)),
                    purpose: z.optional(MtlsEnrollmentClaimPurposeSchema),
                    admission: z.optional(TeamInvitationAccountAdmissionV1Schema),
                }),
                response: {
                    200: z.strictObject({
                        startUrl: z.string().check(z.minLength(1)),
                        admissionReference: z.string().check(z.minLength(1)),
                    }),
                    400: z.object({ error: z.literal("invalid-returnTo") }),
                    403: z.object({ error: z.literal("not-eligible") }),
                },
            },
        },
        async (request, reply) => {
            const requestHomeEnv = await readRequestHomeEnv(request);
            const body = request.body as {
                returnTo: string;
                proofHash: string;
                teamId: string;
                purpose?: z.infer<typeof MtlsEnrollmentClaimPurposeSchema>;
                admission?: NativeAccountAdmissionV1;
            };
            const mtlsEnv = readAuthMtlsFeatureEnv(requestHomeEnv);
            const publicBaseUrl = resolveMtlsPublicGateway(requestHomeEnv);
            if (!publicBaseUrl || !await isTeamMembershipAdmissionEnabled({ env: requestHomeEnv })) {
                return reply.code(403).send({ error: "not-eligible" });
            }
            if (!isAllowedReturnTo({ returnTo: body.returnTo, allowPrefixes: mtlsEnv.returnToAllowPrefixes })) {
                return reply.code(400).send({ error: "invalid-returnTo" });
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
            const startUrl = buildPublicHomeUrl(publicBaseUrl, "/v1/auth/mtls/start");
            startUrl.searchParams.set("returnTo", body.returnTo);
            startUrl.searchParams.set("admissionReference", admissionReference);
            if (body.purpose) startUrl.searchParams.set("purpose", body.purpose);
            return reply.send({
                startUrl: startUrl.toString(),
                admissionReference,
            });
        },
    );

    app.get(
        "/v1/auth/mtls/start",
        {
            onRequest: requireBrowserMethod,
            schema: {
                querystring: z.object({
                    purpose: z.optional(MtlsEnrollmentClaimPurposeSchema),
                    returnTo: z.string(),
                    proofHash: z.optional(MtlsProofHashSchema),
                    admissionReference: z.optional(z.string()),
                    handoffReference: z.optional(z.string()),
                }),
                response: {
                    302: z.any(),
                    400: z.object({ error: z.literal("invalid-returnTo") }),
                },
            },
        },
        async (request, reply) => {
            const requestHomeEnv = await readRequestHomeEnv(request);
            const mtlsEnv = readAuthMtlsFeatureEnv(requestHomeEnv);
            const { returnTo, proofHash, admissionReference, handoffReference, purpose } = request.query as MtlsBrowserStartQuery;
            const scope: MtlsBrowserScope = { purpose: purpose ?? "sign_in" };
            const gateway = resolveMtlsPublicGateway(requestHomeEnv);
            if (!gateway || !isAllowedReturnTo({ returnTo, allowPrefixes: mtlsEnv.returnToAllowPrefixes })) {
                return reply.code(400).send({ error: "invalid-returnTo" });
            }

            const existing = admissionReference ?? handoffReference;
            if ([admissionReference, handoffReference, proofHash].filter(Boolean).length !== 1) {
                return reply.code(400).send({ error: "invalid-returnTo" });
            }
            const reference = existing ?? (proofHash && await inTx(tx => createMtlsBrowserHandoffInTx(tx, {
                env: requestHomeEnv,
                scope,
                returnTo,
                proofHash,
                ttlMs: mtlsEnv.claimTtlSeconds * 1000,
                initialStage: "browser_started",
            })));
            if (!reference || (existing && !await beginMtlsBrowserHandoff({ env: requestHomeEnv, reference, returnTo, scope }))) {
                return reply.code(400).send({ error: "invalid-returnTo" });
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
            onRequest: requireBrowserMethod,
            schema: {
                querystring: z.object({
                    purpose: z.optional(MtlsEnrollmentClaimPurposeSchema),
                    returnTo: z.string(),
                    handoffReference: z.optional(z.string()),
                }),
                response: {
                    302: z.any(),
                    400: z.object({ error: z.literal("invalid-returnTo") }),
                    401: z.object({ error: z.literal("mtls-required") }),
                    403: z.object({ error: z.union([z.literal("e2ee-required"), z.literal("not-eligible")]) }),
                },
            },
        },
        async (request, reply) => {
            const requestHomeEnv = await readRequestHomeEnv(request);
            const mtlsEnv = readAuthMtlsFeatureEnv(requestHomeEnv);
            const { returnTo, handoffReference, purpose } = request.query as MtlsBrowserStartQuery;
            if (!isAllowedReturnTo({ returnTo, allowPrefixes: mtlsEnv.returnToAllowPrefixes })) {
                return reply.code(400).send({ error: "invalid-returnTo" });
            }

            const evidence = readMtlsRequestEvidence({ env: requestHomeEnv, settings: mtlsEnv, headers: request.headers, request: request.raw });
            if (evidence.status === "certificate_required" || evidence.status === "connection_required") {
                return reply.code(401).send({ error: "mtls-required" });
            }
            if (evidence.status !== "recognized") {
                return reply.code(403).send({ error: "not-eligible" });
            }
            if (!handoffReference) return reply.code(403).send({ error: "not-eligible" });
            const completed = await inTx(tx => completeMtlsBrowserHandoffInTx(tx, {
                env: requestHomeEnv,
                settings: mtlsEnv,
                reference: handoffReference,
                returnTo,
                scope: { purpose: purpose ?? "sign_in" },
                identity: evidence.identity,
            }));
            if (!completed) return reply.code(403).send({ error: "not-eligible" });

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
                if (isEnrollmentPurpose(request.body)) return;
                await requireLiveMethod(request, reply);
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
                    403: z.object({ error: z.enum(["e2ee-required", "not-eligible", "account-disabled", "terms_acceptance_required"]) }),
                    409: z.object({ error: z.literal("restore-required") }),
                },
            },
        },
        async (request, reply) => {
            const requestHomeEnv = await readRequestHomeEnv(request);
            const evidence = readMtlsRequestEvidence({ env: requestHomeEnv, headers: request.headers, request: request.raw });
            if (evidence.status === "certificate_required" || evidence.status === "connection_required") {
                return reply.code(401).send({ error: "mtls-required" });
            }
            if (evidence.status !== "recognized") {
                return reply.code(403).send({ error: "not-eligible" });
            }
            const { identity, settings: mtlsEnv } = evidence;

            if (isEnrollmentPurpose(request.body)) {
                const parsed = MTLS_ENROLLMENT_START_SCHEMA.safeParse(request.body);
                if (!parsed.success) return reply.code(400).send({ error: "invalid-step-up-request" });
                try {
                    const prepared = await inTx(async tx => {
                        const { env, homeGovernancePolicy } = await readHomeConfigEnvAndPolicyInTx(tx);
                        if (resolveMtlsSecurityBinding(env) !== resolveMtlsSecurityBinding(requestHomeEnv, mtlsEnv)) return null;
                        const { purpose, proofHash, admission, teamId } = parsed.data;
                        const invitation = admission ? await resolveTeamInvitationFreshAccountAdmissionReferenceInTx(tx, admission) : null;
                        if (admission && (!invitation || (teamId && invitation.teamId !== teamId))) return null;
                        const selectedTeamId = invitation?.teamId ?? teamId;
                        const team = selectedTeamId ? { teamId: selectedTeamId, ...(invitation ? { invitation } : {}) } : undefined;
                        const context = {
                            env, homeGovernancePolicy, identity, requestIp: request.ip,
                            ...(team ? { team } : {}),
                        };
                        const admissionState = await resolveMtlsAccountEnrollmentInTx(tx, context);
                        if (admissionState.kind === "existing_plain") {
                            return await signInExistingPlainMtlsAccountInTx(tx, context, admissionState.accountId);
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
            const { teamId: selectedTeam, admission: invitationAdmission } = direct.data;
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
                    || !await isEffectiveHomeAuthMethodActionEnabled({
                        env: requestHomeEnv,
                        homeGovernancePolicy: await readRequestHomeGovernancePolicy(request),
                        methodId: "mtls",
                        actionId: "login",
                        mode: "keyless",
                    })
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
                        ...(team ? { team } : {}),
                    });
                }, { isolationLevel: "Serializable" /* mTLS finalization composes Account creation/currentness with invitation and Team-policy admission. */ });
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
                if (error.code === "e2ee-required") return reply.code(403).send({ error: "e2ee-required" });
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
                return await requireLiveMethod(request, reply);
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
                        z.strictObject({ success: z.literal(true), pending: z.string() }),
                    ]),
                    400: z.object({ error: z.literal("invalid-code") }),
                    401: z.object({ error: z.string() }),
                    403: z.object({ error: z.enum(["account-disabled", "e2ee-required", "not-eligible", "terms_acceptance_required"]) }),
                    409: z.object({ error: z.enum(["restore-required", "identity-unavailable"]) }),
                },
            },
        },
        async (request, reply) => {
            if (request.validationError) return reply.code(400).send({ error: "invalid-code" });
            const body = request.body;
            const { code, proof, admissionReference } = body;
            try {
                const finalized = await inTx(async (tx) => {
                    const { env, homeGovernancePolicy } = await readHomeConfigEnvAndPolicyInTx(tx);
                    const scope = "purpose" in body ? { purpose: body.purpose } : undefined;
                    const acquired = await acquireMtlsAuthenticationClaimInTx(tx, {
                        env, code, proof, admissionReference,
                        ...(scope ? { scope } : {}),
                    });
                    if (!acquired) throw new MtlsFinalizationAbort("invalid-code");
                    const { authorization } = acquired.claim;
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
                        const admission = await resolveMtlsAccountEnrollmentInTx(tx, context);
                        if (admission.kind === "existing_plain") {
                            return await signInExistingPlainMtlsAccountInTx(tx, context, admission.accountId, acquired);
                        }
                        return { pending: body.code };
                    }
                    const team = acquired.claim.team;
                    return await finalizeMtlsAuthenticationInTx(tx, {
                        identity: acquired.claim.identity,
                        requestIp: request.ip,
                        claim: acquired,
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
                if ("pending" in finalized) return reply.send({ success: true, pending: finalized.pending });
                return reply.send({
                    success: true,
                    token: finalized.token,
                    ...(finalized.teamId !== undefined ? { teamId: finalized.teamId } : {}),
                    ...("teamInvitationContinuation" in finalized && finalized.teamInvitationContinuation
                        ? { teamInvitationContinuation: finalized.teamInvitationContinuation }
                        : {}),
                });
            } catch (error) {
                if ("purpose" in body && (error instanceof ProviderAlreadyLinkedError || error instanceof MtlsEnrollmentIdentityUnavailable)) {
                    return reply.code(409).send({ error: "identity-unavailable" });
                }
                if (error instanceof FreshAccountProvisionAbort && error.code === 'terms_acceptance_required') {
                    return reply.code(403).send({ error: 'terms_acceptance_required' });
                }
                if (error instanceof TeamInvitationFreshAccountAdmissionAbort) {
                    return reply.code(401).send({ error: "invalid-code" });
                }
                if (!(error instanceof MtlsFinalizationAbort)) throw error;
                if (error.code === "restore-required") return reply.code(409).send({ error: "restore-required" });
                if (error.code === "account-disabled") return reply.code(403).send({ error: "account-disabled" });
                if (error.code === "e2ee-required") return reply.code(403).send({ error: "e2ee-required" });
                if (error.code === "not-eligible" && "purpose" in body) return reply.code(403).send({ error: "not-eligible" });
                return reply.code(401).send({ error: "invalid-code" });
            }
        },
    );
}
