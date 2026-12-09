import { createHmac } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({
    canonicalCalls: 0,
    zodObjectCalls: 0,
}));

vi.mock("zod", async (importOriginal) => {
    const actual = await importOriginal<typeof import("zod")>();
    const wrappedZ = {
        ...actual.z,
        object: (...args: Parameters<typeof actual.z.object>) => {
            spies.zodObjectCalls += 1;
            return actual.z.object(...args);
        },
    };
    return {
        ...actual,
        z: wrappedZ,
    };
});

vi.mock("@happier-dev/protocol/crypto/canonicalJson", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@happier-dev/protocol/crypto/canonicalJson")>();
    return {
        ...actual,
        createCanonicalJsonSigningInput: (value: unknown) => {
            spies.canonicalCalls += 1;
            return actual.createCanonicalJsonSigningInput(value);
        },
    };
});

import {
    createHmacSha256HexSignatureVerifierV1,
    readPluginWebhookSignedVerifierV1,
} from "./catalog";
import {
    parseAccountChangeRowsDelivery,
    parseCredentialQualifiedSessionDelivery,
} from "@/app/events/socketRoomEmitter";
import { groupEncryptedDefinitionsForAdmission } from "@/app/automations/automationEventAdmissionService";

describe("W30-A Server Webhook Verifiers, Realtime Socket Emitter & Encrypted Event Grouping Cost Contracts", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        spies.canonicalCalls = 0;
        spies.zodObjectCalls = 0;
    });

    it("parses 50 Linear/Slack/Telegram/Email webhook bodies with 0 TextDecoder and 0 per-call Zod schema allocations", () => {
        const linearVerifier = readPluginWebhookSignedVerifierV1("linear_hmac_sha256_v1")!;
        const slackVerifier = readPluginWebhookSignedVerifierV1("slack_events_hmac_v1")!;
        const emailVerifier = readPluginWebhookSignedVerifierV1("inbound_email_webhook_v1")!;
        const telegramVerifier = readPluginWebhookSignedVerifierV1("telegram_secret_token_v1")!;

        const now = new Date("2026-12-08T12:00:00.000Z");
        const linearBody = Buffer.from(JSON.stringify({
            type: "Issue",
            actor: { type: "user", id: "550e8400-e29b-41d4-a716-446655440000" },
            webhookTimestamp: now.getTime(),
        }), "utf8");
        const slackBody = Buffer.from(JSON.stringify({
            type: "event_callback",
            event_id: "Ev123",
            team_id: "T123ABC",
            api_app_id: "A123ABC",
            event: { type: "message", user: "U123" },
        }), "utf8");
        const emailBody = Buffer.from(JSON.stringify({
            type: "email.received",
            data: { message_id: "<msg-1@example.com>", from: "alice@example.com" },
        }), "utf8");
        const telegramBody = Buffer.from(JSON.stringify({ update_id: 42 }), "utf8");

        const OriginalTextDecoder = globalThis.TextDecoder;
        let textDecoderAllocs = 0;
        class CountingTextDecoder extends OriginalTextDecoder {
            constructor(...args: ConstructorParameters<typeof TextDecoder>) {
                super(...args);
                textDecoderAllocs += 1;
            }
        }
        vi.stubGlobal("TextDecoder", CountingTextDecoder as unknown as typeof TextDecoder);

        spies.zodObjectCalls = 0;

        try {
            for (let i = 0; i < 50; i += 1) {
                expect(linearVerifier.readVerifiedBody?.(linearBody, now)).toMatchObject({
                    sender: { kind: "linearActorAllowListV1", senderId: "550e8400-e29b-41d4-a716-446655440000" },
                });
                expect(slackVerifier.readVerifiedBody?.(slackBody, now)).toMatchObject({
                    providerDeliveryId: "Ev123",
                });
                expect(emailVerifier.readVerifiedBody?.(emailBody, now)).toMatchObject({
                    sender: { kind: "emailSenderAllowListV1", senderId: "alice@example.com" },
                });
                expect(telegramVerifier.readVerifiedBody?.(telegramBody, now)).toMatchObject({
                    providerDeliveryId: "42",
                });
            }
        } finally {
            vi.stubGlobal("TextDecoder", OriginalTextDecoder);
        }

        expect(textDecoderAllocs).toBe(0);
        expect(spies.zodObjectCalls).toBe(0);
    });

    it("verifies malformed HMAC headers in constant time with 0 Buffer.alloc allocations", () => {
        const pattern = /^sha256=([0-9a-f]{64})$/u;
        const secret = "wh_secret_test";
        const body = Buffer.from("hello-webhook", "utf8");
        const validSig = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

        const allocSpy = vi.spyOn(Buffer, "alloc");
        for (let i = 0; i < 50; i += 1) {
            const bad = createHmacSha256HexSignatureVerifierV1(secret, pattern);
            bad.update(body);
            expect(bad.verify("malformed-header")).toBe(false);
        }
        expect(allocSpy).toHaveBeenCalledTimes(0);

        const good = createHmacSha256HexSignatureVerifierV1(secret, pattern);
        good.update(body);
        expect(good.verify(validSig)).toBe(true);
    });

    it("parses cross-node account-change and session deliveries with 0 Object.keys/entries/values allocations per row", () => {
        const rows = Array.from({ length: 20 }, (_, idx) => ({
            cursor: 100 + idx,
            kind: "automation",
            entityId: `ent-${idx}`,
            changedAt: 1_700_000_000_000 + idx,
            hint: null,
        }));
        const rawAccountChange = {
            v: 1,
            accountId: "acc-1",
            fromCursor: 100,
            toCursor: 119,
            rows,
            payload: {
                id: "upd-1",
                seq: 119,
                createdAt: 1_700_000_000_100,
                body: { t: "account-change", cursor: 119 },
            },
            recipientFilter: { type: "account-stored-content-v3", machineId: "mach-1" },
        };
        const rawSessionDelivery = {
            v: 1,
            accountId: "acc-1",
            sessionId: "sess-1",
            eventName: "update",
            payload: { id: "ev-1" },
        };

        const keysSpy = vi.spyOn(Object, "keys");
        const entriesSpy = vi.spyOn(Object, "entries");
        const valuesSpy = vi.spyOn(Object, "values");

        for (let i = 0; i < 50; i += 1) {
            const parsedChange = parseAccountChangeRowsDelivery(rawAccountChange);
            expect(parsedChange?.rows?.length).toBe(20);
            const parsedSession = parseCredentialQualifiedSessionDelivery(rawSessionDelivery);
            expect(parsedSession?.sessionId).toBe("sess-1");
        }

        expect(keysSpy).toHaveBeenCalledTimes(0);
        expect(entriesSpy).toHaveBeenCalledTimes(0);
        expect(valuesSpy).toHaveBeenCalledTimes(0);

        // Behavioral preservation: strips `rows` from payload.body when present, rejects unknown keys
        const withBodyRows = parseAccountChangeRowsDelivery({
            ...rawAccountChange,
            payload: {
                ...rawAccountChange.payload,
                body: { t: "account-change", cursor: 119, rows: ["secret"] },
            },
        });
        expect(withBodyRows).not.toBeNull();
        expect("rows" in (withBodyRows!.payload.body as Record<string, unknown>)).toBe(false);
        expect(parseAccountChangeRowsDelivery({
            ...rawAccountChange,
            rows: [{ ...rows[0], unexpected: true }],
        })).toBeNull();
        expect(parseCredentialQualifiedSessionDelivery({
            ...rawSessionDelivery,
            extra: 1,
        })).toBeNull();
    });

    it("skips canonical JSON serialization for unique encrypted event definitions in groupEncryptedDefinitionsForAdmission", () => {
        const definitions = Array.from({ length: 40 }, (_, idx) => ({
            automationId: `auto-${idx}`,
            triggerId: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
            triggerRevision: 1,
            sourceSelectorId: `11111111-1111-4111-8111-${String(idx + 1).padStart(12, "0")}`,
            sourceContractVersion: 1,
            observationTransport: "durablePush" as const,
            occurrenceKey: `occ-${idx}`,
            occurredAt: 1_700_000_000_000 + idx,
            occurrenceEvidenceEqualityTag: `tag-${idx}`,
            triggerEvidenceEnvelope: { t: "encrypted" as const, c: `cipher-${idx}` },
            outcome: { kind: "matched" as const },
        }));

        spies.canonicalCalls = 0;
        const grouped = groupEncryptedDefinitionsForAdmission(definitions as never);
        expect(grouped.groups).toHaveLength(40);
        expect(grouped.conflicting).toHaveLength(0);
        expect(spies.canonicalCalls).toBe(0);

        // Duplicate identical pair: serializes once for representative + once for 2nd index (= 2, not 3)
        spies.canonicalCalls = 0;
        const dupGrouped = groupEncryptedDefinitionsForAdmission([definitions[0], definitions[0]] as never);
        expect(dupGrouped.groups).toHaveLength(1);
        expect(dupGrouped.conflicting).toHaveLength(0);
        expect(spies.canonicalCalls).toBe(2);

        // Conflicting pair with same (triggerId, occurrenceKey)
        const conflict = groupEncryptedDefinitionsForAdmission([
            definitions[0],
            { ...definitions[0], occurrenceEvidenceEqualityTag: "different-tag" },
        ] as never);
        expect(conflict.groups).toHaveLength(0);
        expect(conflict.conflicting).toHaveLength(1);
    });
});
