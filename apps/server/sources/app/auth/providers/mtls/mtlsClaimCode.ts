import { isAccountDirectoryServiceEnabled } from "@/app/features/accountDirectoryFeature";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod/mini";
import { AccountEncryptionMigrateExternalAuthBindingDigestV1Schema, type AccountEncryptionMigrateExternalAuthBindingDigestV1 } from '@happier-dev/protocol/account/encryptionMigrate';
import { PasswordCredentialMutationDigestV1Schema } from '@happier-dev/protocol/auth/passwordMutationChallenge';

import { db, isPrismaErrorCode } from "@/storage/db";
import { inTx, type Tx } from "@/storage/inTx";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";
import { readHomeTrustedProxies, readServerConfig } from "@happier-dev/protocol/serverConfig/serverConfigCodec";
import { API_RATE_LIMIT_GLOBAL_SERVER_CONFIG } from "@/app/api/utils/apiRateLimitDefaults";
import { resolveConfiguredCanonicalServerUrl, resolveConfiguredPublicServerUrl } from "@/app/serverUrls/effectiveServerUrls";
import { readAuthMtlsFeatureEnv, type AuthMtlsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";

import { MtlsIdentityProfileSchema } from "./mtlsIdentity";

const MTLS_CLAIM_CODE_PREFIX = "mtls_claim_";
const MtlsSecurityBindingSchema = z.string().check(z.regex(/^[0-9a-f]{64}$/));

const MtlsTeamInvitationReferenceSchema = z.strictObject({
    invitationId: z.string().check(z.minLength(1)),
    tokenHash: z.string().check(z.regex(/^[0-9a-f]{64}$/)),
    teamId: z.string().check(z.minLength(1)),
});

export const MtlsProofHashSchema = z.string().check(z.regex(/^[0-9a-f]{64}$/));

const MtlsBrowserClaimAuthorizationSchema = z.strictObject({
    purpose: z.literal("sign_in"),
    proofHash: MtlsProofHashSchema,
});

export const MtlsDirectoryClaimPurposeSchema = z.literal("account_directory");
const MtlsDirectoryClaimAuthorizationSchema = z.strictObject({
    purpose: MtlsDirectoryClaimPurposeSchema,
    proofHash: MtlsProofHashSchema,
    directoryIdentityId: z.string().check(z.minLength(1)),
});

export const MtlsEnrollmentClaimPurposeSchema = z.literal("mtls_account_enrollment");
const MtlsTeamHandoffContextSchema = z.strictObject({
    teamId: z.string().check(z.minLength(1)),
    invitation: z.optional(MtlsTeamInvitationReferenceSchema),
});

const MtlsEnrollmentClaimAuthorizationSchema = z.strictObject({
    purpose: MtlsEnrollmentClaimPurposeSchema,
    proofHash: MtlsProofHashSchema,
    team: z.optional(MtlsTeamHandoffContextSchema),
});

export const MtlsIdentityTeamIdSchema = z.string().check(z.trim(), z.minLength(1), z.maxLength(512));
export const MtlsIdentityClaimPurposeSchema = z.enum(["account_identity_connect", "account_identity_replace"]);
export const MtlsBrowserPurposeSchema = z.union([MtlsEnrollmentClaimPurposeSchema, MtlsIdentityClaimPurposeSchema, MtlsDirectoryClaimPurposeSchema]);

const MtlsIdentityClaimAuthorizationSchema = z.strictObject({
    purpose: MtlsIdentityClaimPurposeSchema,
    accountId: z.string().check(z.minLength(1)),
    expectedIdentityId: z.nullable(z.string().check(z.minLength(1))),
    proofHash: MtlsProofHashSchema,
    teamId: z.optional(MtlsIdentityTeamIdSchema),
});

export type MtlsIdentityClaimAuthorization = z.infer<typeof MtlsIdentityClaimAuthorizationSchema>;
type MtlsBrowserEntryScope = Readonly<{ purpose: "sign_in" | z.infer<typeof MtlsEnrollmentClaimPurposeSchema> }>;
type MtlsDirectoryClaimScope = Omit<z.infer<typeof MtlsDirectoryClaimAuthorizationSchema>, "proofHash">;
export async function resolveDirectoryMtlsScope(env: NodeJS.ProcessEnv): Promise<MtlsDirectoryClaimScope | null> {
    if (!isAccountDirectoryServiceEnabled(env)
        || !resolveConfiguredPublicServerUrl(env)?.startsWith("https://")
        || !resolveConfiguredCanonicalServerUrl(env)) return null;
    return { purpose: "account_directory", directoryIdentityId: await getOrCreateServerIdentityId(env) };
}

type MtlsClaimScope = MtlsBrowserEntryScope | MtlsDirectoryClaimScope | Pick<MtlsIdentityClaimAuthorization, "purpose" | "accountId">;

const MtlsBrowserHandoffSchema = z.strictObject({
    purpose: z.literal("native_mtls_handoff"),
    stage: z.enum(["prepared", "browser_started"]),
    returnTo: z.string().check(z.minLength(1)),
    authorization: z.union([MtlsBrowserClaimAuthorizationSchema, MtlsEnrollmentClaimAuthorizationSchema, MtlsIdentityClaimAuthorizationSchema, MtlsDirectoryClaimAuthorizationSchema]),
    securityBinding: MtlsSecurityBindingSchema,
    team: z.optional(MtlsTeamHandoffContextSchema),
});

const MtlsIdentityClaimSchema = z.strictObject({
    providerUserId: z.string().check(z.minLength(1)),
    providerLogin: z.nullable(z.string().check(z.minLength(1))),
    profile: MtlsIdentityProfileSchema,
});

const MtlsAuthenticationClaimSchema = z.strictObject({
    purpose: z.literal("native_authentication_claim"),
    identity: MtlsIdentityClaimSchema,
    returnTo: z.optional(z.string().check(z.minLength(1))),
    authorization: z.union([
        MtlsBrowserClaimAuthorizationSchema,
        MtlsEnrollmentClaimAuthorizationSchema,
        MtlsIdentityClaimAuthorizationSchema,
        MtlsDirectoryClaimAuthorizationSchema,
    ]),
    securityBinding: MtlsSecurityBindingSchema,
    team: z.optional(z.strictObject({
        teamId: z.string().check(z.minLength(1)),
        admissionReference: z.string().check(z.minLength(1)),
        invitation: z.optional(MtlsTeamInvitationReferenceSchema),
    })),
});

export type MtlsTeamInvitationReference = z.infer<typeof MtlsTeamInvitationReferenceSchema>;
export type MtlsAuthenticationClaim = z.infer<typeof MtlsAuthenticationClaimSchema>;
export type AcquiredMtlsAuthenticationClaim = Readonly<{
    key: string;
    value: string;
    claim: MtlsAuthenticationClaim;
}>;

export function resolveMtlsSecurityBinding(env: NodeJS.ProcessEnv, policy = readAuthMtlsFeatureEnv(env)): string {
    const canonicalSet = (values: readonly string[]) =>
        [...new Set(values)].sort();
    const peers = readHomeTrustedProxies(readServerConfig(env, API_RATE_LIMIT_GLOBAL_SERVER_CONFIG.HAPPIER_SERVER_TRUST_PROXY));
    return createHash("sha256")
        .update(JSON.stringify({
            home: resolveConfiguredCanonicalServerUrl(env),
            gateway: resolveConfiguredPublicServerUrl(env),
            trustedPeers: peers.kind === "list" ? canonicalSet(peers.addresses) : peers.kind,
            enabled: policy.enabled,
            mode: policy.mode,
            trustForwardedHeaders: policy.trustForwardedHeaders,
            identitySource: policy.identitySource,
            // Existing legacy claims retain their binding when their interpretation is unchanged.
            ...(policy.forwardedFormat === "legacy_headers" ? {} : { forwardedFormat: policy.forwardedFormat }),
            allowedEmailDomains: canonicalSet(policy.allowedEmailDomains),
            allowedIssuers: canonicalSet(policy.allowedIssuers),
            forwardedEmailHeader: policy.forwardedEmailHeader,
            forwardedUpnHeader: policy.forwardedUpnHeader,
            forwardedSubjectHeader: policy.forwardedSubjectHeader,
            forwardedFingerprintHeader: policy.forwardedFingerprintHeader,
            forwardedIssuerHeader: policy.forwardedIssuerHeader,
        }), "utf8")
        .digest("hex");
}

const MtlsFirstKeyStepUpClaimSchema = z.strictObject({
        userId: z.string().check(z.minLength(1)),
        purpose:
            z.literal("account_encryption_first_key"),
        providerUserId: z.string().check(z.minLength(1)),
        proofHash: z.string().check(z.regex(/^[0-9a-f]{64}$/)),
        securityBinding: MtlsSecurityBindingSchema,
        requestDigest:
            AccountEncryptionMigrateExternalAuthBindingDigestV1Schema,
    });

const MtlsPasswordEnrollmentStepUpClaimSchema = z.strictObject({
    userId: z.string().check(z.minLength(1)),
    purpose: z.literal("account_password_enrollment"),
    providerUserId: z.string().check(z.minLength(1)),
    proofHash: z.string().check(z.regex(/^[0-9a-f]{64}$/)),
    securityBinding: MtlsSecurityBindingSchema,
    requestDigest: PasswordCredentialMutationDigestV1Schema,
});

async function allocateMtlsReference(store: Pick<Tx, "repeatKey">, value: string, expiresAt: Date): Promise<string> {
    for (let attempt = 0; attempt < 3; attempt++) {
        const reference = randomKeyNaked(32);
        try {
            await store.repeatKey.create({ data: { key: `${MTLS_CLAIM_CODE_PREFIX}${reference}`, value, expiresAt } });
            return reference;
        } catch (error) {
            if (!isPrismaErrorCode(error, "P2002")) throw error;
        }
    }
    throw new Error("mtls-claim-code-unavailable");
}

function mtlsClaimExpiry(ttlMs: number): Date {
    return new Date(Date.now() + ttlMs);
}

export async function createMtlsClaimCode(params: Readonly<{
    env: NodeJS.ProcessEnv;
    settings?: AuthMtlsFeatureEnv;
    userId: string;
    ttlMs: number;
    stepUp: Readonly<{
        purpose: "account_encryption_first_key" | "account_password_enrollment";
        providerUserId: string;
        proofHash: string;
        requestDigest: string;
    }>;
}>): Promise<string> {
    const value = JSON.stringify({
        userId: params.userId, ...params.stepUp, securityBinding: resolveMtlsSecurityBinding(params.env, params.settings),
    });
    return allocateMtlsReference(db, value, mtlsClaimExpiry(params.ttlMs));
}

export async function createMtlsBrowserHandoffInTx(store: Pick<Tx, "repeatKey">, params: Readonly<{
    env: NodeJS.ProcessEnv;
    scope: MtlsBrowserEntryScope | MtlsDirectoryClaimScope | Omit<MtlsIdentityClaimAuthorization, "proofHash">;
    returnTo: string;
    proofHash: string;
    ttlMs: number;
    team?: z.infer<typeof MtlsTeamHandoffContextSchema>;
    initialStage?: "browser_started";
}>): Promise<string> {
    const value = MtlsBrowserHandoffSchema.parse({
        purpose: "native_mtls_handoff",
        stage: params.initialStage ?? "prepared",
        returnTo: params.returnTo,
        authorization: { ...params.scope, proofHash: params.proofHash },
        securityBinding: resolveMtlsSecurityBinding(params.env),
        ...(params.team ? { team: params.team } : {}),
    });
    return allocateMtlsReference(store, JSON.stringify(value), mtlsClaimExpiry(params.ttlMs));
}

type MtlsHandoffInput = Readonly<{
    env: NodeJS.ProcessEnv;
    settings?: AuthMtlsFeatureEnv;
    reference: string;
    returnTo: string;
    scope?: MtlsDirectoryClaimScope | Readonly<{ purpose: "sign_in" | z.infer<typeof MtlsEnrollmentClaimPurposeSchema> | z.infer<typeof MtlsIdentityClaimPurposeSchema> }>;
}>;

function readStoredJson(value: string): unknown {
    try { return JSON.parse(value); } catch { return null; }
}

async function readMtlsHandoffInTx(tx: Tx, input: MtlsHandoffInput) {
    const key = `${MTLS_CLAIM_CODE_PREFIX}${input.reference}`;
    const row = await tx.repeatKey.findUnique({ where: { key }, select: { value: true, expiresAt: true } });
    if (!row || row.expiresAt.getTime() <= Date.now()) return null;
    const parsed = MtlsBrowserHandoffSchema.safeParse(readStoredJson(row.value));
    if (!parsed.success || parsed.data.returnTo !== input.returnTo
        || parsed.data.authorization.purpose !== (input.scope?.purpose ?? "sign_in")
        || parsed.data.securityBinding !== resolveMtlsSecurityBinding(input.env, input.settings)) return null;
    const authorization = parsed.data.authorization;
    if (authorization.purpose === "account_directory"
        && (input.scope?.purpose !== "account_directory"
            || input.scope.directoryIdentityId !== authorization.directoryIdentityId)) return null;
    return { key, row, handoff: parsed.data };
}

export async function beginMtlsBrowserHandoff(input: MtlsHandoffInput): Promise<boolean> {
    return inTx(async tx => {
        const stored = await readMtlsHandoffInTx(tx, input);
        if (!stored || stored.handoff.stage !== "prepared") return false;
        const updated = await tx.repeatKey.updateMany({
            where: { key: stored.key, value: stored.row.value, expiresAt: { gt: new Date() } },
            data: { value: JSON.stringify({ ...stored.handoff, stage: "browser_started" }) },
        });
        return updated.count === 1;
    });
}

export async function completeMtlsBrowserHandoffInTx(
    tx: Tx,
    input: MtlsHandoffInput & Readonly<{ identity: MtlsAuthenticationClaim["identity"] }>,
): Promise<Readonly<{ code: string; admissionReference?: string }> | null> {
    const stored = await readMtlsHandoffInTx(tx, input);
    if (!stored || stored.handoff.stage !== "browser_started") return null;
    const { handoff, row, key } = stored;
    const deleted = await tx.repeatKey.deleteMany({ where: { key, value: row.value, expiresAt: { gt: new Date() } } });
    if (deleted.count !== 1) return null;
    const value = MtlsAuthenticationClaimSchema.parse({
        purpose: "native_authentication_claim",
        authorization: handoff.authorization,
        returnTo: handoff.returnTo,
        identity: input.identity,
        securityBinding: handoff.securityBinding,
        ...(handoff.team ? { team: { ...handoff.team, admissionReference: input.reference } } : {}),
    });
    const code = await allocateMtlsReference(tx, JSON.stringify(value), row.expiresAt);
    return { code, ...(handoff.team ? { admissionReference: input.reference } : {}) };
}

export async function createMtlsAccountClaimCodeInTx(tx: Tx, input: Readonly<{
    env: NodeJS.ProcessEnv;
    identity: MtlsAuthenticationClaim["identity"];
    authorization: z.infer<typeof MtlsEnrollmentClaimAuthorizationSchema>
        | z.infer<typeof MtlsIdentityClaimAuthorizationSchema>
        | z.infer<typeof MtlsDirectoryClaimAuthorizationSchema>;
    ttlMs: number;
}>): Promise<string> {
    const value = MtlsAuthenticationClaimSchema.parse({
        purpose: "native_authentication_claim",
        identity: input.identity,
        authorization: input.authorization,
        securityBinding: resolveMtlsSecurityBinding(input.env),
    });
    return allocateMtlsReference(tx, JSON.stringify(value), mtlsClaimExpiry(input.ttlMs));
}

/**
 * Acquire an exact certificate-authentication claim without consuming it.
 * The caller must consume or transition the returned row in the same transaction
 * as the successful authentication outcome; throwing rolls the claim back intact.
 */
export async function acquireMtlsAuthenticationClaimInTx(
    tx: Tx,
    params: Readonly<{
        env: NodeJS.ProcessEnv;
        code: string;
        proof: string;
        scope?: MtlsClaimScope;
        admissionReference?: string;
    }>,
): Promise<AcquiredMtlsAuthenticationClaim | null> {
    const code = params.code.toString().trim();
    if (!/^[A-Za-z0-9]{8,128}$/.test(code) || !params.proof) return null;
    const key = `${MTLS_CLAIM_CODE_PREFIX}${code}`;
    const row = await tx.repeatKey.findUnique({
        where: { key },
        select: { value: true, expiresAt: true },
    });
    if (!row || row.expiresAt.getTime() <= Date.now()) return null;
    const parsed = MtlsAuthenticationClaimSchema.safeParse(readStoredJson(row.value));
    const scope = params.scope ?? { purpose: "sign_in" };
    if (!parsed.success || parsed.data.securityBinding !== resolveMtlsSecurityBinding(params.env)) return null;
    const authorization = parsed.data.authorization;
    if (authorization.purpose !== scope.purpose || !proofHashMatches(params.proof, authorization.proofHash)) return null;
    if ("accountId" in authorization && (!("accountId" in scope) || authorization.accountId !== scope.accountId)) return null;
    if (authorization.purpose === "account_directory"
        && (scope.purpose !== "account_directory" || scope.directoryIdentityId !== authorization.directoryIdentityId)) return null;
    const team = parsed.data.team;
    if ((team?.admissionReference ?? undefined) !== params.admissionReference) return null;
    return { key, value: row.value, claim: parsed.data };
}

export async function consumeAcquiredMtlsAuthenticationClaimInTx(
    tx: Tx,
    acquired: AcquiredMtlsAuthenticationClaim,
): Promise<boolean> {
    const deleted = await tx.repeatKey.deleteMany({
        where: {
            key: acquired.key,
            value: acquired.value,
            expiresAt: { gt: new Date() },
        },
    });
    return deleted.count === 1;
}

function proofHashMatches(
    proof: string,
    expectedHex: string,
): boolean {
    const actual = createHash("sha256")
        .update(proof, "utf8")
        .digest();
    const expected = Buffer.from(expectedHex, "hex");
    return expected.length === actual.length
        && timingSafeEqual(actual, expected);
}

async function consumeMtlsPurposeBoundStepUpClaimInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        pending: string;
        proof: string;
        requestDigest: string;
        methodCurrent: boolean;
        env: NodeJS.ProcessEnv;
    }>,
    purpose: "account_encryption_first_key" | "account_password_enrollment",
): Promise<
    | Readonly<{
        ok: true;
        provider: "mtls";
        providerUserId: string;
    }>
    | Readonly<{
        ok: false;
        reason:
            | "invalid_or_consumed"
            | "expired"
            | "binding_mismatch"
            | "configuration_changed"
            | "identity_mismatch";
    }>
> {
    const pending = params.pending.toString().trim();
    if (!/^[A-Za-z0-9]{8,128}$/.test(pending)) {
        return { ok: false, reason: "invalid_or_consumed" };
    }
    const key = `${MTLS_CLAIM_CODE_PREFIX}${pending}`;
    const row = await tx.repeatKey.findUnique({
        where: { key },
        select: { value: true, expiresAt: true },
    });
    if (!row) {
        return { ok: false, reason: "invalid_or_consumed" };
    }
    const now = new Date();
    if (row.expiresAt.getTime() <= now.getTime()) {
        return { ok: false, reason: "expired" };
    }
    let decoded: unknown;
    try {
        decoded = JSON.parse(row.value);
    } catch {
        return { ok: false, reason: "invalid_or_consumed" };
    }
    const claim = purpose === "account_encryption_first_key"
        ? MtlsFirstKeyStepUpClaimSchema.safeParse(decoded)
        : MtlsPasswordEnrollmentStepUpClaimSchema.safeParse(decoded);
    if (!claim.success) {
        if (
            typeof decoded === "object"
            && decoded !== null
            && "purpose" in decoded
            && decoded.purpose === purpose
            && (!("securityBinding" in decoded)
                || !MtlsSecurityBindingSchema.safeParse(
                    decoded.securityBinding,
                ).success)
        ) {
            await tx.repeatKey.deleteMany({
                where: { key, value: row.value },
            });
            return { ok: false, reason: "configuration_changed" };
        }
        return { ok: false, reason: "invalid_or_consumed" };
    }
    if (
        claim.data.userId !== params.accountId
        || claim.data.requestDigest !== params.requestDigest
        || !proofHashMatches(params.proof, claim.data.proofHash)
    ) {
        return { ok: false, reason: "binding_mismatch" };
    }
    if (
        !params.methodCurrent
        || claim.data.securityBinding
            !== resolveMtlsSecurityBinding(params.env)
    ) {
        await tx.repeatKey.deleteMany({
            where: { key, value: row.value },
        });
        return { ok: false, reason: "configuration_changed" };
    }
    const identity = await tx.accountIdentity.findFirst({
        where: {
            accountId: params.accountId,
            provider: "mtls",
            providerUserId: claim.data.providerUserId,
        },
        select: { id: true },
    });
    if (!identity) {
        return { ok: false, reason: "identity_mismatch" };
    }
    const deleted = await tx.repeatKey.deleteMany({
        where: {
            key,
            value: row.value,
            expiresAt: { gt: now },
        },
    });
    if (deleted.count !== 1) {
        return { ok: false, reason: "invalid_or_consumed" };
    }
    return {
        ok: true,
        provider: "mtls",
        providerUserId: claim.data.providerUserId,
    };
}

export async function consumeMtlsFirstKeyStepUpClaimInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        pending: string;
        proof: string;
        requestDigest: AccountEncryptionMigrateExternalAuthBindingDigestV1;
        methodCurrent: boolean;
        env: NodeJS.ProcessEnv;
    }>,
) {
    return await consumeMtlsPurposeBoundStepUpClaimInTx(tx, params, "account_encryption_first_key");
}

export async function consumeMtlsPasswordEnrollmentStepUpClaimInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        pending: string;
        proof: string;
        requestDigest: string;
        methodCurrent: boolean;
        env: NodeJS.ProcessEnv;
    }>,
) {
    return await consumeMtlsPurposeBoundStepUpClaimInTx(tx, params, "account_password_enrollment");
}
