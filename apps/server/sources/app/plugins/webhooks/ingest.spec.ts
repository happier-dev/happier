import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import {
    admitVerifiedPluginWebhookV1,
    ingestPluginWebhookV1,
    preparePluginWebhookSignatureVerifierV1,
    type PluginWebhookIngestDependenciesV1,
} from "./ingest";

const BODY = Uint8Array.from(Buffer.from('{"installation":{"id":123}}', "utf8"));
const signature = (body = BODY) => `sha256=${createHmac("sha256", "secret").update(body).digest("hex")}`;

describe("plugin webhook durable ingress owner", () => {
    it("authenticates Standard Webhooks (SEP-3415) with whsec_ HMAC, replay window, and webhook-id dedupe", async () => {
        const now = new Date("2026-12-06T12:00:00.000Z");
        const rawKey = Buffer.from("standard-webhooks-test-key-32byt", "utf8");
        const secret = `whsec_${rawKey.toString("base64")}`;
        const base = accountEndpointDependencies();
        const committedDigests = new Map<string, string>();
        const deps: PluginWebhookIngestDependenciesV1 = {
            ...base,
            findRoute: vi.fn(async () => ({
                routeId: "route-std-1",
                verifierKind: "standard_webhooks_v1" as const,
                routingKind: "accountEndpoint" as const,
                policyVersion: 1 as const,
            })),
            readCredentials: vi.fn(async () => [{ credentialVersionId: "cred-std-1", secret }]),
            admitDelivery: vi.fn(async (params) => {
                const previous = committedDigests.get(params.deliveryIdentityDigest);
                if (previous) return { kind: "duplicate" as const, deliveryId: previous };
                committedDigests.set(params.deliveryIdentityDigest, "delivery-std-1");
                return { kind: "admitted" as const, deliveryId: "delivery-std-1" };
            }),
        };
        const rawBody = Buffer.from(JSON.stringify({
            eventId: "evt_std_1",
            name: "issues.opened",
            timestamp: "2026-12-06T12:00:00.000Z",
            data: { issueId: "ENG-1" },
        }));
        const ts = String(Math.floor(now.getTime() / 1_000));
        const webhookId = "msg_std_1";
        const sign = (id: string, timestamp: string, body: Uint8Array) =>
            `v1,${createHmac("sha256", rawKey).update(`${id}.${timestamp}.`).update(body).digest("base64")}`;

        const validHeaders = {
            "webhook-id": webhookId,
            "webhook-timestamp": ts,
            "webhook-signature": sign(webhookId, ts, rawBody),
            "content-type": "application/json",
        };
        await expect(ingestPluginWebhookV1({ opaqueRouteId: "opaque-std", rawBody, headers: validHeaders, now, dependencies: deps }))
            .resolves.toMatchObject({ kind: "accepted", deliveryId: "delivery-std-1", duplicate: false });
        // Replay with same webhook-id is idempotent duplicate
        await expect(ingestPluginWebhookV1({ opaqueRouteId: "opaque-std", rawBody, headers: validHeaders, now, dependencies: deps }))
            .resolves.toMatchObject({ kind: "accepted", deliveryId: "delivery-std-1", duplicate: true });
        // Stale timestamp (>300s) rejected with 401 before admission
        await expect(ingestPluginWebhookV1({
            opaqueRouteId: "opaque-std",
            rawBody,
            headers: validHeaders,
            now: new Date(now.getTime() + 301_000),
            dependencies: deps,
        })).resolves.toEqual({ kind: "rejected", statusCode: 401, code: "unauthorized" });
        // Tampered signature rejected with 401 before admission
        await expect(ingestPluginWebhookV1({
            opaqueRouteId: "opaque-std",
            rawBody,
            headers: { ...validHeaders, "webhook-signature": "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" },
            now,
            dependencies: deps,
        })).resolves.toEqual({ kind: "rejected", statusCode: 401, code: "unauthorized" });
        expect(deps.admitDelivery).toHaveBeenCalledTimes(2);
    });

    it('admits only a signed Linear delivery from an explicitly allowed user', async () => {
        const now = new Date('2026-12-05T12:00:00.000Z');
        const base = accountEndpointDependencies();
        const committedDigests = new Map<string, string>();
        const onCommittedWake = vi.fn();
        const resolveEndpoint = vi.fn(async (params: Parameters<NonNullable<typeof base.resolveEndpoint>>[0]) => {
            const endpoint = await base.resolveEndpoint(params);
            return endpoint && { ...endpoint, routingPolicy: {
                kind: 'linearActorAllowListV1' as const, allowedSenderIds: ['b5ea5f1f-8adc-4f52-b4bd-ab4e84cf51ba'],
            } };
        });
        const deps = { ...base,
            findRoute: vi.fn(async () => ({ routeId: 'route-1', verifierKind: 'linear_hmac_sha256_v1' as const,
                routingKind: 'accountEndpoint' as const, policyVersion: 1 as const })),
            resolveEndpoint,
            admitDelivery: vi.fn(async (params: Parameters<PluginWebhookIngestDependenciesV1['admitDelivery']>[0]) => {
                const previous = committedDigests.get(params.deliveryIdentityDigest);
                if (previous) return { kind: 'duplicate' as const, deliveryId: previous };
                committedDigests.set(params.deliveryIdentityDigest, 'delivery-1');
                params.onCommittedWake?.({ accountId: 'account-1', targetMachineId: 'machine-1', accountChangeCursor: 1 });
                return { kind: 'admitted' as const, deliveryId: 'delivery-1' };
            }),
        };
        const body = Buffer.from(JSON.stringify({ type: 'Comment', action: 'create', actor: {
            id: 'b5ea5f1f-8adc-4f52-b4bd-ab4e84cf51ba', type: 'user' }, data: { id: 'comment-1' }, webhookTimestamp: now.getTime() }));
        const ingest = (rawBody: Uint8Array, signature: string, deliveryId = 'delivery-1', receivedAt = now) => ingestPluginWebhookV1({
            opaqueRouteId: 'opaque-1', rawBody, now: receivedAt, onCommittedWake,
            headers: { 'linear-delivery': deliveryId, 'linear-event': 'Comment', 'linear-signature': signature },
            dependencies: deps,
        });
        const sign = (rawBody: Uint8Array) => createHmac('sha256', 'secret').update(rawBody).digest('hex');
        await expect(ingest(body, sign(body))).resolves.toMatchObject({ kind: 'accepted', duplicate: false });
        await expect(ingest(body, sign(body), 'changed-unsigned-header')).resolves.toMatchObject({ kind: 'accepted', duplicate: true });
        expect(onCommittedWake).toHaveBeenCalledTimes(1);
        expect(deps.admitDelivery).toHaveBeenCalledTimes(2);
        await expect(ingest(body, sign(body), 'stale-replay', new Date(now.getTime() + 60_001)))
            .resolves.toMatchObject({ statusCode: 401 });
        expect(deps.admitDelivery).toHaveBeenCalledTimes(2);
        vi.mocked(deps.admitDelivery).mockClear();
        await expect(ingest(body, sign(Buffer.from('tampered')))).resolves.toMatchObject({ statusCode: 401 });
        expect(deps.admitDelivery).not.toHaveBeenCalled();
        const unlisted = Buffer.from(JSON.stringify({ type: 'Comment', action: 'create', actor: {
            id: 'aacdca22-6266-4c0a-ab3c-8fa70a26765c', type: 'user' }, data: { id: 'comment-1' }, webhookTimestamp: now.getTime() }));
        await expect(ingest(unlisted, sign(unlisted))).resolves.toMatchObject({ statusCode: 401 });
        expect(deps.admitDelivery).not.toHaveBeenCalled();
    });
    it.each([
        ["without an event", {}],
        ["with an unknown event", { event: { type: "unknown_event" } }],
    ])("returns 401 for a signed Slack callback %s before resolving its endpoint", async (_fixture, extra) => {
        const now = new Date("2026-12-04T12:00:00Z");
        const timestamp = String(now.getTime() / 1_000);
        const rawBody = Buffer.from(JSON.stringify({ type: "event_callback", event_id: "Ev0123", team_id: "T123", api_app_id: "A123", ...extra }));
        const deps: PluginWebhookIngestDependenciesV1 = { ...accountEndpointDependencies(),
            findRoute: async () => ({ routeId: "route-1", verifierKind: "slack_events_hmac_v1", routingKind: "accountEndpoint", policyVersion: 1 }),
        };
        await expect(ingestPluginWebhookV1({ opaqueRouteId: "opaque-1", rawBody, now, dependencies: deps, headers: {
            "x-slack-request-timestamp": timestamp,
            "x-slack-signature": `v0=${createHmac("sha256", "secret").update(`v0:${timestamp}:`).update(rawBody).digest("hex")}`,
        } })).resolves.toMatchObject({ statusCode: 401 });
        expect(deps.resolveEndpoint).not.toHaveBeenCalled();
        expect(deps.admitDelivery).not.toHaveBeenCalled();
    });
    it("uses the authenticated Telegram update ID and omits the token from durable content", async () => {
        const base = accountEndpointDependencies();
        const deps: PluginWebhookIngestDependenciesV1 = { ...base,
            findRoute: async () => ({ routeId: 'route-1', verifierKind: 'telegram_secret_token_v1', routingKind: 'accountEndpoint', policyVersion: 1 }),
            resolveEndpoint: async (params) => {
                const endpoint = await base.resolveEndpoint(params);
                return endpoint && {
                    ...endpoint,
                    routingPolicy: { kind: 'telegramSenderAllowListV1' as const, chatId: '77', messageThreadId: null, allowedSenderIds: ['77'] },
                };
            },
        };
        const update = JSON.stringify({ update_id: 1001, message: {
            message_id: 9, date: 1796320000, text: 'hello', from: { id: 77, is_bot: false, first_name: 'Sender' },
            chat: { id: 77, type: 'private' },
        } });
        const headers = { 'x-telegram-bot-api-secret-token': 'secret', 'content-type': 'application/json' };
        const ingest = (body: string, token = 'secret', env: NodeJS.ProcessEnv = {}) => ingestPluginWebhookV1({
            opaqueRouteId: 'opaque-1', rawBody: new TextEncoder().encode(body),
            headers: { ...headers, 'x-telegram-bot-api-secret-token': token }, dependencies: deps, env,
        });
        await expect(ingest(update, 'secret', { HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: 'https://private-broker.test' }))
            .resolves.toEqual({ kind: 'rejected', statusCode: 503, code: 'unavailable' });
        await expect(ingest(update, 'wrong')).resolves.toMatchObject({ statusCode: 401 });
        for (const body of ['{', '{}', '{"update_id":"1001"}', '{"update_id":9007199254740993}']) {
            await expect(ingest(body)).resolves.toMatchObject({ statusCode: 401 });
        }
        await expect(ingest(update)).resolves.toMatchObject({ kind: 'accepted' });
        const { envelope } = vi.mocked(deps.admitDelivery).mock.calls[0]![0].stored;
        expect(envelope).toMatchObject({ t: 'plain', v: { headers: [], verified: {
            verifier: 'telegram_secret_token_v1', providerDeliveryId: '1001', credentialVersionId: 'credential-1',
        } } });
        expect(JSON.stringify(envelope)).not.toContain('secret"');
        expect(deps.admitDelivery).toHaveBeenCalledTimes(1);
    });
    it("projects a notice address only for signed new direct Telegram messages", async () => {
        const deps: PluginWebhookIngestDependenciesV1 = { ...accountEndpointDependencies(),
            findRoute: async () => ({ routeId: "route-1", verifierKind: "telegram_secret_token_v1", routingKind: "accountEndpoint", policyVersion: 1 }),
        };
        const message = { message_id: 9, date: 1796320000, text: "hello", from: { id: 77, is_bot: false, first_name: "Sender" },
            chat: { id: 77, type: "private" } };
        const verify = async (update: object, token = "secret") => {
            const prepared = await preparePluginWebhookSignatureVerifierV1({ opaqueRouteId: "opaque-1", dependencies: deps,
                headers: { "x-telegram-bot-api-secret-token": token } });
            if (prepared.kind !== "ready") throw new Error("Expected a prepared Telegram verifier");
            const rawBody = new TextEncoder().encode(JSON.stringify({ update_id: 1001, ...update }));
            prepared.verifier.update(rawBody);
            return prepared.verifier.verify(rawBody);
        };
        await expect(verify({ message })).resolves.toMatchObject({ telegramStatusNoticeChatId: "77" });
        await expect(verify({ message }, "wrong")).resolves.toBeNull();
        for (const update of [
            { edited_message: message },
            { message: { ...message, chat: { id: -100123, type: "supergroup" } } },
            { message: { ...message, from: { ...message.from, is_bot: true } } },
            { message: { ...message, from: { ...message.from, id: 88 } } },
        ]) {
            const verified = await verify(update);
            expect(verified).toMatchObject({ providerDeliveryId: "1001" });
            expect(verified).not.toHaveProperty("telegramStatusNoticeChatId");
        }
    });
    it("blocks authenticated Telegram messages outside the endpoint's chat, thread, and sender policy before admission", async () => {
        const base = accountEndpointDependencies();
        const deps: PluginWebhookIngestDependenciesV1 = {
            ...base,
            findRoute: async () => ({ routeId: "route-1", verifierKind: "telegram_secret_token_v1", routingKind: "accountEndpoint", policyVersion: 1 }),
            resolveEndpoint: async (params) => {
                const endpoint = await base.resolveEndpoint(params);
                return endpoint && {
                    ...endpoint,
                    routingPolicy: {
                        kind: "telegramSenderAllowListV1" as const,
                        chatId: "-100123",
                        messageThreadId: "41",
                        allowedSenderIds: ["81"],
                    },
                };
            },
        };
        const reserveResolvedEndpoint = vi.fn(async () => ({ release() {} }));
        const onCommittedWake = vi.fn();
        const message = {
            message_id: 320,
            date: 1_767_225_600,
            chat: { id: -100123, type: "supergroup", title: "Test group" },
            from: { id: 81, is_bot: false, first_name: "Test sender" },
            message_thread_id: 41,
            is_topic_message: true,
            text: "private Telegram message",
        };
        const ingest = (update: unknown) => ingestPluginWebhookV1({
            opaqueRouteId: "opaque-1",
            rawBody: new TextEncoder().encode(JSON.stringify(update)),
            headers: { "x-telegram-bot-api-secret-token": "secret", "content-type": "application/json" },
            dependencies: deps, reserveResolvedEndpoint, onCommittedWake,
        });
        await expect(ingest({ update_id: 2001, message })).resolves.toMatchObject({ kind: "accepted" });
        for (const boundary of [deps.readSealRecipient, deps.admitDelivery, reserveResolvedEndpoint, onCommittedWake]) {
            vi.mocked(boundary).mockClear();
        }

        for (const update of [
            { message: { ...message, from: { ...message.from, id: 82 } } },
            { message: { ...message, from: { ...message.from, is_bot: true } } },
            { message: { ...message, sender_chat: message.chat } },
            { message: { ...message, chat: { ...message.chat, id: -100124 } } },
            { message: { ...message, message_thread_id: 42 } },
            { message: { ...message, message_thread_id: undefined } },
            { channel_post: message },
        ]) {
            // Telegram repeats every refused call, so a refused sender is answered with success and dropped.
            await expect(ingest({ update_id: 2002, ...update })).resolves.toEqual({ kind: "receiptAccepted" });
        }
        expect(reserveResolvedEndpoint).not.toHaveBeenCalled();
        expect(deps.readSealRecipient).not.toHaveBeenCalled();
        expect(deps.admitDelivery).not.toHaveBeenCalled();
        expect(onCommittedWake).not.toHaveBeenCalled();
    });
    it('authenticates Bitbucket raw bytes and keeps the colon event key without retaining signatures', async () => {
        const deps: PluginWebhookIngestDependenciesV1 = { ...accountEndpointDependencies(),
            findRoute: async () => ({ routeId: 'route-1', verifierKind: 'bitbucket_hmac_sha256_v1', routingKind: 'accountEndpoint', policyVersion: 1 }),
        };
        const headers = { 'x-hub-signature': signature(), 'x-request-uuid': 'delivery-bitbucket',
            'x-event-key': 'pullrequest:created', 'content-type': 'application/json' };
        await expect(ingestPluginWebhookV1({ opaqueRouteId: 'opaque-1', rawBody: BODY, headers, dependencies: deps }))
            .resolves.toMatchObject({ kind: 'accepted' });
        const stored = vi.mocked(deps.admitDelivery).mock.calls[0]![0].stored;
        const { envelope } = stored;
        if (envelope.t !== "plain") throw new Error("Expected plaintext fixture");
        expect(envelope.v.headers).toEqual([{ name: 'x-event-key', value: 'pullrequest:created' }]);
        expect(envelope.v.verified).toMatchObject({ verifier: 'bitbucket_hmac_sha256_v1', providerDeliveryId: 'delivery-bitbucket', eventType: 'pullrequest:created' });
        expect(JSON.stringify(stored.envelope)).not.toContain('secret');
        for (const invalid of [undefined, ['signature'], 'sha256=wrong']) {
            await expect(ingestPluginWebhookV1({ opaqueRouteId: 'opaque-1', rawBody: BODY,
                headers: { ...headers, 'x-hub-signature': invalid }, dependencies: deps }))
                .resolves.toEqual({ kind: 'rejected', statusCode: 401, code: 'unauthorized' });
        }
        await expect(ingestPluginWebhookV1({ opaqueRouteId: 'opaque-1', rawBody: new TextEncoder().encode('{}'), headers, dependencies: deps }))
            .resolves.toEqual({ kind: 'rejected', statusCode: 401, code: 'unauthorized' });
        expect(deps.admitDelivery).toHaveBeenCalledTimes(1);
    });
    it("authenticates GitLab tokens and retains only the documented event and delivery identity", async () => {
        const base = accountEndpointDependencies();
        const deps: PluginWebhookIngestDependenciesV1 = { ...base,
            findRoute: async () => ({ routeId: 'route-1', verifierKind: 'gitlab_token_v1', routingKind: 'accountEndpoint', policyVersion: 1 }),
        };
        const headers = { 'x-gitlab-token': 'secret', 'x-gitlab-webhook-uuid': 'delivery-gitlab',
            'x-gitlab-event-uuid': 'different-shared-event', 'x-gitlab-event': 'Push Hook', 'content-type': 'application/json' };
        await expect(ingestPluginWebhookV1({ opaqueRouteId: 'opaque-1', rawBody: BODY, headers, dependencies: deps }))
            .resolves.toMatchObject({ kind: 'accepted' });
        const stored = vi.mocked(deps.admitDelivery).mock.calls[0]![0].stored;
        const { envelope } = stored;
        if (envelope.t !== "plain") throw new Error("Expected plaintext fixture");
        expect(envelope.v.headers).toEqual([{ name: 'x-gitlab-event', value: 'Push Hook' }]);
        expect(envelope.v.verified).toMatchObject({ verifier: 'gitlab_token_v1', providerDeliveryId: 'delivery-gitlab', eventType: 'Push Hook' });
        expect(JSON.stringify(stored.envelope)).not.toContain('secret');
        for (const invalid of [undefined, ['secret'], ['secret', 'secret'], 'wrong']) {
            await expect(ingestPluginWebhookV1({ opaqueRouteId: 'opaque-1', rawBody: BODY,
                headers: { ...headers, 'x-gitlab-token': invalid }, dependencies: deps }))
                .resolves.toEqual({ kind: 'rejected', statusCode: 401, code: 'unauthorized' });
        }
        for (const invalid of [undefined, ['delivery-gitlab'], 'invalid delivery']) {
            await expect(ingestPluginWebhookV1({ opaqueRouteId: 'opaque-1', rawBody: BODY,
                headers: { ...headers, 'x-gitlab-webhook-uuid': invalid }, dependencies: deps }))
                .resolves.toEqual({ kind: 'rejected', statusCode: 401, code: 'unauthorized' });
        }
        expect(deps.admitDelivery).toHaveBeenCalledTimes(1);
    });
    function dependencies(): PluginWebhookIngestDependenciesV1 {
        return {
            findRoute: vi.fn(async () => ({
                routeId: "route-1",
                verifierKind: "github_hmac_sha256_v1" as const,
                routingKind: "providerInstallation" as const,
                policyVersion: 1 as const,
            })),
            readCredentials: vi.fn(async () => [{ credentialVersionId: "credential-1", secret: "secret" }]),
            parseInstallationId: vi.fn(() => ({ installationId: "123" })),
            resolveEndpoint: vi.fn(async () => ({
                endpointId: "wh_ep_AAECAwQFBgcICQoLDA0ODw",
                revision: 2,
                accountId: "account-1",
                pluginId: "acme.github",
                webhookContributionId: "github-events",
                handlerActionId: "handle-webhook",
                sourceInstanceId: "source-1",
                routingKind: "providerInstallation" as const,
                providerInstallationId: "123",
                targetMaterialization: {
                    machineId: "machine-1",
                    materializationId: "materialization-1",
                    pluginId: "acme.github",
                },
                targetMachineInstallationId: "installation-1",
                targetPluginVersion: "1.0.0",
            })),
            readSealRecipient: vi.fn(async () => ({ kind: "plain" as const })),
            admitDelivery: vi.fn(async () => ({ kind: "admitted" as const, deliveryId: "delivery-1" })),
        };
    }

    function accountEndpointDependencies(): PluginWebhookIngestDependenciesV1 {
        const base = dependencies();
        return {
            ...base,
            findRoute: vi.fn(async () => ({
                routeId: "route-1",
                verifierKind: "github_hmac_sha256_v1" as const,
                routingKind: "accountEndpoint" as const,
                policyVersion: 1 as const,
            })),
            resolveEndpoint: vi.fn(async () => ({
                endpointId: "wh_ep_AAECAwQFBgcICQoLDA0ODw",
                revision: 2,
                accountId: "account-1",
                pluginId: "acme.github",
                webhookContributionId: "github-events",
                handlerActionId: "handle-webhook",
                sourceInstanceId: "source-1",
                routingKind: "accountEndpoint" as const,
                providerInstallationId: null,
                targetMaterialization: {
                    machineId: "machine-1",
                    materializationId: "materialization-1",
                    pluginId: "acme.github",
                },
                targetMachineInstallationId: "installation-1",
                targetPluginVersion: "1.0.0",
            })),
        };
    }

    it("verifies exact raw bytes before parsing shared-route installation identity or touching Account custody", async () => {
        const deps = dependencies();
        const reserveResolvedEndpoint = vi.fn();
        await expect(ingestPluginWebhookV1({
            opaqueRouteId: "opaque-1",
            rawBody: BODY,
            headers: {
                "x-hub-signature-256": "sha256=" + "0".repeat(64),
                "x-github-delivery": "delivery-guid-1",
                "x-github-event": "issues",
                "content-type": "application/json; charset=utf-8",
            },
            now: new Date("2026-08-10T00:00:00.000Z"),
            reserveResolvedEndpoint,
            dependencies: deps,
        })).resolves.toEqual({ kind: "rejected", statusCode: 401, code: "unauthorized" });
        expect(deps.parseInstallationId).not.toHaveBeenCalled();
        expect(deps.resolveEndpoint).not.toHaveBeenCalled();
        expect(deps.readSealRecipient).not.toHaveBeenCalled();
        expect(deps.admitDelivery).not.toHaveBeenCalled();
        expect(reserveResolvedEndpoint).not.toHaveBeenCalled();
    });

    it("feeds every raw chunk through the prepared verifier before parsing or durable admission", async () => {
        const deps = dependencies();
        const headers = {
            "x-hub-signature-256": signature(),
            "x-github-delivery": "delivery-guid-1",
            "x-github-event": "issues",
            "content-type": "application/json",
        };
        const prepared = await preparePluginWebhookSignatureVerifierV1({
            opaqueRouteId: "opaque-1",
            headers,
            now: new Date("2026-08-10T00:00:00.000Z"),
            dependencies: deps,
        });
        if (prepared.kind !== "ready") throw new Error("expected prepared verifier");

        prepared.verifier.update(BODY.subarray(0, 7));
        prepared.verifier.update(BODY.subarray(7));
        expect(deps.parseInstallationId).not.toHaveBeenCalled();

        const verification = await prepared.verifier.verify(BODY);
        expect(verification).toMatchObject({
            providerDeliveryId: "delivery-guid-1",
            credentialVersionId: "credential-1",
            route: { routeId: "route-1" },
        });
        if (!verification || 'kind' in verification) throw new Error("expected verified delivery signature");

        await expect(admitVerifiedPluginWebhookV1({
            verification,
            rawBody: BODY,
            headers,
            now: new Date("2026-08-10T00:00:00.000Z"),
            dependencies: deps,
        })).resolves.toEqual({ kind: "accepted", deliveryId: "delivery-1", duplicate: false });
        expect(deps.parseInstallationId).toHaveBeenCalledWith(BODY);
    });

    it("builds the explicit bounded envelope and reports accepted only after durable admission", async () => {
        const deps = dependencies();
        const deadlineAtMs = Date.now() + 8_000;
        const ingress = {
            opaqueRouteId: "opaque-1",
            rawBody: BODY,
            headers: {
                "x-hub-signature-256": signature(),
                "x-github-delivery": "delivery-guid-1",
                "x-github-event": "issues",
                "content-type": "application/json; charset=utf-8",
            },
            now: new Date("2026-08-10T00:00:00.000Z"),
            deadlineAtMs,
            dependencies: deps,
        };
        await expect(ingestPluginWebhookV1(ingress)).resolves.toEqual({ kind: "accepted", deliveryId: "delivery-1", duplicate: false });
        expect(deps.parseInstallationId).toHaveBeenCalledWith(BODY);
        expect(deps.resolveEndpoint).toHaveBeenCalledWith(expect.objectContaining({ providerInstallationId: "123" }));
        expect(deps.admitDelivery).toHaveBeenCalledWith(expect.objectContaining({
            endpointId: "wh_ep_AAECAwQFBgcICQoLDA0ODw",
            expectedEndpointRevision: 2,
            routeId: "route-1",
            verifierKind: "github_hmac_sha256_v1",
            deliveryIdentityDigest: expect.stringMatching(/^[0-9a-f]{64}$/u),
            stored: expect.objectContaining({
                payloadBytes: expect.any(Number),
            }),
            deadlineAtMs,
        }));
        const stored = vi.mocked(deps.admitDelivery).mock.calls[0]?.[0]?.stored;
        expect(stored).toBeDefined();
        expect(stored!.envelope).toEqual({
            t: "plain",
            v: expect.objectContaining({
                rawBodyBase64: Buffer.from(BODY).toString("base64"),
                verified: expect.objectContaining({
                    providerDeliveryId: "delivery-guid-1",
                    eventType: "issues",
                    credentialVersionId: "credential-1",
                }),
            }),
        });
    });

    /**
     * Tenant admission moved off the unauthenticated hop, so the ingest owner
     * is now the only place an Account endpoint's endpoint/Account sublimits
     * are charged. Without these two cases, deleting the reservation call here
     * would silently remove distributed tenant admission for every routing
     * kind while the ingress route's own tests — which supply their own ingest
     * double — stayed green.
     */
    it("charges the resolved endpoint's tenant admission before durable admission and releases it", async () => {
        const deps = accountEndpointDependencies();
        const order: string[] = [];
        const release = vi.fn(async () => { order.push("release"); });
        const reserveResolvedEndpoint = vi.fn(async () => {
            order.push("reserve");
            return { release };
        });
        vi.mocked(deps.admitDelivery).mockImplementation(async () => {
            order.push("admit");
            return { kind: "admitted" as const, deliveryId: "delivery-1" };
        });

        await expect(ingestPluginWebhookV1({
            opaqueRouteId: "opaque-1",
            rawBody: BODY,
            headers: { "x-hub-signature-256": signature(), "x-github-delivery": "delivery-guid-1" },
            reserveResolvedEndpoint,
            dependencies: deps,
        })).resolves.toEqual({ kind: "accepted", deliveryId: "delivery-1", duplicate: false });

        expect(reserveResolvedEndpoint).toHaveBeenCalledWith(expect.objectContaining({
            endpointId: "wh_ep_AAECAwQFBgcICQoLDA0ODw",
            accountId: "account-1",
            routingKind: "accountEndpoint",
        }));
        expect(order).toEqual(["reserve", "admit", "release"]);
    });

    it("refuses the delivery without admitting it when tenant admission is exhausted", async () => {
        const deps = accountEndpointDependencies();

        await expect(ingestPluginWebhookV1({
            opaqueRouteId: "opaque-1",
            rawBody: BODY,
            headers: { "x-hub-signature-256": signature(), "x-github-delivery": "delivery-guid-1" },
            reserveResolvedEndpoint: async () => null,
            dependencies: deps,
        })).resolves.toEqual({ kind: "rejected", statusCode: 503, code: "unavailable" });

        expect(deps.readSealRecipient).not.toHaveBeenCalled();
        expect(deps.admitDelivery).not.toHaveBeenCalled();
    });

    it("releases authenticated tenant admission when later Account custody fails", async () => {
        const deps = accountEndpointDependencies();
        const release = vi.fn(async () => {});
        vi.mocked(deps.readSealRecipient).mockResolvedValue({ kind: "unavailable", reason: "encryption_inconsistent" });

        await expect(ingestPluginWebhookV1({
            opaqueRouteId: "opaque-1",
            rawBody: BODY,
            headers: { "x-hub-signature-256": signature(), "x-github-delivery": "delivery-guid-1" },
            reserveResolvedEndpoint: async () => ({ release }),
            dependencies: deps,
        })).resolves.toEqual({ kind: "rejected", statusCode: 503, code: "unavailable" });

        expect(deps.admitDelivery).not.toHaveBeenCalled();
        expect(release).toHaveBeenCalledTimes(1);
    });

    it("refuses a malformed identity and a delivery over the plan's limit", async () => {
        const malformed = dependencies();
        await expect(ingestPluginWebhookV1({
            opaqueRouteId: "opaque-1",
            rawBody: BODY,
            headers: { "x-hub-signature-256": signature(), "x-github-delivery": "bad value" },
            dependencies: malformed,
        })).resolves.toEqual({ kind: "rejected", statusCode: 401, code: "unauthorized" });

        const quotaExceeded: PluginWebhookIngestDependenciesV1 = {
            ...dependencies(),
            admitDelivery: vi.fn(async () => ({ kind: "quotaExceeded" as const })),
        };
        await expect(ingestPluginWebhookV1({
            opaqueRouteId: "opaque-1",
            rawBody: BODY,
            headers: { "x-hub-signature-256": signature(), "x-github-delivery": "delivery-guid-1" },
            dependencies: quotaExceeded,
        })).resolves.toEqual({ kind: "rejected", statusCode: 429, code: "quotaExceeded" });
    });
});

describe("plugin webhook durable ingress owner — Sentry verifier", () => {
    const SENTRY_BODY = Uint8Array.from(Buffer.from('{"action":"assigned","data":{"issue":{"id":"1170820242"}}}', "utf8"));
    const sentrySignature = (body = SENTRY_BODY, secret = "sentry-secret") => createHmac("sha256", secret).update(body).digest("hex");

    function sentryDependencies(): PluginWebhookIngestDependenciesV1 {
        return {
            findRoute: vi.fn(async () => ({
                routeId: "route-sentry",
                verifierKind: "sentry_hmac_sha256_v1" as const,
                routingKind: "accountEndpoint" as const,
                policyVersion: 1 as const,
            })),
            readCredentials: vi.fn(async () => [{ credentialVersionId: "credential-sentry", secret: "sentry-secret" }]),
            parseInstallationId: vi.fn(() => null),
            resolveEndpoint: vi.fn(async () => ({
                endpointId: "wh_ep_AAECAwQFBgcICQoLDA0ODw",
                revision: 1,
                accountId: "account-1",
                pluginId: "acme.sentry",
                webhookContributionId: "sentry-events",
                handlerActionId: "handle-sentry-webhook",
                sourceInstanceId: "source-1",
                routingKind: "accountEndpoint" as const,
                providerInstallationId: null,
                targetMaterialization: {
                    machineId: "machine-1",
                    materializationId: "materialization-1",
                    pluginId: "acme.sentry",
                },
                targetMachineInstallationId: "installation-1",
                targetPluginVersion: "1.0.0",
            })),
            readSealRecipient: vi.fn(async () => ({ kind: "plain" as const })),
            admitDelivery: vi.fn(async () => ({ kind: "admitted" as const, deliveryId: "delivery-sentry" })),
        };
    }

    const sentryHeaders = (overrides: Record<string, unknown> = {}) => ({
        "sentry-hook-signature": sentrySignature(),
        "request-id": "6f1d4c4e-2a7b-4a51-9f3e-7f4a0a5b9c11",
        "sentry-hook-resource": "issue",
        "sentry-hook-timestamp": "1761856800",
        "content-type": "application/json",
        ...overrides,
    });

    it("admits a Sentry-signed body as one verified delivery carrying the hook resource", async () => {
        const deps = sentryDependencies();
        await expect(ingestPluginWebhookV1({
            opaqueRouteId: "opaque-sentry",
            rawBody: SENTRY_BODY,
            headers: sentryHeaders(),
            now: new Date("2026-10-30T00:00:00.000Z"),
            dependencies: deps,
        })).resolves.toEqual({ kind: "accepted", deliveryId: "delivery-sentry", duplicate: false });
        expect(deps.parseInstallationId).not.toHaveBeenCalled();
        expect(deps.admitDelivery).toHaveBeenCalledTimes(1);
        expect(deps.admitDelivery).toHaveBeenCalledWith(expect.objectContaining({
            routeId: "route-sentry",
            verifierKind: "sentry_hmac_sha256_v1",
            credentialVersionId: "credential-sentry",
        }));
        const stored = vi.mocked(deps.admitDelivery).mock.calls[0]?.[0]?.stored;
        expect(stored!.envelope).toEqual({
            t: "plain",
            v: {
                v: 1,
                receivedAtMs: Date.parse("2026-10-30T00:00:00.000Z"),
                contentType: "application/json",
                headers: [{ name: "sentry-hook-resource", value: "issue" }],
                rawBodyBytes: SENTRY_BODY.byteLength,
                rawBodyBase64: Buffer.from(SENTRY_BODY).toString("base64"),
                verified: {
                    verifier: "sentry_hmac_sha256_v1",
                    providerDeliveryId: "6f1d4c4e-2a7b-4a51-9f3e-7f4a0a5b9c11",
                    eventType: "issue",
                    credentialVersionId: "credential-sentry",
                },
            },
        });
    });

    it("refuses tampered bodies, wrong secrets, and missing signature or Request-ID before any Account custody", async () => {
        const tampered = SENTRY_BODY.slice();
        tampered[3] ^= 1;
        const cases: Array<{ rawBody: Uint8Array; headers: Record<string, unknown> }> = [
            { rawBody: tampered, headers: sentryHeaders() },
            { rawBody: SENTRY_BODY, headers: sentryHeaders({ "sentry-hook-signature": sentrySignature(SENTRY_BODY, "wrong-secret") }) },
            { rawBody: SENTRY_BODY, headers: sentryHeaders({ "sentry-hook-signature": undefined }) },
            { rawBody: SENTRY_BODY, headers: sentryHeaders({ "request-id": undefined }) },
            // A GitHub-shaped signature header never satisfies a Sentry route.
            { rawBody: SENTRY_BODY, headers: { ...sentryHeaders({ "sentry-hook-signature": undefined }), "x-hub-signature-256": `sha256=${sentrySignature()}`, "x-github-delivery": "delivery-1" } },
        ];
        for (const ingress of cases) {
            const deps = sentryDependencies();
            await expect(ingestPluginWebhookV1({ opaqueRouteId: "opaque-sentry", ...ingress, dependencies: deps }))
                .resolves.toEqual({ kind: "rejected", statusCode: 401, code: "unauthorized" });
            expect(deps.resolveEndpoint).not.toHaveBeenCalled();
            expect(deps.readSealRecipient).not.toHaveBeenCalled();
            expect(deps.admitDelivery).not.toHaveBeenCalled();
        }
    });
});
