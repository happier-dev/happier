import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from 'node:util';

import {
    DaemonLocalServicePublicPreviewStatusRequestV1Schema,
    LocalServicePublicExposureV1Schema,
    LocalServicePublicPolicyV1Schema,
    LocalServicePublicPreviewSnapshotV1Schema,
    formatLocalServicePublicPreviewLandingPathV1,
    type DaemonLocalServicePublicPreviewStatusRequestV1,
    type LocalServicePublicAuditEventV1,
    type LocalServicePublicExposureAudienceV1,
    type LocalServicePublicPreviewAdmissionFailureReasonV1,
    type LocalServicePublicExposureModeV1,
    type LocalServicePublicExposureV1,
    type LocalServicePublicPolicyV1,
    type LocalServicePublicPreviewSnapshotV1,
} from "@happier-dev/protocol/local/services/public/v1";
import type { LocalServicePreviewDiagnosticV1 } from '@happier-dev/protocol/local/services/preview/diagnostics/v1';
import type { LocalServicePreviewResourceV1 } from '@happier-dev/protocol/local/services/preview/v1';

import {
    isLocalServicePublicExposureAccessible,
    resolveLocalServicePublicExposureDecision,
    type LocalServicePublicExposureRejectionReason,
} from "@/app/local/services/public/policy";
import { resolveLocalServiceHostOrigin } from "@/app/local/services/preview/origin";
import type { LocalServicePublicPreviewChange } from './changes';

type PublicAccessFailureReason =
    | "exposure_not_found"
    | "preview_not_found"
    | "preview_mismatch"
    | "expired"
    | "revoked"
    | "rate_limited"
    | "admission_required"
    | "public_token_missing"
    | "public_token_mismatch"
    | "audit_sink_unavailable"
    | "rate_limit_checker_unavailable";

export type LocalServicePublicRuntimeCreateResult =
    | Readonly<{
          ok: true;
          exposure: LocalServicePublicExposureV1;
      }>
    | Readonly<{
          ok: false;
          reasonCode:
              | LocalServicePublicExposureRejectionReason
              | "invalid_public_base_url"
              | "public_origin_unavailable"
              | "public_token_secret_missing"
              | "audit_sink_unavailable"
              | "rate_limit_checker_unavailable";
      }>;

export type LocalServicePublicRuntimeAdmissionResult =
    | Readonly<{ ok: true; admissionUrl: string; expiresAt: number }>
    | Readonly<{ ok: false; reasonCode: LocalServicePublicPreviewAdmissionFailureReasonV1 }>;

/** The one admission decision's external facts: canonical audience membership and the sharer's Service. */
export type LocalServicePublicPeopleAdmissionDeps = Readonly<{
    isInAudience: (input: Readonly<{ sharerAccountId: string; audience: LocalServicePublicExposureAudienceV1; viewerAccountId: string }>) => Promise<boolean>;
    sharerHoldsService: (input: Readonly<{ sharerAccountId: string; preview: LocalServicePreviewResourceV1 }>) => Promise<boolean>;
}>;

export type LocalServicePublicRuntimeAccessResult =
    | Readonly<{ ok: true; preview: LocalServicePreviewResourceV1 }>
    | Readonly<{ ok: false; reasonCode: PublicAccessFailureReason }>;

/**
 * `rawToken` is the isolated viewer cookie: the secret link's token, or the viewer-bound
 * token a `people` admission minted. S-5: `clientKey` identifies the requesting client for
 * rate-limit bucketing, so one visitor cannot exhaust the window for every other visitor.
 */
export type LocalServicePublicRuntimeAccessInput = Readonly<{
    exposureId: string;
    rawToken: string | null;
    clientKey: string;
}>;

type PublicExchangeFailureReason =
    | "exposure_not_found"
    | "preview_not_found"
    | "preview_mismatch"
    | "expired"
    | "revoked"
    | "rate_limited"
    | "exchange_not_supported"
    | "public_token_missing"
    | "public_token_mismatch"
    | "public_token_secret_missing"
    | "audit_sink_unavailable";

export type LocalServicePublicRuntimeExchangeResult =
    | Readonly<{
          ok: true;
          exposureId: string;
          rawToken: string;
          expiresAt: number;
      }>
    | Readonly<{ ok: false; reasonCode: PublicExchangeFailureReason }>;

export type LocalServicePublicRuntime = Readonly<{
    createExposure(input: Readonly<{
        preview: LocalServicePreviewResourceV1;
        requestedMode: LocalServicePublicExposureModeV1;
        requestedTtlMs: number;
        actorId: string;
        sessionAuthorized: boolean;
        dnsTlsValid: boolean;
        rateLimitProfileId: string;
        machineAccessSignal?: AbortSignal;
        /** Required for `people`: who may open it, already admitted by share eligibility. */
        audience?: LocalServicePublicExposureAudienceV1;
        /** Required for `people`: the Happier app origin hosting its landing. */
        landingBaseUrl?: string;
    }>): LocalServicePublicRuntimeCreateResult;
    /** Decides a signed-in viewer once and mints a one-use admission URL. */
    admitViewer(input: Readonly<{ exposureId: string; viewerAccountId: string }>): Promise<LocalServicePublicRuntimeAdmissionResult>;
    resolveExposure(exposureId: string): LocalServicePublicExposureV1 | null;
    resolveExposureByHost(hostname: string): LocalServicePublicExposureV1 | null;
    /** True only for a Service link asked about by its creator or its Service owner. */
    isServiceLinkPerson(exposureId: string, accountId: string): boolean;
    retainConnection(exposureId: string, close: () => void): () => void;
    retireMachineAccess(input: Readonly<{ machineId: string; accountId: string }>): void;
    validateAccess(input: LocalServicePublicRuntimeAccessInput): LocalServicePublicRuntimeAccessResult;
    exchangeAccessToken(input: Readonly<{
        exposureId: string;
        rawToken: string | null;
    }>): LocalServicePublicRuntimeExchangeResult;
    revokeExposure(exposureId: string, input: Readonly<{ actorId: string }>): Readonly<{
        ok: true;
    } | {
        ok: false;
        reasonCode: "exposure_not_found" | "audit_sink_unavailable";
    }>;
    getSnapshot(request: DaemonLocalServicePublicPreviewStatusRequestV1): LocalServicePublicPreviewSnapshotV1;
}>;

export type CreateLocalServicePublicRuntimeInput = Readonly<{
    publicBaseUrl: string | null | undefined;
    tokenSecret?: string | null;
    policy: unknown;
    nowMs?: () => number;
    generateExposureId?: () => string;
    generateSecretToken?: () => string;
    generateAuditEventId?: () => string;
    auditSinkDurable?: boolean;
    allowTestDevAuditSink?: boolean;
    recordAuditEvent?: (event: LocalServicePublicAuditEventV1) => void;
    onExposureChanged?: (change: LocalServicePublicPreviewChange) => void;
    hostOriginBaseDomain?: string | null;
    checkRateLimit?: (input: Readonly<{
        exposure: LocalServicePublicExposureV1;
        clientKey: string;
        nowMs: number;
    }>) => boolean;
    resolvePreview?: (previewId: string) => LocalServicePreviewResourceV1 | null | undefined;
    maxExposureAuditEventIds?: number;
    peopleAdmission?: LocalServicePublicPeopleAdmissionDeps;
}>;

type ExposureEntry = Readonly<{
    preview: LocalServicePreviewResourceV1;
    exposure: LocalServicePublicExposureV1;
    secretTokenHash: string | null;
    /** `people`: the exposure origin admission URLs are minted on. */
    exposureOrigin: string;
    /** `people`: one-use admission token hashes, consumed by the exchange. */
    admissionTokenHashes: Set<string>;
    /** `people`: viewer-bound cookie token hashes minted by consumed admissions. */
    viewerTokenHashes: Set<string>;
    withdrawalAuditFailed?: boolean;
    actorId: string;
    connections: Set<Readonly<{ close: () => void }>>;
}>;

type AppendAuditEventResult =
    | Readonly<{ ok: true; exposure: LocalServicePublicExposureV1 }>
    | Readonly<{ ok: false; reasonCode: "audit_sink_unavailable" }>;

function defaultSecretToken(): string {
    return randomBytes(32).toString("base64url");
}

function nonEmptyString(value: string | null | undefined): string | null {
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function parsePublicBaseUrl(value: string | null | undefined): URL | null {
    const raw = nonEmptyString(value);
    if (!raw) return null;
    try {
        const url = new URL(raw);
        return url.protocol === "http:" || url.protocol === "https:" ? url : null;
    } catch {
        return null;
    }
}

function publicExposureUrl(input: Readonly<{
    exposureOrigin: string;
    exposureId: string;
    secretToken: string | null;
}>): string {
    const url = new URL(`/v1/local-services/public/${encodeURIComponent(input.exposureId)}`, input.exposureOrigin);
    if (input.secretToken) {
        url.searchParams.set("publicToken", input.secretToken);
    }
    return url.toString();
}

function hashToken(secret: string, token: string): string {
    return createHmac("sha256", secret).update(token, "utf8").digest("hex");
}

function hashesMatch(left: string, right: string): boolean {
    const leftBuffer = Buffer.from(left, "hex");
    const rightBuffer = Buffer.from(right, "hex");
    return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function normalizeMaxAuditEventIds(value: number | null | undefined): number {
    if (typeof value !== "number" || !Number.isFinite(value)) return 256;
    return Math.max(1, Math.floor(value));
}

function defaultPublicPolicy(): LocalServicePublicPolicyV1 {
    return LocalServicePublicPolicyV1Schema.parse({});
}

function previewOwnerMatches(left: LocalServicePreviewResourceV1["owner"], right: LocalServicePreviewResourceV1["owner"]): boolean {
    return left.kind === right.kind && left.id === right.id;
}

function previewTargetMatches(left: LocalServicePreviewResourceV1["target"], right: LocalServicePreviewResourceV1["target"]): boolean {
    return left.scheme === right.scheme && left.host === right.host && left.port === right.port;
}

function previewStillMatchesExposureSnapshot(input: Readonly<{
    current: LocalServicePreviewResourceV1;
    snapshot: LocalServicePreviewResourceV1;
}>): boolean {
    return input.current.previewId === input.snapshot.previewId
        && input.current.sessionId === input.snapshot.sessionId
        && input.current.machineId === input.snapshot.machineId
        && isDeepStrictEqual(input.current.serviceTarget, input.snapshot.serviceTarget)
        && previewOwnerMatches(input.current.owner, input.snapshot.owner)
        && previewTargetMatches(input.current.target, input.snapshot.target);
}

export function createLocalServicePublicRuntime(
    input: CreateLocalServicePublicRuntimeInput,
): LocalServicePublicRuntime {
    const entries = new Map<string, ExposureEntry>();
    const exposureIdByHostname = new Map<string, string>();
    const connectionExpiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const nowMs = input.nowMs ?? Date.now;
    const generateExposureId = input.generateExposureId ?? randomUUID;
    const generateSecretToken = input.generateSecretToken ?? defaultSecretToken;
    const generateAuditEventId = input.generateAuditEventId ?? randomUUID;
    const maxExposureAuditEventIds = normalizeMaxAuditEventIds(input.maxExposureAuditEventIds);
    const parsedRuntimePolicy = LocalServicePublicPolicyV1Schema.safeParse(input.policy);
    const snapshotPolicy = parsedRuntimePolicy.success ? parsedRuntimePolicy.data : defaultPublicPolicy();

    function hasRequiredAuditSink(): boolean {
        if (!parsedRuntimePolicy.success || !parsedRuntimePolicy.data.auditRequired) {
            return true;
        }
        return Boolean(input.recordAuditEvent)
            && (input.auditSinkDurable === true || input.allowTestDevAuditSink === true);
    }

    function appendAuditEvent(
        exposure: LocalServicePublicExposureV1,
        event: Omit<LocalServicePublicAuditEventV1, "eventId" | "occurredAt">,
    ): AppendAuditEventResult {
        if (!hasRequiredAuditSink()) {
            return { ok: false, reasonCode: "audit_sink_unavailable" };
        }
        const auditEvent: LocalServicePublicAuditEventV1 = {
            ...event,
            eventId: generateAuditEventId(),
            occurredAt: nowMs(),
        };
        try {
            input.recordAuditEvent?.(auditEvent);
        } catch {
            return { ok: false, reasonCode: "audit_sink_unavailable" };
        }
        const start = Math.max(0, exposure.auditEventIds.length + 1 - maxExposureAuditEventIds);
        const auditEventIds = exposure.auditEventIds.slice(start);
        auditEventIds.push(auditEvent.eventId);
        return {
            ok: true,
            exposure: {
                ...exposure,
                auditEventIds,
            },
        };
    }

    function updateExposureEntry(
        entry: ExposureEntry,
        exposure: LocalServicePublicExposureV1,
    ): ExposureEntry {
        const updated = { ...entry, exposure };
        entries.set(exposure.exposureId, updated);
        if (exposure.state !== "active") {
            clearConnectionExpiryTimer(exposure.exposureId);
            for (const connection of entry.connections) connection.close();
            entry.connections.clear();
            entry.admissionTokenHashes.clear();
            entry.viewerTokenHashes.clear();
        }
        return updated;
    }

    function appendAuditEventToEntry(
        entry: ExposureEntry,
        event: Omit<LocalServicePublicAuditEventV1, "eventId" | "occurredAt">,
    ): Readonly<{ ok: true; entry: ExposureEntry } | { ok: false; reasonCode: "audit_sink_unavailable" }> {
        const result = appendAuditEvent(entry.exposure, event);
        if (!result.ok) return result;
        return { ok: true, entry: updateExposureEntry(entry, result.exposure) };
    }

    function retireExposure(
        entry: ExposureEntry,
        exposure: LocalServicePublicExposureV1,
        event: Omit<LocalServicePublicAuditEventV1, "eventId" | "occurredAt">,
    ): Readonly<{ ok: true; entry: ExposureEntry } | { ok: false; reasonCode: "audit_sink_unavailable" }> {
        // Withdrawal closes disclosure before attempting the external audit boundary.
        const retired = updateExposureEntry(entry, exposure);
        const audit = appendAuditEvent(retired.exposure, event);
        const updated = updateExposureEntry({ ...retired, withdrawalAuditFailed: !audit.ok }, audit.ok ? audit.exposure : retired.exposure);
        if (entry.exposure.state !== updated.exposure.state) publishExposureChange(updated);
        return audit.ok ? { ok: true, entry: updated } : audit;
    }

    function publishExposureChange(entry: ExposureEntry): void {
        input.onExposureChanged?.({
            actorId: entry.actorId,
            owner: entry.preview.owner,
            ...(entry.preview.sessionId ? { sessionId: entry.preview.sessionId } : {}),
            ...(entry.preview.serviceTarget ? { serviceTarget: entry.preview.serviceTarget } : {}),
            change: {
                type: 'local-service-public-preview-changed',
                machineId: entry.exposure.machineId,
                previewId: entry.exposure.previewId,
                exposureId: entry.exposure.exposureId,
            },
        });
    }

    function createExposure(createInput: Readonly<{
        preview: LocalServicePreviewResourceV1;
        requestedMode: LocalServicePublicExposureModeV1;
        requestedTtlMs: number;
        actorId: string;
        sessionAuthorized: boolean;
        dnsTlsValid: boolean;
        rateLimitProfileId: string;
        machineAccessSignal?: AbortSignal;
        audience?: LocalServicePublicExposureAudienceV1;
        landingBaseUrl?: string;
    }>): LocalServicePublicRuntimeCreateResult {
        if (createInput.machineAccessSignal?.aborted) return { ok: false, reasonCode: 'session_not_authorized' };
        const publicBaseUrl = parsePublicBaseUrl(input.publicBaseUrl);
        if (!publicBaseUrl) {
            return { ok: false, reasonCode: "invalid_public_base_url" };
        }

        const decisionNowMs = nowMs();
        let activeExposureCount = 0;
        for (const entry of entries.values()) {
            if (isLocalServicePublicExposureAccessible({ exposure: entry.exposure, nowMs: decisionNowMs })) {
                activeExposureCount += 1;
            }
        }
        const decision = resolveLocalServicePublicExposureDecision({
            policy: input.policy,
            requestedMode: createInput.requestedMode,
            requestedTtlMs: createInput.requestedTtlMs,
            nowMs: decisionNowMs,
            previewEligible: true,
            sessionAuthorized: createInput.sessionAuthorized,
            dnsTlsValid: createInput.dnsTlsValid,
            rateLimitProfileId: createInput.rateLimitProfileId,
            activeExposureCount,
        });
        if (!decision.ok) {
            return decision;
        }
        if (!parsedRuntimePolicy.success) {
            return { ok: false, reasonCode: "invalid_policy" };
        }
        if (!hasRequiredAuditSink()) {
            return { ok: false, reasonCode: "audit_sink_unavailable" };
        }
        // S-5 / INV-1: abuse control is a hard prerequisite, not a conditional one. Without a
        // checker there is no rate limiting at all, so the exposure must not be minted.
        if (!input.checkRateLimit) {
            return { ok: false, reasonCode: "rate_limit_checker_unavailable" };
        }

        const secretToken = decision.mode === "secret_link" ? generateSecretToken() : null;
        const tokenSecret = nonEmptyString(input.tokenSecret);
        if ((secretToken || decision.mode === "people") && !tokenSecret) {
            return { ok: false, reasonCode: "public_token_secret_missing" };
        }

        const exposureId = generateExposureId();
        // S-3: an exposed local service serves untrusted content. Minting it on the API origin
        // would put that content same-origin with the API and with every other exposure and
        // preview on the host. Refuse rather than fall back.
        const exposureOrigin = resolveLocalServiceHostOrigin({
            publicBaseUrl: publicBaseUrl.toString(),
            hostOriginBaseDomain: input.hostOriginBaseDomain,
            resourceId: exposureId,
        });
        if (!exposureOrigin.ok) {
            return { ok: false, reasonCode: "public_origin_unavailable" };
        }
        const issuedAt = decisionNowMs;
        let landingUrl: string | null = null;
        if (decision.mode === "people") {
            const landingBase = parsePublicBaseUrl(createInput.landingBaseUrl);
            if (!landingBase) return { ok: false, reasonCode: "public_origin_unavailable" };
            landingUrl = new URL(formatLocalServicePublicPreviewLandingPathV1(exposureId), landingBase).toString();
        }
        const parsed = LocalServicePublicExposureV1Schema.safeParse({
            exposureId,
            previewId: createInput.preview.previewId,
            sessionId: createInput.preview.sessionId,
            ...(createInput.preview.serviceTarget ? { serviceTarget: createInput.preview.serviceTarget } : {}),
            machineId: createInput.preview.machineId,
            mode: decision.mode,
            ...(decision.mode === "people" ? { audience: createInput.audience } : {}),
            state: "active",
            // A people share's link is the app landing; the preview origin admits only its cookie.
            publicUrl: landingUrl ?? publicExposureUrl({
                exposureOrigin: exposureOrigin.origin,
                exposureId,
                secretToken,
            }),
            issuedAt,
            expiresAt: decision.expiresAt,
            auditEventIds: [],
            rateLimitProfileId: decision.rateLimitProfileId,
        });
        if (!parsed.success) {
            return { ok: false, reasonCode: "invalid_policy" };
        }
        let exposure = parsed.data;
        const auditResult = appendAuditEvent(exposure, {
            exposureId,
            action: "create",
            actorId: createInput.actorId,
        });
        if (!auditResult.ok) {
            return auditResult;
        }
        exposure = auditResult.exposure;

        const entry: ExposureEntry = {
            preview: createInput.preview,
            exposure,
            secretTokenHash: secretToken && tokenSecret ? hashToken(tokenSecret, secretToken) : null,
            exposureOrigin: exposureOrigin.origin,
            admissionTokenHashes: new Set(),
            viewerTokenHashes: new Set(),
            actorId: createInput.actorId,
            connections: new Set(),
        };
        entries.set(exposureId, entry);
        exposureIdByHostname.set(new URL(exposureOrigin.origin).hostname, exposureId);
        publishExposureChange(entry);
        return { ok: true, exposure };
    }

    function resolveExposure(exposureId: string): LocalServicePublicExposureV1 | null {
        return entries.get(exposureId)?.exposure ?? null;
    }

    function resolveExposureByHost(hostname: string): LocalServicePublicExposureV1 | null {
        const exposureId = exposureIdByHostname.get(hostname.toLowerCase().replace(/\.$/u, ''));
        // Keep revoked/expired identities addressable so their owner refuses access.
        return exposureId ? resolveExposure(exposureId) : null;
    }

    function expireExposureIfNeeded(
        entry: ExposureEntry,
        now: number,
    ): Readonly<{ ok: true; entry: ExposureEntry } | { ok: false; reasonCode: "audit_sink_unavailable" }> {
        if (entry.exposure.state !== "active" || now < entry.exposure.expiresAt) {
            return { ok: true, entry };
        }
        return retireExposure(entry, {
            ...entry.exposure,
            state: "expired",
        }, {
            exposureId: entry.exposure.exposureId,
            action: "expire",
        });
    }

    function inaccessibleReason(
        exposure: LocalServicePublicExposureV1,
        now: number,
    ): "revoked" | "rate_limited" | "expired" | null {
        if (isLocalServicePublicExposureAccessible({ exposure, nowMs: now })) {
            return null;
        }
        if (exposure.state === "revoked" || (typeof exposure.revokedAt === "number" && exposure.revokedAt <= now)) {
            return "revoked";
        }
        if (exposure.state === "rate_limited") {
            return "rate_limited";
        }
        return "expired";
    }

    function denyAccess(
        entry: ExposureEntry,
        reasonCode: PublicAccessFailureReason,
    ): LocalServicePublicRuntimeAccessResult {
        const auditResult = appendAuditEventToEntry(entry, {
            exposureId: entry.exposure.exposureId,
            action: "access_denied",
            reasonCode,
        });
        if (!auditResult.ok) return auditResult;
        return { ok: false, reasonCode };
    }

    function resolveCurrentPreviewForAccess(
        entry: ExposureEntry,
    ): Readonly<{ ok: true; preview: LocalServicePreviewResourceV1 } | { ok: false; reasonCode: "preview_not_found" | "preview_mismatch" }> {
        const currentPreview = input.resolvePreview
            ? input.resolvePreview(entry.exposure.previewId)
            : entry.preview;
        if (!currentPreview) {
            return { ok: false, reasonCode: "preview_not_found" };
        }
        if (!previewStillMatchesExposureSnapshot({ current: currentPreview, snapshot: entry.preview })) {
            return { ok: false, reasonCode: "preview_mismatch" };
        }
        return { ok: true, preview: currentPreview };
    }

    /**
     * A Service link's own people: its creator and the Service owner, the people its
     * changes are published to. When current-Service admission admits no one (the
     * Service stopped or ended), they still settle and see the unreachable link.
     */
    function isServiceLinkPerson(exposureId: string, accountId: string): boolean {
        const entry = entries.get(exposureId);
        if (!entry?.preview.serviceTarget) return false;
        const owner = entry.preview.owner;
        return accountId === entry.actorId || (owner.kind === 'user' && owner.id === accountId);
    }

    function validateAccess(validateInput: LocalServicePublicRuntimeAccessInput): LocalServicePublicRuntimeAccessResult {
        let entry = entries.get(validateInput.exposureId);
        if (!entry) {
            return { ok: false, reasonCode: "exposure_not_found" };
        }

        const accessNowMs = nowMs();
        const expiryResult = expireExposureIfNeeded(entry, accessNowMs);
        if (!expiryResult.ok) return expiryResult;
        entry = expiryResult.entry;
        const unavailableReason = inaccessibleReason(entry.exposure, accessNowMs);
        if (unavailableReason) {
            return denyAccess(entry, unavailableReason);
        }

        if (entry.exposure.mode === "people") {
            // Membership was decided once at admission; the cookie carries that decision.
            const tokenSecret = nonEmptyString(input.tokenSecret);
            if (!validateInput.rawToken || !tokenSecret
                || !entry.viewerTokenHashes.has(hashToken(tokenSecret, validateInput.rawToken))) {
                return denyAccess(entry, "admission_required");
            }
        }

        if (entry.exposure.mode === "secret_link") {
            const tokenSecret = nonEmptyString(input.tokenSecret);
            if (!validateInput.rawToken || !tokenSecret || !entry.secretTokenHash) {
                return denyAccess(entry, "public_token_missing");
            }
            if (!hashesMatch(entry.secretTokenHash, hashToken(tokenSecret, validateInput.rawToken))) {
                return denyAccess(entry, "public_token_mismatch");
            }
        }

        const currentPreview = resolveCurrentPreviewForAccess(entry);
        if (!currentPreview.ok) {
            return denyAccess(entry, currentPreview.reasonCode);
        }

        // S-5 / INV-1: no checker means no abuse control, so access fails closed rather than open.
        if (!input.checkRateLimit) {
            return denyAccess(entry, "rate_limit_checker_unavailable");
        }

        let rateLimitAllowed = false;
        try {
            rateLimitAllowed = input.checkRateLimit({
                exposure: entry.exposure,
                clientKey: validateInput.clientKey,
                nowMs: accessNowMs,
            });
        } catch {
            return denyAccess(entry, "rate_limit_checker_unavailable");
        }

        if (!rateLimitAllowed) {
            // S-5: rate limiting is a property of THIS request, not of the exposure. Persisting
            // `state:'rate_limited'` made `isLocalServicePublicExposureAccessible` treat the link
            // as permanently dead, so one visitor bricked it for everyone. Audit and deny; the
            // next request in the next window succeeds.
            const rateLimitAuditResult = appendAuditEventToEntry(entry, {
                exposureId: entry.exposure.exposureId,
                action: "rate_limit",
            });
            if (!rateLimitAuditResult.ok) return rateLimitAuditResult;
            return denyAccess(rateLimitAuditResult.entry, "rate_limited");
        }

        const auditResult = appendAuditEventToEntry(entry, {
            exposureId: entry.exposure.exposureId,
            action: "access",
        });
        if (!auditResult.ok) return auditResult;
        return { ok: true, preview: currentPreview.preview };
    }

    function exchangeAccessToken(exchangeInput: Readonly<{
        exposureId: string;
        rawToken: string | null;
    }>): LocalServicePublicRuntimeExchangeResult {
        let entry = entries.get(exchangeInput.exposureId);
        if (!entry) {
            return { ok: false, reasonCode: "exposure_not_found" };
        }

        const exchangeNowMs = nowMs();
        const expiryResult = expireExposureIfNeeded(entry, exchangeNowMs);
        if (!expiryResult.ok) return expiryResult;
        entry = expiryResult.entry;
        const unavailableReason = inaccessibleReason(entry.exposure, exchangeNowMs);
        if (unavailableReason) {
            return { ok: false, reasonCode: unavailableReason };
        }

        if (entry.exposure.mode === "public") {
            return { ok: false, reasonCode: "exchange_not_supported" };
        }

        const tokenSecret = nonEmptyString(input.tokenSecret);
        if (!exchangeInput.rawToken || !tokenSecret) {
            return { ok: false, reasonCode: "public_token_missing" };
        }
        let cookieToken = exchangeInput.rawToken;
        if (entry.exposure.mode === "people") {
            // One-use: the admission token is consumed and replaced by a viewer-bound cookie token.
            const admissionHash = hashToken(tokenSecret, exchangeInput.rawToken);
            if (!entry.admissionTokenHashes.delete(admissionHash)) {
                return { ok: false, reasonCode: "public_token_mismatch" };
            }
            cookieToken = generateSecretToken();
            entry.viewerTokenHashes.add(hashToken(tokenSecret, cookieToken));
        } else {
            if (!entry.secretTokenHash) return { ok: false, reasonCode: "public_token_missing" };
            if (!hashesMatch(entry.secretTokenHash, hashToken(tokenSecret, exchangeInput.rawToken))) {
                return { ok: false, reasonCode: "public_token_mismatch" };
            }
        }

        const currentPreview = resolveCurrentPreviewForAccess(entry);
        if (!currentPreview.ok) {
            return { ok: false, reasonCode: currentPreview.reasonCode };
        }

        // The public URL is sharing authority until expiry/revocation. The HTTP ingress
        // moves it into its isolated cookie and strips it from application requests.
        return {
            ok: true,
            exposureId: entry.exposure.exposureId,
            rawToken: cookieToken,
            expiresAt: entry.exposure.expiresAt,
        };
    }

    /**
     * The one `people` admission decision: signed-in viewer (the caller authenticated them),
     * in the exposure's audience per the canonical resource-grant membership policy, and the
     * sharer still holds the Service. No Machine admission is asked of the viewer. Later
     * requests check only that the exposure is active and the cookie is one this minted.
     */
    async function admitViewer(admitInput: Readonly<{ exposureId: string; viewerAccountId: string }>): Promise<LocalServicePublicRuntimeAdmissionResult> {
        const initial = entries.get(admitInput.exposureId);
        if (!initial) return { ok: false, reasonCode: "exposure_not_found" };
        const unavailable = (entry: ExposureEntry) => {
            const expiry = expireExposureIfNeeded(entry, nowMs());
            const current = expiry.ok ? expiry.entry : entries.get(entry.exposure.exposureId) ?? entry;
            const reason = inaccessibleReason(current.exposure, nowMs());
            return reason === "rate_limited" ? null : reason;
        };
        const before = unavailable(initial);
        if (before) return { ok: false, reasonCode: before };
        if (initial.exposure.mode !== "people" || !initial.exposure.audience) return { ok: false, reasonCode: "not_people_share" };
        const deps = input.peopleAdmission;
        const tokenSecret = nonEmptyString(input.tokenSecret);
        if (!deps || !tokenSecret) return { ok: false, reasonCode: "service_unavailable" };
        let inAudience = false;
        try {
            inAudience = await deps.isInAudience({ sharerAccountId: initial.actorId, audience: initial.exposure.audience,
                viewerAccountId: admitInput.viewerAccountId });
        } catch { inAudience = false; }
        if (!inAudience) return { ok: false, reasonCode: "not_in_audience" };
        // The share stands on the sharer's current preview: a Session preview's current registration
        // is that fact; a declared Service also re-proves the sharer's Machine and its starter.
        const preview = resolveCurrentPreviewForAccess(initial);
        let holds = preview.ok && !preview.preview.serviceTarget;
        if (preview.ok && preview.preview.serviceTarget) {
            try { holds = await deps.sharerHoldsService({ sharerAccountId: initial.actorId, preview: preview.preview }); }
            catch { holds = false; }
        }
        if (!holds) return { ok: false, reasonCode: "service_unavailable" };
        // The awaits above may have raced a revoke or expiry.
        const entry = entries.get(admitInput.exposureId);
        if (!entry) return { ok: false, reasonCode: "exposure_not_found" };
        const after = unavailable(entry);
        if (after) return { ok: false, reasonCode: after };
        const audit = appendAuditEventToEntry(entry, {
            exposureId: entry.exposure.exposureId, action: "access", actorId: admitInput.viewerAccountId,
        });
        if (!audit.ok) return audit;
        const admissionToken = generateSecretToken();
        audit.entry.admissionTokenHashes.add(hashToken(tokenSecret, admissionToken));
        return {
            ok: true,
            admissionUrl: publicExposureUrl({ exposureOrigin: entry.exposureOrigin, exposureId: entry.exposure.exposureId, secretToken: admissionToken }),
            expiresAt: entry.exposure.expiresAt,
        };
    }

    function revokeExposure(
        exposureId: string,
        revokeInput: Readonly<{ actorId: string }>,
    ): Readonly<{ ok: true } | { ok: false; reasonCode: "exposure_not_found" | "audit_sink_unavailable" }> {
        const entry = entries.get(exposureId);
        if (!entry) {
            return { ok: false, reasonCode: "exposure_not_found" };
        }
        const auditResult = retireExposure(entry, {
            ...entry.exposure,
            state: "revoked",
            revokedAt: nowMs(),
        }, {
            exposureId,
            action: "revoke",
            actorId: revokeInput.actorId,
        });
        if (!auditResult.ok) return auditResult;
        return { ok: true };
    }

    function retainConnection(exposureId: string, close: () => void): () => void {
        const entry = entries.get(exposureId);
        // Admission may have raced an asynchronous authentication/tunnel boundary.
        if (!entry || !isLocalServicePublicExposureAccessible({ exposure: entry.exposure, nowMs: nowMs() })) {
            close();
            return () => {};
        }
        const connection = { close };
        entry.connections.add(connection);
        scheduleConnectionExpiry(exposureId);
        return () => {
            entry.connections.delete(connection);
            if (entry.connections.size === 0) clearConnectionExpiryTimer(exposureId);
        };
    }

    function clearConnectionExpiryTimer(exposureId: string): void {
        const timer = connectionExpiryTimers.get(exposureId);
        if (timer !== undefined) clearTimeout(timer);
        connectionExpiryTimers.delete(exposureId);
    }

    function scheduleConnectionExpiry(exposureId: string): void {
        if (connectionExpiryTimers.has(exposureId)) return;
        const entry = entries.get(exposureId);
        if (!entry || entry.exposure.state !== 'active' || entry.connections.size === 0) return;
        const remaining = entry.exposure.expiresAt - nowMs();
        if (remaining <= 0) {
            expireExposureIfNeeded(entry, nowMs());
            return;
        }
        const timer = setTimeout(() => {
            connectionExpiryTimers.delete(exposureId);
            // Re-read the owner entry: audit updates replace its snapshot while streams live.
            scheduleConnectionExpiry(exposureId);
        }, Math.min(remaining, 2_147_483_647)); // Node's timer range is not an exposure TTL limit.
        timer.unref();
        connectionExpiryTimers.set(exposureId, timer);
    }

    function retireMachineAccess({ machineId, accountId }: Readonly<{ machineId: string; accountId: string }>): void {
        for (const entry of entries.values()) {
            if (!entry.preview.serviceTarget || entry.exposure.machineId !== machineId) continue;
            if (entry.actorId === accountId || entry.preview.owner.id === accountId) {
                // Disclosure retirement cannot depend on the durable audit sink being available.
                retireExposure(entry, { ...entry.exposure, state: 'revoked', revokedAt: nowMs() }, {
                    exposureId: entry.exposure.exposureId, action: 'revoke', actorId: accountId,
                });
            }
        }
    }

    function entryMatchesStatusRequest(
        entry: ExposureEntry,
        request: DaemonLocalServicePublicPreviewStatusRequestV1,
    ): boolean {
        return entry.exposure.machineId === request.machineId
            && (!request.sessionId || entry.exposure.sessionId === request.sessionId)
            && (!request.serviceTarget || isDeepStrictEqual(entry.exposure.serviceTarget, request.serviceTarget))
            && (!request.previewId || entry.exposure.previewId === request.previewId)
            && (!request.exposureId || entry.exposure.exposureId === request.exposureId);
    }

    function getSnapshot(
        rawRequest: DaemonLocalServicePublicPreviewStatusRequestV1,
    ): LocalServicePublicPreviewSnapshotV1 {
        const request = DaemonLocalServicePublicPreviewStatusRequestV1Schema.parse(rawRequest);
        const generatedAt = nowMs();
        const diagnostics: LocalServicePreviewDiagnosticV1[] = [];
        const exposures: LocalServicePublicExposureV1[] = [];

        for (const entry of entries.values()) {
            if (!entryMatchesStatusRequest(entry, request)) continue;
            const expiryResult = expireExposureIfNeeded(entry, generatedAt);
            const current = expiryResult.ok ? expiryResult.entry : entries.get(entry.exposure.exposureId)!;
            exposures.push(current.exposure);
            if (!current.withdrawalAuditFailed) continue;
            diagnostics.push({
                v: 1,
                code: "public_policy_denied",
                severity: "error",
                scope: "publicPreview",
                previewId: entry.exposure.previewId,
                publicExposureId: entry.exposure.exposureId,
                emittedAtMs: generatedAt,
                details: {
                    reasonCode: "audit_sink_unavailable",
                },
            });
        }

        exposures.sort((left, right) => (
            left.issuedAt - right.issuedAt || left.exposureId.localeCompare(right.exposureId)
        ));

        return LocalServicePublicPreviewSnapshotV1Schema.parse({
            v: 1,
            machineId: request.machineId,
            ...(request.sessionId ? { sessionId: request.sessionId } : {}),
            ...(request.previewId ? { previewId: request.previewId } : {}),
            generatedAt,
            refreshState: diagnostics.length > 0 ? "error" : "idle",
            policy: snapshotPolicy,
            exposures,
            diagnostics,
        });
    }

    return {
        createExposure,
        admitViewer,
        resolveExposure,
        resolveExposureByHost,
        isServiceLinkPerson,
        retainConnection,
        retireMachineAccess,
        validateAccess,
        exchangeAccessToken,
        revokeExposure,
        getSnapshot,
    };
}
