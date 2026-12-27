import {
    ACCOUNT_IDENTITY_PROVIDER_LOGIN_MAX_CODE_UNITS,
    ACCOUNT_IDENTITY_PROVIDER_USER_ID_MAX_CODE_UNITS,
} from "@/app/auth/providers/accountIdentityBounds";
import { FEATURE_ENV_KEYS } from "@/app/features/catalog/featureEnvSchema";
import { readHomeConfigEnvOrigin, readRecordedHomeCertificateMapping } from "@/app/home/settings/homeConfigOverlay";
import { readAuthMtlsFeatureEnv, type AuthMtlsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import type { IncomingMessage } from 'node:http';
import { isCertificateGatewayRequest } from '@/app/net/requestIngress';
import { hasDedicatedCertificateGateways } from '@/app/api/utils/apiProxyTrust';
import { z } from "zod/mini";
import type { Tx } from "@/storage/inTx";
import { certificateHeaderForFormat, decodeForwardedCertificate } from "./decodeForwardedCertificate";

/** Forwarded certificate identity is meaningful only behind its trusted ingress. */
export function isMtlsForwardedAuthenticationEnabled(env: NodeJS.ProcessEnv): boolean {
    const mtlsEnv = readAuthMtlsFeatureEnv(env);
    if (!mtlsEnv.enabled) return false;
    if (mtlsEnv.mode !== "forwarded") return false;
    if (!mtlsEnv.trustForwardedHeaders) return false;
    if (mtlsEnv.identitySource === "ad_sid" && mtlsEnv.forwardedFormat === "legacy_headers") return false;
    return hasDedicatedCertificateGateways(env);
}

function readSingleHeader(
    headers: Record<string, unknown>,
    request: Partial<Pick<IncomingMessage, 'headersDistinct'>>,
    name: string,
): string | null {
    if ((request.headersDistinct?.[name]?.length ?? 0) > 1) return null;
    const raw = headers[name];
    const value = Array.isArray(raw) && raw.length === 1 ? raw[0] : raw;
    return typeof value === "string" ? value.trim() || null : null;
}

function normalizeEmailLikeIdentity(raw: string | null): string | null {
    if (!raw) return null;
    const trimmed = raw.trim();
    return trimmed ? trimmed.toLowerCase() : null;
}

function normalizeIssuer(raw: string | null): string | null {
    if (!raw) return null;
    const trimmed = raw.trim().replace(/\s+/g, " ");
    return trimmed ? trimmed : null;
}

export function extractSubjectCommonName(subject: string | null): string | null {
    if (!subject) return null;
    // Best-effort extraction for forwarded X.509 subject strings like:
    // "CN=Alice Example,OU=Users,O=Example Corp"
    const match = subject.match(/(?:^|,)\s*CN\s*=\s*([^,]+)\s*(?:,|$)/i);
    const cn = match?.[1]?.trim() ?? "";
    return cn || null;
}

export const MtlsIdentityProfileSchema = z.strictObject({
    email: z.nullable(z.string()),
    upn: z.nullable(z.string()),
    subject: z.nullable(z.string()),
    fingerprint: z.nullable(z.string()),
    issuer: z.nullable(z.string()),
    subjectCommonName: z.optional(z.nullable(z.string())),
    issuerCommonName: z.optional(z.nullable(z.string())),
    directorySid: z.optional(z.nullable(z.string())),
    evidence: z.optional(z.literal("verified_leaf_v1")),
});

export type MtlsIdentityProfile = Readonly<z.infer<typeof MtlsIdentityProfileSchema>>;
export type MtlsIdentity = Readonly<{
    providerUserId: string;
    providerLogin: string | null;
    profile: MtlsIdentityProfile;
}>;

export function projectMtlsIdentity(profile: MtlsIdentityProfile, settings: AuthMtlsFeatureEnv): MtlsIdentity | null {
    const values = {
        san_email: profile.email,
        san_upn: profile.upn,
        subject_cn: profile.evidence === "verified_leaf_v1" ? profile.subjectCommonName : extractSubjectCommonName(profile.subject),
        fingerprint: profile.fingerprint,
        ad_sid: profile.evidence === "verified_leaf_v1" ? profile.directorySid : null,
    };
    const providerUserId = values[settings.identitySource];
    if (!providerUserId) return null;
    const publishesLogin = settings.identitySource === "san_email";
    if (providerUserId.length > (publishesLogin
        ? ACCOUNT_IDENTITY_PROVIDER_LOGIN_MAX_CODE_UNITS
        : ACCOUNT_IDENTITY_PROVIDER_USER_ID_MAX_CODE_UNITS)) return null;
    return { providerUserId, providerLogin: publishesLogin ? providerUserId : null, profile };
}

/**
 * A deployment selecting a different subject mapping must first establish it in
 * the ordinary Home settings transaction. An older deployment without saved
 * settings needs evidence from the existing row before it can retain the link.
 */
export function readMtlsMappingAdmission(env: NodeJS.ProcessEnv, settings = readAuthMtlsFeatureEnv(env)):
    "compatible" | "changed" | "unrecorded" {
    const { source, format } = readRecordedHomeCertificateMapping(env);
    const origin = readHomeConfigEnvOrigin(env);
    if ((typeof source === "string" && source !== settings.identitySource)
        || (typeof format === "string" && format !== settings.forwardedFormat)) return "changed";
    if ((source === undefined && settings.identitySource !== "san_email"
        && origin?.base[FEATURE_ENV_KEYS.authMtlsIdentitySource] !== undefined)
        || (format === undefined && settings.forwardedFormat !== "legacy_headers"
        && origin?.base[FEATURE_ENV_KEYS.authMtlsForwardedFormat] !== undefined)) return "unrecorded";
    return "compatible";
}

/**
 * An inherited Home must explicitly establish its prior mapping before automatic enrollment.
 * The provider lookup is needed only without a recorded baseline. The default stays unrecorded, but links
 * that all disagree with it were made under another rule: a newcomer could be one of those people.
 */
export async function resolveNewMtlsMappingAdmissionInTx(
    tx: Tx,
    env: NodeJS.ProcessEnv,
    settings: AuthMtlsFeatureEnv,
    mapping = readMtlsMappingAdmission(env, settings),
): Promise<"compatible" | "changed" | "inherited" | "first_link"> {
    if (mapping === "compatible" && readRecordedHomeCertificateMapping(env).source === undefined) {
        // One link that agrees settles it, and on most Homes the first one read does. The order is the unique index's.
        const pageSize = 20;
        let disagrees = false;
        let after: string | undefined;
        for (;;) {
            const links = await tx.accountIdentity.findMany({
                where: { provider: "mtls", ...(after === undefined ? {} : { providerUserId: { gt: after } }) },
                select: { providerUserId: true, profile: true },
                orderBy: { providerUserId: "asc" },
                take: pageSize,
            });
            for (const { providerUserId, profile } of links) {
                const evidence = MtlsIdentityProfileSchema.safeParse(profile);
                if (!evidence.success) continue;
                if (projectMtlsIdentity(evidence.data, settings)?.providerUserId === providerUserId) return "compatible";
                disagrees = true;
            }
            if (links.length < pageSize) return disagrees ? "inherited" : "compatible";
            after = links[links.length - 1].providerUserId;
        }
    }
    if (mapping !== "unrecorded") return mapping;
    const existing = await tx.accountIdentity.findFirst({ where: { provider: "mtls" }, select: { id: true } });
    return existing ? "inherited" : "first_link";
}

export function acceptsMtlsIdentityBinding(
    env: NodeJS.ProcessEnv,
    existing: Readonly<{ providerUserId: string; profile: unknown; eligibilityStatus: string }>,
    identity: MtlsIdentity,
    settings = readAuthMtlsFeatureEnv(env),
): boolean {
    if (existing.providerUserId !== identity.providerUserId || existing.eligibilityStatus === "ineligible") return false;
    const mapping = readMtlsMappingAdmission(env, settings);
    const previous = MtlsIdentityProfileSchema.safeParse(existing.profile);
    if (mapping === "changed" || (mapping === "unrecorded" && (!previous.success
        || projectMtlsIdentity(previous.data, settings)?.providerUserId !== existing.providerUserId))) return false;
    return !previous.success || ((!previous.data.directorySid || previous.data.directorySid === identity.profile.directorySid)
        && (previous.data.evidence !== "verified_leaf_v1" || identity.profile.evidence === "verified_leaf_v1"));
}

type MtlsRequestInput = Readonly<{
    env: NodeJS.ProcessEnv;
    headers: Record<string, unknown>;
    request: Pick<IncomingMessage, 'socket'> & Partial<Pick<IncomingMessage, 'headersDistinct'>>;
}>;

function readForwardedMtlsIdentity(params: MtlsRequestInput, mtlsEnv: AuthMtlsFeatureEnv): MtlsIdentity | null {
    if (!mtlsEnv.trustForwardedHeaders) return null;
    if (mtlsEnv.forwardedFormat !== "legacy_headers") {
        const raw = readSingleHeader(params.headers, params.request, certificateHeaderForFormat[mtlsEnv.forwardedFormat]);
        const profile = raw && decodeForwardedCertificate(mtlsEnv.forwardedFormat, raw);
        return profile ? projectMtlsIdentity(profile, mtlsEnv) : null;
    }

    const email = normalizeEmailLikeIdentity(readSingleHeader(params.headers, params.request, mtlsEnv.forwardedEmailHeader));
    const upn = normalizeEmailLikeIdentity(readSingleHeader(params.headers, params.request, mtlsEnv.forwardedUpnHeader));
    const subject = readSingleHeader(params.headers, params.request, mtlsEnv.forwardedSubjectHeader);
    const fingerprintRaw = readSingleHeader(params.headers, params.request, mtlsEnv.forwardedFingerprintHeader);
    const fingerprint = fingerprintRaw ? fingerprintRaw.replace(/^sha256:/i, "").trim() : null;
    const issuer = normalizeIssuer(readSingleHeader(params.headers, params.request, mtlsEnv.forwardedIssuerHeader));

    return projectMtlsIdentity({ email, upn, subject, fingerprint, issuer }, mtlsEnv);
}

function isAllowedEmailIdentity(params: { providerUserId: string; allowedDomains: readonly string[] }): boolean {
    if (params.allowedDomains.length === 0) return true;
    const atIndex = params.providerUserId.lastIndexOf("@");
    const domain = atIndex >= 0 ? params.providerUserId.slice(atIndex + 1).trim().toLowerCase() : "";
    return Boolean(domain) && params.allowedDomains.includes(domain);
}

function isAllowedIssuer(profile: MtlsIdentityProfile, allowedIssuers: readonly string[]): boolean {
    if (allowedIssuers.length === 0) return true;
    if (!profile.issuer) return false;
    const normalizedDnLower = profile.issuer.trim().replace(/\s+/g, " ").toLowerCase();
    if (!normalizedDnLower) return false;

    const cn = profile.evidence === "verified_leaf_v1" ? profile.issuerCommonName?.toLowerCase() : (() => {
        if (!normalizedDnLower.includes("=")) return normalizedDnLower;
        const match = normalizedDnLower.match(/(?:^|,|\/)\s*cn\s*=\s*([^,\/]+)\s*(?:,|\/|$)/i);
        const value = match?.[1]?.trim() ?? "";
        return value || null;
    })();

    const dnEntry = `dn=${normalizedDnLower}`;
    const cnEntry = cn ? `cn=${cn}` : null;

    // Allowed list entries are already normalized (via normalizeAuthMtlsIssuerValue at env read time).
    if (allowedIssuers.includes(dnEntry)) return true;
    if (cnEntry && allowedIssuers.includes(cnEntry)) return true;
    return false;
}

export function isMtlsIdentityEligible(identity: MtlsIdentity, settings: AuthMtlsFeatureEnv): boolean {
    const emailIdentity = settings.identitySource === "san_email" || settings.identitySource === "san_upn";
    return isAllowedIssuer(identity.profile, settings.allowedIssuers)
        && (!emailIdentity || isAllowedEmailIdentity({
            providerUserId: identity.providerUserId, allowedDomains: settings.allowedEmailDomains,
        }));
}

/** Login, linking and operator diagnostics use the same presentation and filtering of peer evidence. */
export function readMtlsRequestEvidence(params: MtlsRequestInput & Readonly<{ settings?: AuthMtlsFeatureEnv }>):
    | { status: "recognized"; identity: MtlsIdentity; settings: AuthMtlsFeatureEnv }
    | { status: "connection_required" | "certificate_required" | "not_eligible" } {
    if (!isCertificateGatewayRequest(params.request)) return { status: "connection_required" };
    const settings = params.settings ?? readAuthMtlsFeatureEnv(params.env);
    const identity = readForwardedMtlsIdentity(params, settings);
    if (!identity) return { status: "certificate_required" };
    if (!isMtlsIdentityEligible(identity, settings) || readMtlsMappingAdmission(params.env, settings) === "changed") {
        return { status: "not_eligible" };
    }
    return { status: "recognized", identity, settings };
}
