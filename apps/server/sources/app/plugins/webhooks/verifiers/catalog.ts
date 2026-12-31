import { GithubWebhookPayloadError, normalizeGithubWebhookDelivery } from '@happier-dev/plugins-scm-github';
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readTelegramWebhookRouting } from '@happier-dev/plugins-channel-telegram/hosted';
import { DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1, type PluginWebhookSignedVerifierKindV1, type PluginWebhookVerifierV1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { computePluginWebhookPairingCodeDigestV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { z } from 'zod';
import { slackProviderInstallationIdV1 } from "../routingKind";

export type { PluginWebhookSignedVerifierKindV1 };

export type PluginWebhookStreamingSignatureVerifierV1 = Readonly<{
    update(chunk: Uint8Array): void;
    verify(signatureHeader: unknown): boolean;
}>;

export type PluginWebhookVerificationEvidenceKindV1 = 'signed' | 'shared-token' | 'none';

type SignatureRequest = Readonly<{ headers: Readonly<Record<string, unknown>>; now: Date }>;

export type VerifiedPluginWebhookSenderV1 =
    | (Readonly<{ kind: 'telegramSenderAllowListV1'; pairingCodeDigest?: string }>
        & Omit<NonNullable<ReturnType<typeof readTelegramWebhookRouting>>['sender'], 'pairingCode'>)
    | Readonly<{ kind: 'slackSenderAllowListV1' | 'discordSenderAllowListV1' | 'emailSenderAllowListV1' | 'linearActorAllowListV1'; senderId: string }>;
export type VerifiedWebhookBody =
    | Readonly<{
        providerDeliveryId: string;
        signedAt?: number;
        installation?: VerifiedBodyInstallationV1;
        sender?: VerifiedPluginWebhookSenderV1;
        telegramStatusNoticeChatId?: string;
    }>
    | Readonly<{ challenge: string }>;

export type VerifiedBodyInstallationV1 = Readonly<{
    installationId: string;
    uninstallOccurredAt?: Date;
}>;

/**
 * One signed verifier kind: the provider headers the ingress owner reads and
 * the streaming raw-body signature check. Header names are lowercase, as
 * Fastify presents them.
 */
export type VerifiedPluginWebhookEventV1 = Readonly<{
    kind: string;
    facts: Readonly<Record<string, unknown>>;
}>;

export type PluginWebhookSignedVerifierV1 = Readonly<{
    kind: PluginWebhookSignedVerifierKindV1;
    signatureHeader: string;
    evidence: Readonly<{
        kind: 'signed';
        signedIdHeader?: string;
        signedTimeHeader?: string;
        bodySuppliesSignedId?: true;
    }> | Readonly<{ kind: 'shared-token' }>;
    eventHeader?: "x-github-event" | "sentry-hook-resource" | "x-gitlab-event" | "x-event-key" | "linear-event";
    validateProviderSigningSecret?(secret: string): boolean;
    createVerifier(secret: string, request?: SignatureRequest): PluginWebhookStreamingSignatureVerifierV1;
}> & Readonly<{
    deliveryIdHeader?: string;
    readVerifiedBody?(rawBody: Uint8Array, now: Date): VerifiedWebhookBody | null;
    /** The event time inside a signed body whose provider sends no signed time header. */
    readSignedAt?(rawBody: Uint8Array): number | undefined;
    projectEvent?(rawBody: Uint8Array, occurrenceId: string, receivedAtMs: number): VerifiedPluginWebhookEventV1 | null;
}>;

/** From here on a pairing code is only its fingerprint. */
function projectTelegramSender(
    { pairingCode, ...sender }: NonNullable<ReturnType<typeof readTelegramWebhookRouting>>['sender'],
): VerifiedPluginWebhookSenderV1 {
    return { kind: 'telegramSenderAllowListV1', ...sender,
        ...(pairingCode ? { pairingCodeDigest: computePluginWebhookPairingCodeDigestV1(pairingCode) } : {}) };
}

const UTF8_FATAL_DECODER = new TextDecoder("utf-8", { fatal: true });
const ZERO_SHA256_DIGEST = Buffer.alloc(32);

/**
 * HMAC-SHA256 over the exact raw body, compared in constant time against the
 * hex digest captured by `signaturePattern`. A missing or malformed header is
 * compared against zero bytes so every refusal does the same work.
 */
export function createHmacSha256HexSignatureVerifierV1(
    secret: string,
    signaturePattern: RegExp,
): PluginWebhookStreamingSignatureVerifierV1 {
    const hmac = createHmac("sha256", secret);
    let finalized = false;
    return {
        update(chunk) {
            if (finalized) throw new Error("Webhook signature verifier has already been finalized");
            hmac.update(chunk);
        },
        verify(signatureHeader) {
            if (finalized) return false;
            finalized = true;
            const expected = hmac.digest();
            const match = typeof signatureHeader === "string" ? signaturePattern.exec(signatureHeader) : null;
            const supplied = match
                ? Buffer.from(match[1]!, "hex")
                : expected.byteLength === ZERO_SHA256_DIGEST.byteLength
                    ? ZERO_SHA256_DIGEST
                    : Buffer.alloc(expected.byteLength);
            return timingSafeEqual(expected, supplied) && match !== null;
        },
    };
}

const PREFIXED_SHA256_SIGNATURE_PATTERN = /^sha256=([0-9a-f]{64})$/u;
// Sentry-Hook-Signature is the bare lowercase hex digest keyed by the
// integration Client Secret (docs.sentry.io integration-platform webhooks).
const SENTRY_SHA256_SIGNATURE_PATTERN = /^([0-9a-f]{64})$/u;
const SLACK_SIGNATURE_PATTERN = /^v0=([0-9a-f]{64})$/u;
const STANDARD_WEBHOOK_V1_SIGNATURE_PATTERN = /^v1,([A-Za-z0-9+/]{43}=)$/u;
const DIGITS_ONLY_PATTERN = /^[0-9]+$/u;
const HEADER_CONTROL_CHAR_PATTERN = /[\r\n\0]/u;
const WHSEC_REQUIRED_PATTERN = /^whsec_([A-Za-z0-9+/]+={0,2})$/u;
const WHSEC_OPTIONAL_PATTERN = /^(?:whsec_)?([A-Za-z0-9+/]+={0,2})$/u;
const TRAILING_EQUALS_PATTERN = /=+$/u;

/** Fixed-size digests avoid a length-dependent token comparison. */
function createStaticTokenVerifierV1(secret: string): PluginWebhookStreamingSignatureVerifierV1 {
    const expected = createHash('sha256').update(secret, 'utf8').digest();
    let finalized = false;
    return {
        update() {
            if (finalized) throw new Error('Webhook signature verifier has already been finalized');
        },
        verify(header) {
            if (finalized) return false;
            finalized = true;
            const valid = typeof header === 'string' && header.length > 0 && !HEADER_CONTROL_CHAR_PATTERN.test(header);
            const supplied = createHash('sha256').update(valid ? header : '', 'utf8').digest();
            return timingSafeEqual(expected, supplied) && valid && secret.length > 0;
        },
    };
}

function parseVerifiedJson(rawBody: Uint8Array): unknown {
    try {
        return JSON.parse(UTF8_FATAL_DECODER.decode(rawBody));
    } catch {
        return null;
    }
}

const LINEAR_VERIFIED_BODY = z.object({
    type: z.enum(['Issue', 'Comment']),
    actor: z.object({ type: z.literal('user'), id: z.uuid() }),
    webhookTimestamp: z.number(),
});

/** Only a push carries `pushed_at` as a number: the time of that push in seconds. Other events carry the last push as text. */
const GITHUB_PUSH_TIME = z.object({ repository: z.object({ pushed_at: z.number().int().nonnegative() }) });

const SLACK_VERIFIED_BODY = z.discriminatedUnion('type', [
    z.object({ type: z.literal('url_verification'), challenge: z.string().min(1) }),
    z.object({
        type: z.literal('event_callback'),
        event_id: z.string().min(1),
        team_id: z.string().regex(/^T[A-Z0-9]+$/u),
        api_app_id: z.string().regex(/^A[A-Z0-9]+$/u),
        event_time: z.number().optional(),
        event: z.object({
            type: z.enum(['message', 'app_mention', 'app_uninstalled']),
            user: z.string().optional(),
            bot_id: z.string().optional(),
            subtype: z.string().optional(),
        }),
    }),
]);

const INBOUND_EMAIL_BODY = z.object({
    type: z.literal('email.received'),
    data: z.object({
        message_id: z.string().min(1),
        from: z.string().trim().min(1).optional(),
    }),
});

export const STANDARD_WEBHOOKS_TIMESTAMP_WINDOW_SECONDS_V1 = 300;

function readSignedTimestamp(
    request: SignatureRequest | undefined,
    header: string,
    maxClockSkewSeconds = STANDARD_WEBHOOKS_TIMESTAMP_WINDOW_SECONDS_V1,
): string | null {
    const timestamp = request?.headers[header];
    // Slack, Resend/Svix, and Standard Webhooks specify a five-minute replay window.
    return request && typeof timestamp === 'string' && DIGITS_ONLY_PATTERN.test(timestamp)
        && Math.abs(Math.floor(request.now.getTime() / 1_000) - Number(timestamp)) <= maxClockSkewSeconds
        ? timestamp : null;
}

function readUnboundedIntegerTimestamp(request: SignatureRequest | undefined, header: string): string | null {
    const timestamp = request?.headers[header];
    return typeof timestamp === 'string' && DIGITS_ONLY_PATTERN.test(timestamp) ? timestamp : null;
}

function createSlackVerifier(secret: string, request?: SignatureRequest): PluginWebhookStreamingSignatureVerifierV1 {
    const timestamp = readSignedTimestamp(request, slackTimestampHeader);
    const verifier = createHmacSha256HexSignatureVerifierV1(secret, SLACK_SIGNATURE_PATTERN);
    verifier.update(Buffer.from(`v0:${timestamp}:`));
    return { update: verifier.update, verify: (signature) => timestamp !== null && verifier.verify(signature) };
}

/**
 * Canonical `whsec_` base64 key decoder shared by Standard Webhooks (`standard_webhooks_v1`),
 * Resend/Svix (`inbound_email_webhook_v1`), and Polar billing webhooks.
 */
export function decodeStandardWebhookSigningKeyV1(
    secret: string,
    options?: Readonly<{ requirePrefix?: boolean }>,
): Buffer | null {
    const requirePrefix = options?.requirePrefix ?? true;
    const encodedKey = requirePrefix
        ? WHSEC_REQUIRED_PATTERN.exec(secret)?.[1]
        : WHSEC_OPTIONAL_PATTERN.exec(secret)?.[1];
    if (!encodedKey) return null;
    const key = Buffer.from(encodedKey, 'base64');
    return key.length > 0 && key.toString('base64').replace(TRAILING_EQUALS_PATTERN, '') === encodedKey.replace(TRAILING_EQUALS_PATTERN, '') ? key : null;
}

/**
 * Canonical Standard Webhooks HMAC-SHA256 streaming verifier over
 * `{id}.{timestamp}.{rawBody}` keyed by a `whsec_` base64 secret, matching any
 * space-separated `v1,<base64>` signature in constant time.
 */
export function createStandardWebhooksHmacVerifierV1(params: Readonly<{
    secret: string;
    request?: SignatureRequest;
    idHeader: string;
    timestampHeader: string;
    requirePrefix?: boolean;
    enforceTimestampWindow?: boolean;
    maxClockSkewSeconds?: number;
}>): PluginWebhookStreamingSignatureVerifierV1 {
    const timestamp = params.enforceTimestampWindow === false
        ? readUnboundedIntegerTimestamp(params.request, params.timestampHeader)
        : readSignedTimestamp(params.request, params.timestampHeader, params.maxClockSkewSeconds);
    const id = params.request?.headers[params.idHeader];
    const key = decodeStandardWebhookSigningKeyV1(params.secret, { requirePrefix: params.requirePrefix ?? true });
    if (!timestamp || typeof id !== 'string' || id.length === 0 || !key) {
        return { update() {}, verify: () => false };
    }
    const hmac = createHmac('sha256', key).update(`${id}.${timestamp}.`);
    let finalized = false;
    return {
        update(chunk) {
            if (finalized) throw new Error('Webhook signature verifier has already been finalized');
            hmac.update(chunk);
        },
        verify(signatureHeader) {
            if (finalized) return false;
            finalized = true;
            const expected = hmac.digest();
            if (typeof signatureHeader !== 'string') return false;
            return signatureHeader.split(' ').some((part) => {
                const signature = STANDARD_WEBHOOK_V1_SIGNATURE_PATTERN.exec(part);
                return signature !== null && timingSafeEqual(expected, Buffer.from(signature[1]!, 'base64'));
            });
        },
    };
}

/** Signs what `createStandardWebhooksHmacVerifierV1` checks, for the deliveries Happier sends itself. */
export function signStandardWebhookV1(input: Readonly<{ secret: string; id: string; timestamp: string; body: string }>): string {
    const key = decodeStandardWebhookSigningKeyV1(input.secret);
    if (!key) throw new Error('A webhook signing secret must be whsec_ followed by base64');
    return `v1,${createHmac('sha256', key).update(`${input.id}.${input.timestamp}.${input.body}`).digest('base64')}`;
}

/** Resend signs the Svix message id, timestamp, and exact raw request bytes. */
function createInboundEmailVerifier(secret: string, request?: SignatureRequest): PluginWebhookStreamingSignatureVerifierV1 {
    return createStandardWebhooksHmacVerifierV1({
        secret,
        request,
        ...svixHeaders,
    });
}

/** The mail service attests that it received an email, not who sent it. Such a delivery waits for a computer that is on. */
export const PLUGIN_WEBHOOK_UNPROVEN_SENDER_VERIFIER_KIND_V1 = 'inbound_email_webhook_v1' satisfies PluginWebhookSignedVerifierKindV1;

export function usesProviderWebhookSigningSecretV1(verifierKind: string): boolean {
    return readPluginWebhookSignedVerifierV1(verifierKind)?.validateProviderSigningSecret !== undefined;
}

const slackTimestampHeader = 'x-slack-request-timestamp';
const svixHeaders = { idHeader: 'svix-id', timestampHeader: 'svix-timestamp' };
const standardHeaders = { idHeader: 'webhook-id', timestampHeader: 'webhook-timestamp' };

const SIGNED_VERIFIERS_V1: Readonly<Record<PluginWebhookSignedVerifierKindV1, PluginWebhookSignedVerifierV1>> = {
    github_hmac_sha256_v1: {
        kind: "github_hmac_sha256_v1",
        evidence: { kind: 'signed' },
        signatureHeader: "x-hub-signature-256",
        deliveryIdHeader: "x-github-delivery",
        eventHeader: "x-github-event",
        readSignedAt(rawBody) {
            const pushedAt = GITHUB_PUSH_TIME.safeParse(parseVerifiedJson(rawBody)).data?.repository.pushed_at;
            return pushedAt === undefined ? undefined : pushedAt * 1000;
        },
        projectEvent(rawBody, occurrenceId, receivedAtMs) {
            try {
                const event = normalizeGithubWebhookDelivery({
                    rawBody, providerDeliveryId: occurrenceId, receivedAtMs, consumesIssueComments: false,
                });
                return { kind: event.eventType, facts: event.automationEvent?.payload ?? {} };
            } catch (error) {
                if (error instanceof GithubWebhookPayloadError) return null;
                throw error;
            }
        },
        createVerifier: (secret) => createHmacSha256HexSignatureVerifierV1(secret, PREFIXED_SHA256_SIGNATURE_PATTERN),
    },
    sentry_hmac_sha256_v1: {
        kind: "sentry_hmac_sha256_v1",
        evidence: { kind: 'signed' },
        signatureHeader: "sentry-hook-signature",
        deliveryIdHeader: "request-id",
        eventHeader: "sentry-hook-resource",
        validateProviderSigningSecret: (secret) => /^[!-~]+$/.test(secret),
        createVerifier: (secret) => createHmacSha256HexSignatureVerifierV1(secret, SENTRY_SHA256_SIGNATURE_PATTERN),
    },
    linear_hmac_sha256_v1: {
        kind: 'linear_hmac_sha256_v1',
        evidence: { kind: 'signed' },
        signatureHeader: 'linear-signature',
        deliveryIdHeader: 'linear-delivery',
        eventHeader: 'linear-event',
        createVerifier: (secret) => createHmacSha256HexSignatureVerifierV1(secret, SENTRY_SHA256_SIGNATURE_PATTERN),
        readVerifiedBody(rawBody, now) {
            const parsed = LINEAR_VERIFIED_BODY.safeParse(parseVerifiedJson(rawBody));
            if (!parsed.success || !Number.isSafeInteger(parsed.data.webhookTimestamp)
                || Math.abs(now.getTime() - parsed.data.webhookTimestamp) > 60_000) return null;
            return { providerDeliveryId: createHash('sha256').update(rawBody).digest('hex'), signedAt: parsed.data.webhookTimestamp,
                sender: { kind: 'linearActorAllowListV1', senderId: parsed.data.actor.id } };
        },
    },
    gitlab_token_v1: {
        kind: 'gitlab_token_v1',
        evidence: { kind: 'shared-token' },
        signatureHeader: 'x-gitlab-token',
        deliveryIdHeader: 'x-gitlab-webhook-uuid',
        eventHeader: 'x-gitlab-event',
        createVerifier: createStaticTokenVerifierV1,
    },
    telegram_secret_token_v1: {
        kind: 'telegram_secret_token_v1',
        evidence: { kind: 'shared-token' },
        signatureHeader: 'x-telegram-bot-api-secret-token',
        readVerifiedBody(rawBody) {
            const update = parseVerifiedJson(rawBody);
            if (typeof update !== 'object' || update === null || !('update_id' in update)) return null;
            const id = update.update_id;
            if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0) return null;
            const routing = readTelegramWebhookRouting(update);
            return {
                providerDeliveryId: String(id),
                ...(routing ? { sender: projectTelegramSender(routing.sender) } : {}),
                ...(routing?.statusNoticeChatId ? { telegramStatusNoticeChatId: routing.statusNoticeChatId } : {}),
            };
        },
        createVerifier: createStaticTokenVerifierV1,
    },
    slack_events_hmac_v1: {
        kind: 'slack_events_hmac_v1',
        evidence: { kind: 'signed', signedTimeHeader: slackTimestampHeader, bodySuppliesSignedId: true },
        signatureHeader: 'x-slack-signature',
        createVerifier: createSlackVerifier,
        readVerifiedBody(rawBody) {
            const parsed = SLACK_VERIFIED_BODY.safeParse(parseVerifiedJson(rawBody));
            if (!parsed.success) return null;
            const body = parsed.data;
            if (body.type === 'url_verification') return { challenge: body.challenge };
            const providerDeliveryId = body.event_id;
            const installationId = slackProviderInstallationIdV1(body.team_id, body.api_app_id);
            const event = body.event;
            if (event.type !== 'app_uninstalled') {
                const senderId = event.bot_id === undefined && event.subtype !== 'bot_message' ? event.user : undefined;
                return { providerDeliveryId, installation: { installationId },
                    ...(senderId ? { sender: { kind: 'slackSenderAllowListV1', senderId } } : {}) };
            }
            if (body.event_time === undefined || !Number.isSafeInteger(body.event_time)) return null;
            const uninstallOccurredAt = new Date(body.event_time * 1000);
            if (!Number.isFinite(uninstallOccurredAt.getTime())) return null;
            return { providerDeliveryId, installation: { installationId, uninstallOccurredAt } };
        },
    },
    inbound_email_webhook_v1: {
        kind: 'inbound_email_webhook_v1',
        evidence: { kind: 'signed', signedIdHeader: svixHeaders.idHeader, signedTimeHeader: svixHeaders.timestampHeader },
        signatureHeader: 'svix-signature',
        validateProviderSigningSecret: (secret) => decodeStandardWebhookSigningKeyV1(secret, { requirePrefix: true }) !== null,
        createVerifier: createInboundEmailVerifier,
        readVerifiedBody(rawBody) {
            const parsed = INBOUND_EMAIL_BODY.safeParse(parseVerifiedJson(rawBody));
            if (!parsed.success) return null;
            const { message_id, from } = parsed.data.data;
            // Resend attests receipt. The daemon still checks mailbox and sender authentication before starting an Automation.
            // Hash Message-ID so address syntax does not escape into delivery metadata.
            return {
                providerDeliveryId: createHash('sha256').update(message_id).digest('hex'),
                ...(from ? { sender: { kind: 'emailSenderAllowListV1', senderId: from } } : {}),
            };
        },
    },
    bitbucket_hmac_sha256_v1: {
        kind: 'bitbucket_hmac_sha256_v1',
        evidence: { kind: 'signed' },
        signatureHeader: 'x-hub-signature',
        deliveryIdHeader: 'x-request-uuid',
        eventHeader: 'x-event-key',
        createVerifier: (secret) => createHmacSha256HexSignatureVerifierV1(secret, PREFIXED_SHA256_SIGNATURE_PATTERN),
    },
    standard_webhooks_v1: {
        kind: 'standard_webhooks_v1',
        evidence: { kind: 'signed', signedIdHeader: standardHeaders.idHeader, signedTimeHeader: standardHeaders.timestampHeader },
        signatureHeader: 'webhook-signature',
        deliveryIdHeader: standardHeaders.idHeader,
        createVerifier: (secret, request) => createStandardWebhooksHmacVerifierV1({
            secret,
            request,
            ...standardHeaders,
        }),
    },
};

export function isPluginWebhookSignedVerifierKindV1(kind: string): kind is PluginWebhookSignedVerifierKindV1 {
    return Object.hasOwn(SIGNED_VERIFIERS_V1, kind);
}

export function isPluginWebhookRouteVerifierKindV1(kind: string): kind is PluginWebhookVerifierV1['kind'] {
    return kind === 'capabilityUrl_v1' || kind === DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1
        || isPluginWebhookSignedVerifierKindV1(kind);
}

/** Sole lookup for signed verifier kinds; capability URLs and unknown kinds have none. */
export function readPluginWebhookSignedVerifierV1(kind: string): PluginWebhookSignedVerifierV1 | null {
    return isPluginWebhookSignedVerifierKindV1(kind) ? SIGNED_VERIFIERS_V1[kind] : null;
}

export function readPluginWebhookVerificationEvidenceKindV1(kind: PluginWebhookVerifierV1['kind']): PluginWebhookVerificationEvidenceKindV1 {
    return readPluginWebhookSignedVerifierV1(kind)?.evidence.kind ?? 'none';
}

/** The request boundary forwards only the headers read by the body signature check. */
export function readPluginWebhookSignatureHeadersV1(verifier: PluginWebhookSignedVerifierV1, headers: SignatureRequest['headers']) {
    const evidence = verifier.evidence;
    const names = evidence.kind === 'signed'
        ? [verifier.signatureHeader, evidence.signedIdHeader, evidence.signedTimeHeader]
        : [verifier.signatureHeader];
    return Object.fromEntries(names.flatMap(name => {
        if (!name) return [];
        const value = headers[name];
        return typeof value === 'string' ? [[name, value]] : [];
    }));
}

export function verifyPluginWebhookEvidenceV1(
    verifier: PluginWebhookSignedVerifierV1, secret: string, rawBody: Uint8Array, request: SignatureRequest,
): Readonly<{ occurrenceId: string; signedAt?: number }> | null {
    const { evidence } = verifier;
    if (evidence.kind !== 'signed') return null;
    const candidate = verifier.createVerifier(secret, request);
    candidate.update(rawBody);
    if (!candidate.verify(request.headers[verifier.signatureHeader])) return null;
    const body = verifier.readVerifiedBody?.(rawBody, request.now) ?? null;
    if (verifier.readVerifiedBody && body === null) return null;
    const id = evidence.signedIdHeader
        ? request.headers[evidence.signedIdHeader]
        : evidence.bodySuppliesSignedId && body && 'providerDeliveryId' in body ? body.providerDeliveryId : undefined;
    const signedTimeHeader = evidence.signedTimeHeader;
    const signedAt = signedTimeHeader
        ? Number(request.headers[signedTimeHeader]) * 1000
        : body && 'signedAt' in body ? body.signedAt : verifier.readSignedAt?.(rawBody);
    if (id !== undefined && (typeof id !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/u.test(id))) return null;
    const occurrenceId = id ?? createHash('sha256').update(rawBody).digest('hex');
    return { occurrenceId, ...(signedAt === undefined ? {} : { signedAt }) };
}
