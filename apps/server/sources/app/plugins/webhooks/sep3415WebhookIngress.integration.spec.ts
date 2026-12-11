import { createHmac, randomBytes, randomUUID } from "node:crypto";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
    AutomationSourceSelectorIdV1Schema,
    AutomationTriggerIdSchema,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
} from "@happier-dev/protocol";
import type { AutomationEventFilterV1 } from "@happier-dev/protocol/automations/automationEventFilterV1";
import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from "@happier-dev/protocol/automations/automationWorkflowRecipeV2";
import { formatPluginWebhookEndpointIdV1 } from "@happier-dev/protocol/plugins/webhooks/endpointV1";
import {
    buildSep3415EventDedupeKeyV1,
    MCP_PROTOCOL_VERSION_2026_07_28,
    MCP_PROTOCOL_VERSION_META_KEY,
    McpUntrustedExternalEventEnvelopeV1Schema,
} from "@happier-dev/protocol/mcp/protocol2026V1";

import { registerPluginWebhookIngressRoute } from "@/app/api/routes/plugins/webhooks/registerPluginWebhookIngressRoute";
import { readRetentionPolicyFromEnv } from "@/app/retention/config/readRetentionPolicyFromEnv";
import { runRetentionDryRun } from "@/app/retention/runtime/runRetentionDryRun";
import { runRetentionSweep } from "@/app/retention/runtime/runRetentionSweep";
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import {
    chargePluginWebhookWorkingBytesV1,
    createPluginWebhookProcessAdmissionV1,
} from "./admission";
import { createInitialPluginWebhookCredentialV1 } from "./credentialStore";
import {
    admitSep3415StandardWebhookV1,
    buildSep3415EventSourceIdentityV1,
    evaluateSep3415WebhookSubscriptionRenewalV1,
    renewManagedSep3415WebhooksOnMachineOnline,
    setupSep3415WebhookSubscriptionV1,
    sweepSep3415WebhookSubscriptionRenewalsV1,
} from "./sep3415WebhookIngress";

vi.mock("@/app/net/outboundIdentityFetch", async (importOriginal) => ({
    ...await importOriginal<typeof import("@/app/net/outboundIdentityFetch")>(),
    createOutboundFetch: (await import("@/testkit/outboundFetchViaGlobalFetch")).createOutboundFetch,
}));

const SERVER_IDENTITY_ID = "srv_sep3415WebhookIngress1";
const SIGNING_KEY_BYTES = Buffer.from("sep3415-test-signing-key-32bytes", "utf8");
const SIGNING_SECRET = `whsec_${SIGNING_KEY_BYTES.toString("base64")}`;

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: "happier-sep3415-webhook-",
        initAuth: false,
        initEncrypt: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID },
    });
}, 120_000);

afterAll(async () => {
    await harness?.close();
});

function signStandardWebhook(params: Readonly<{
    keyBytes?: Buffer;
    webhookId: string;
    webhookTimestamp: string;
    rawBody: Uint8Array;
}>): string {
    const key = params.keyBytes ?? SIGNING_KEY_BYTES;
    const digest = createHmac("sha256", key)
        .update(`${params.webhookId}.${params.webhookTimestamp}.`)
        .update(params.rawBody)
        .digest("base64");
    return `v1,${digest}`;
}

async function seedOfflineAutomationTriggerFixture(preflightFilter?: AutomationEventFilterV1) {
    const account = await db.account.create({
        data: { publicKey: randomUUID(), encryptionMode: "plain" },
    });
    const machineId = randomUUID();
    // Machine is explicitly offline (`active: false`) to prove devices-off Always-On admission.
    await db.machine.create({
        data: {
            id: machineId,
            accountId: account.id,
            metadata: "{}",
            active: false,
            lastActiveAt: new Date("2026-12-01T00:00:00.000Z"),
        },
    });
    const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        v: 2,
        templateVersion: 1,
        triggerEvidence: null,
        workflow: {
            t: "plain",
            v: { workspace: { directory: "/repo" }, executionTarget: { kind: "session" } },
        },
    });
    if (recipe.kind !== "available") throw new Error("workflow_recipe_invalid");
    const automation = await db.automation.create({
        data: {
            accountId: account.id,
            name: "SEP-3415 Always-On Workflow",
            enabled: true,
            templateCiphertext: recipe.serialized,
            templateVersion: 1,
            workflowDefinitionId: "builtin:keep-going",
        },
    });
    await db.automationAssignment.create({
        data: { automationId: automation.id, machineId, enabled: true },
    });
    const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
    const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
    const eventRef = { pluginId: "happier.mcp.events", localId: "mcp-event" };
    await db.automationTrigger.create({
        data: {
            id: triggerId,
            automationId: automation.id,
            kind: "pluginEvent",
            enabled: true,
            revision: 1,
            eventPluginId: eventRef.pluginId,
            eventLocalId: eventRef.localId,
            sourceSelectorId,
            sourceContractVersion: 1,
            observationTransport: "durablePush",
            webhookEndpointId: `wh_ep_${randomUUID()}`,
            observationStartsAt: new Date("2026-12-01T00:00:00.000Z"),
            definitionEnvelope: JSON.stringify(
                sealAutomationTriggerDefinitionStoredEnvelopeV1({
                    mode: "plain",
                    binding: {
                        v: 1,
                        automationId: automation.id,
                        triggerId,
                        triggerRevision: 1,
                        triggerKind: "pluginEvent",
                        eventRef,
                        sourceSelectorId,
                    },
                    definition: {
                        v: 1,
                        sourceInstanceId: "mcp:linear-server:issues.opened",
                        sourceConfig: { serverId: "linear-server", event: "issues.opened" },
                        displayLabel: "MCP event",
                        filter: null,
                        ...(preflightFilter ? { preflightFilter } : {}),
                        maximumObservationAgeMs: null,
                    },
                }),
            ),
        },
    });
    return { account, machineId, automation, triggerId, sourceSelectorId, eventRef };
}

describe("SEP-3415 Standard Webhooks -> Home durablePush ingress", () => {
    it("admits 1 canonical occurrence with every device offline, preserves untrusted envelope, and deduplicates replays", async () => {
        const fixture = await seedOfflineAutomationTriggerFixture();
        const now = new Date("2026-12-06T12:00:00.000Z");
        const webhookTimestamp = String(Math.floor(now.getTime() / 1_000));
        const sourceIdentity = buildSep3415EventSourceIdentityV1({
            serverId: "linear-server",
            eventName: "issues.opened",
            inputArgs: { team: "ENG", priority: 1 },
        });
        const rawBody = Buffer.from(
            JSON.stringify({
                eventId: "evt_001",
                name: "issues.opened",
                timestamp: "2026-12-06T11:59:55.000Z",
                data: { issueId: "ENG-42", title: "Fix flaky CI" },
                cursor: "cur_001",
            }),
            "utf8",
        );
        const webhookId = "msg_001";
        const headers = {
            "webhook-id": webhookId,
            "webhook-timestamp": webhookTimestamp,
            "webhook-signature": signStandardWebhook({ webhookId, webhookTimestamp, rawBody }),
        };

        const first = await admitSep3415StandardWebhookV1({
            headers,
            rawBody,
            signingSecrets: [SIGNING_SECRET],
            sourceIdentity,
            accountId: fixture.account.id,
            automationId: fixture.automation.id,
            triggerId: fixture.triggerId,
            triggerRevision: 1,
            eventRef: fixture.eventRef,
            sourceSelectorId: fixture.sourceSelectorId,
            now,
        });

        expect(first.kind).toBe("admitted");
        if (first.kind !== "admitted") throw new Error("expected admitted");
        expect(McpUntrustedExternalEventEnvelopeV1Schema.parse(first.untrustedEvent)).toEqual({
            trust: "untrustedExternalEvent",
            sourceIdentity,
            eventId: "evt_001",
            name: "issues.opened",
            timestamp: "2026-12-06T11:59:55.000Z",
            data: { issueId: "ENG-42", title: "Fix flaky CI" },
            cursor: "cur_001",
            receivedAtMs: now.getTime(),
        });

        const runsAfterFirst = await db.automationRun.findMany({
            where: { automationId: fixture.automation.id },
        });
        expect(runsAfterFirst).toHaveLength(1);
        expect(runsAfterFirst[0]!.id).toBe(first.runId);
        // Persisted trigger evidence must preserve the explicit untrusted wrapper.
        const storedEvidence = JSON.parse(runsAfterFirst[0]!.triggerEvidenceEnvelope!);
        expect(storedEvidence.v.payload.trust).toBe("untrustedExternalEvent");
        expect(storedEvidence.v.payload.sourceIdentity).toBe(sourceIdentity);
        expect(storedEvidence.v.payload.eventId).toBe("evt_001");

        // Replay with identical webhook-id AND replay with a new webhook-id carrying the same eventId:
        // both must produce 0 new occurrences.
        const replaySameWebhookId = await admitSep3415StandardWebhookV1({
            headers,
            rawBody,
            signingSecrets: [SIGNING_SECRET],
            sourceIdentity,
            accountId: fixture.account.id,
            automationId: fixture.automation.id,
            triggerId: fixture.triggerId,
            triggerRevision: 1,
            eventRef: fixture.eventRef,
            sourceSelectorId: fixture.sourceSelectorId,
            now,
        });
        expect(replaySameWebhookId).toMatchObject({ kind: "duplicate", runId: first.runId });

        const replayNewWebhookId = "msg_001_retry";
        const replaySameEventId = await admitSep3415StandardWebhookV1({
            headers: {
                "webhook-id": replayNewWebhookId,
                "webhook-timestamp": webhookTimestamp,
                "webhook-signature": signStandardWebhook({
                    webhookId: replayNewWebhookId,
                    webhookTimestamp,
                    rawBody,
                }),
            },
            rawBody,
            signingSecrets: [SIGNING_SECRET],
            sourceIdentity,
            accountId: fixture.account.id,
            automationId: fixture.automation.id,
            triggerId: fixture.triggerId,
            triggerRevision: 1,
            eventRef: fixture.eventRef,
            sourceSelectorId: fixture.sourceSelectorId,
            now,
        });
        expect(replaySameEventId).toMatchObject({ kind: "duplicate", runId: first.runId });

        const runsAfterReplays = await db.automationRun.findMany({
            where: { automationId: fixture.automation.id },
        });
        expect(runsAfterReplays).toHaveLength(1);
        await expect(db.automationTriggerDisposition.findMany({
            where: { automationId: fixture.automation.id },
            select: { triggerId: true, runId: true, disposition: true },
        })).resolves.toEqual([{ triggerId: fixture.triggerId, runId: first.runId, disposition: null }]);
    });

    it("rejects invalid signatures and stale timestamps with typed refusals and 0 DB writes", async () => {
        const fixture = await seedOfflineAutomationTriggerFixture();
        const now = new Date("2026-12-06T12:00:00.000Z");
        const sourceIdentity = buildSep3415EventSourceIdentityV1({
            serverId: "linear-server",
            eventName: "issues.opened",
        });
        const rawBody = Buffer.from(
            JSON.stringify({
                eventId: "evt_bad",
                name: "issues.opened",
                timestamp: "2026-12-06T12:00:00.000Z",
                data: { issueId: "ENG-99" },
            }),
            "utf8",
        );

        const freshTs = String(Math.floor(now.getTime() / 1_000));
        const badSignatureResult = await admitSep3415StandardWebhookV1({
            headers: {
                "webhook-id": "msg_bad_sig",
                "webhook-timestamp": freshTs,
                "webhook-signature": "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
            },
            rawBody,
            signingSecrets: [SIGNING_SECRET],
            sourceIdentity,
            accountId: fixture.account.id,
            automationId: fixture.automation.id,
            triggerId: fixture.triggerId,
            triggerRevision: 1,
            eventRef: fixture.eventRef,
            sourceSelectorId: fixture.sourceSelectorId,
            now,
        });
        expect(badSignatureResult).toEqual({
            kind: "rejected",
            statusCode: 401,
            code: "webhook_signature_invalid",
        });

        const staleTs = String(Math.floor(now.getTime() / 1_000) - 301);
        const staleResult = await admitSep3415StandardWebhookV1({
            headers: {
                "webhook-id": "msg_stale",
                "webhook-timestamp": staleTs,
                "webhook-signature": signStandardWebhook({
                    webhookId: "msg_stale",
                    webhookTimestamp: staleTs,
                    rawBody,
                }),
            },
            rawBody,
            signingSecrets: [SIGNING_SECRET],
            sourceIdentity,
            accountId: fixture.account.id,
            automationId: fixture.automation.id,
            triggerId: fixture.triggerId,
            triggerRevision: 1,
            eventRef: fixture.eventRef,
            sourceSelectorId: fixture.sourceSelectorId,
            now,
        });
        expect(staleResult).toEqual({
            kind: "rejected",
            statusCode: 401,
            code: "webhook_timestamp_out_of_window",
        });

        const runs = await db.automationRun.findMany({
            where: { automationId: fixture.automation.id },
        });
        expect(runs).toHaveLength(0);
    });

    it("short-circuits before DB admission when a declarative trigger filter does not match", async () => {
        const fixture = await seedOfflineAutomationTriggerFixture();
        const now = new Date("2026-12-06T12:00:00.000Z");
        const webhookTimestamp = String(Math.floor(now.getTime() / 1_000));
        const sourceIdentity = buildSep3415EventSourceIdentityV1({
            serverId: "linear-server",
            eventName: "issues.opened",
        });
        const rawBody = Buffer.from(
            JSON.stringify({
                eventId: "evt_filtered",
                name: "issues.opened",
                timestamp: "2026-12-06T12:00:00.000Z",
                data: { severity: "low" },
            }),
            "utf8",
        );
        const webhookId = "msg_filtered";
        const result = await admitSep3415StandardWebhookV1({
            headers: {
                "webhook-id": webhookId,
                "webhook-timestamp": webhookTimestamp,
                "webhook-signature": signStandardWebhook({ webhookId, webhookTimestamp, rawBody }),
            },
            rawBody,
            signingSecrets: [SIGNING_SECRET],
            sourceIdentity,
            accountId: fixture.account.id,
            automationId: fixture.automation.id,
            triggerId: fixture.triggerId,
            triggerRevision: 1,
            eventRef: fixture.eventRef,
            sourceSelectorId: fixture.sourceSelectorId,
            filter: {
                v: 1,
                all: [{ field: "/data/severity", op: "eq", value: "critical" }],
            },
            now,
        });
        expect(result.kind).toBe("skipped");
        if (result.kind !== "skipped") throw new Error("expected skipped");
        expect(result.reason).toBe("filtered");
        expect(result.untrustedEvent.trust).toBe("untrustedExternalEvent");

        const runs = await db.automationRun.findMany({
            where: { automationId: fixture.automation.id },
        });
        expect(runs).toHaveLength(0);
    });

    it("settles a rejected preflight as a durable skipped Run and rejoins a webhook retry", async () => {
        const fixture = await seedOfflineAutomationTriggerFixture({
            v: 1,
            all: [{ field: "/data/severity", op: "eq", value: "critical" }],
        });
        const now = new Date("2026-12-06T12:00:00.000Z");
        const webhookId = "msg_preflight_rejected";
        const webhookTimestamp = String(Math.floor(now.getTime() / 1_000));
        const rawBody = Buffer.from(JSON.stringify({
            eventId: "evt_preflight_rejected",
            name: "issues.opened",
            timestamp: now.toISOString(),
            data: { severity: "low" },
        }));
        const request = {
            headers: {
                "webhook-id": webhookId,
                "webhook-timestamp": webhookTimestamp,
                "webhook-signature": signStandardWebhook({ webhookId, webhookTimestamp, rawBody }),
            },
            rawBody,
            signingSecrets: [SIGNING_SECRET],
            sourceIdentity: buildSep3415EventSourceIdentityV1({
                serverId: "linear-server",
                eventName: "issues.opened",
                inputArgs: {},
            }),
            accountId: fixture.account.id,
            automationId: fixture.automation.id,
            triggerId: fixture.triggerId,
            triggerRevision: 1,
            eventRef: fixture.eventRef,
            sourceSelectorId: fixture.sourceSelectorId,
            now,
        };

        expect(await admitSep3415StandardWebhookV1(request)).toMatchObject({ kind: "admitted" });
        expect(await admitSep3415StandardWebhookV1(request)).toMatchObject({ kind: "duplicate" });
        const runs = await db.automationRun.findMany({ where: { automationId: fixture.automation.id } });
        expect(runs).toMatchObject([{ state: "skipped", errorCode: "no_work" }]);
    });

    it("honors OQ-MCP-3 TTL renewal policy (Home sweep only when no Machine-only secret is required)", () => {
        const now = new Date("2026-12-06T12:00:00.000Z");
        const soon = new Date(now.getTime() + 5 * 60_000).toISOString();
        const farFuture = new Date(now.getTime() + 48 * 60 * 60_000).toISOString();

        expect(
            evaluateSep3415WebhookSubscriptionRenewalV1({
                subscriptionId: "sub_1",
                expiresAt: undefined,
                requiresMachineOnlySecret: false,
                now,
            }),
        ).toEqual({ kind: "fresh" });

        expect(
            evaluateSep3415WebhookSubscriptionRenewalV1({
                subscriptionId: "sub_1",
                expiresAt: farFuture,
                requiresMachineOnlySecret: false,
                now,
            }),
        ).toEqual({ kind: "fresh" });

        expect(
            evaluateSep3415WebhookSubscriptionRenewalV1({
                subscriptionId: "sub_home",
                expiresAt: soon,
                requiresMachineOnlySecret: false,
                now,
            }),
        ).toEqual({
            kind: "renewOnHomeSweep",
            subscriptionId: "sub_home",
            expiresAt: soon,
        });

        expect(
            evaluateSep3415WebhookSubscriptionRenewalV1({
                subscriptionId: "sub_machine_secret",
                expiresAt: soon,
                requiresMachineOnlySecret: true,
                now,
            }),
        ).toEqual({
            kind: "warnAndRenewOnNextMachineOnline",
            subscriptionId: "sub_machine_secret",
            expiresAt: soon,
            warningCode: "mcp_webhook_subscription_expiring_machine_required",
        });
    });

    it("produces the canonical protocol sourceIdentity shared with CLI and accepts mixed-case Standard Webhooks headers", async () => {
        const fixture = await seedOfflineAutomationTriggerFixture();
        const now = new Date("2026-12-06T12:10:00.000Z");
        const webhookTimestamp = String(Math.floor(now.getTime() / 1_000));
        const sourceIdentity = buildSep3415EventSourceIdentityV1({
            serverId: "  linear-server ",
            eventName: " issues.opened ",
            inputArgs: { b: 2, a: 1, ignored: undefined },
        });
        expect(sourceIdentity).toBe('{"eventName":"issues.opened","input":{"a":1,"b":2},"serverId":"linear-server"}');

        const rawBody = Buffer.from(
            JSON.stringify({
                eventId: "evt_mixed_case_1",
                name: "issues.opened",
                timestamp: now.toISOString(),
                data: { issueId: "LIN-99" },
            }),
            "utf8",
        );
        const webhookId = "msg_mixed_case_1";
        const signature = signStandardWebhook({ webhookId, webhookTimestamp, rawBody });

        const result = await admitSep3415StandardWebhookV1({
            headers: {
                "Webhook-Id": webhookId,
                "Webhook-Timestamp": webhookTimestamp,
                "Webhook-Signature": signature,
            },
            rawBody,
            signingSecrets: [SIGNING_SECRET],
            sourceIdentity,
            accountId: fixture.account.id,
            automationId: fixture.automation.id,
            triggerId: fixture.triggerId,
            triggerRevision: 1,
            eventRef: fixture.eventRef,
            sourceSelectorId: fixture.sourceSelectorId,
            now,
        });
        expect(result.kind).toBe("admitted");
    });

    it("admits an MCP webhook event into one Run with the same occurrence identity as Machine delivery", async () => {
        const fixture = await seedOfflineAutomationTriggerFixture();
        const sourceIdentity = buildSep3415EventSourceIdentityV1({
            serverId: "linear-server",
            eventName: "issues.opened",
            inputArgs: { team: "ENG" },
        });
        const opaqueRouteId = `opaque_sep3415_${randomUUID()}`;
        const endpointId = formatPluginWebhookEndpointIdV1(randomBytes(16));
        const route = await db.pluginWebhookRoute.create({
            data: {
                opaqueRouteId,
                routingKind: "accountEndpoint",
                verifierKind: "standard_webhooks_v1",
                enabled: true,
                policyVersion: 1,
            },
            select: { id: true },
        });
        await db.pluginWebhookEndpoint.create({
            data: {
                id: endpointId,
                accountId: fixture.account.id,
                pluginId: "happier.mcp.events",
                webhookContributionId: "sep3415-standard-webhook",
                handlerActionId: "happier.mcp.events/ingest",
                sourceInstanceId: sourceIdentity,
                setupKind: "accountEndpointV1",
                routeId: route.id,
                routingKind: "accountEndpoint",
                routingPolicy: { sep3415Subscription: {
                    v: 1, subscriptionId: "sub_signed_route", eventName: "issues.opened",
                    callbackUrl: `https://home.happier.example/v1/plugins/webhooks/${opaqueRouteId}`,
                    requiresMachineOnlySecret: false,
                } },
                enabled: true,
                revision: 1,
                targetMachineId: fixture.machineId,
                targetMachineInstallationId: `inst_${randomUUID()}`,
                targetMaterializationId: `mat_${randomUUID()}`,
                targetPluginVersion: "1.0.0",
            },
        });
        await db.pluginWebhookRoute.update({
            where: { id: route.id },
            data: { accountEndpointId: endpointId },
        });
        await createInitialPluginWebhookCredentialV1({
            routeId: route.id,
            credentialVersionId: `cred_${randomUUID()}`,
            secret: SIGNING_SECRET,
        });
        await db.automationTrigger.update({
            where: { id: fixture.triggerId },
            data: { webhookEndpointId: endpointId },
        });

        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerPluginWebhookIngressRoute(app as never, {
            env: {
                HAPPIER_FEATURE_PLUGINS__ENABLED: "1",
                HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            } as NodeJS.ProcessEnv,
            processAdmission: createPluginWebhookProcessAdmissionV1({
                maxRequests: 4,
                maxWorkingBytes: chargePluginWebhookWorkingBytesV1(4_096),
            }),
            distributedAdmission: { acquire: async () => ({ ok: true as const, release: async () => {} }) },
        });
        await app.ready();

        try {
            const webhookTimestamp = String(Math.floor(Date.now() / 1_000));
            const event = {
                eventId: "evt_http_route_001",
                name: "issues.opened",
                timestamp: new Date().toISOString(),
                data: { issueId: "ENG-777", title: "Public route SEP-3415 ingress" },
                cursor: "cur_http_1",
            };
            const rawBody = Buffer.from(JSON.stringify(event));
            const postSigned = async (webhookId: string, body: Buffer = rawBody, overrideSig?: string, timestamp = webhookTimestamp) =>
                await app.inject({
                    method: "POST",
                    url: `/v1/plugins/webhooks/${opaqueRouteId}`,
                    headers: {
                        "content-type": "application/json",
                        "content-length": String(body.byteLength),
                        "webhook-id": webhookId,
                        "webhook-timestamp": timestamp,
                        "webhook-signature": overrideSig ?? signStandardWebhook({ webhookId, webhookTimestamp: timestamp, rawBody: body }),
                    },
                    payload: body,
                });

            // 1. Invalid signature is rejected with 401 and 0 runs admitted.
            const badSigRes = await postSigned("msg_http_bad", rawBody, "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=");
            expect(badSigRes.statusCode).toBe(401);
            expect((await postSigned("msg_http_stale", rawBody, undefined, String(Number(webhookTimestamp) - 301))).statusCode).toBe(401);
            expect(await db.automationRun.findMany({ where: { automationId: fixture.automation.id } })).toHaveLength(0);

            // 2. Valid signed SEP-3415 event admits 1 AutomationRun even with the Machine offline.
            const firstRes = await postSigned("msg_http_1");
            expect(firstRes.statusCode).toBe(202);
            const runsAfterFirst = await db.automationRun.findMany({ where: { automationId: fixture.automation.id } });
            expect(runsAfterFirst).toHaveLength(1);
            const storedEvidence = JSON.parse(runsAfterFirst[0]!.triggerEvidenceEnvelope!);
            expect(storedEvidence.v.payload.trust).toBe("untrustedExternalEvent");
            expect(storedEvidence.v.payload.sourceIdentity).toBe(sourceIdentity);
            expect(storedEvidence.v.payload.eventId).toBe("evt_http_route_001");
            expect(storedEvidence.v.occurrenceId).toBe(buildSep3415EventDedupeKeyV1(sourceIdentity, "evt_http_route_001"));

            // 3. Replaying the same event (both same webhook-id and a new webhook-id with same eventId)
            // returns 202 and converges idempotently with 0 new runs.
            const replaySameId = await postSigned("msg_http_1");
            expect(replaySameId.statusCode).toBe(202);
            const replayNewWebhookId = await postSigned("msg_http_1_retry");
            expect(replayNewWebhookId.statusCode).toBe(202);
            const deliveryFromAnotherCheckpoint = Buffer.from(JSON.stringify({ ...event, cursor: "alternate-cursor" }));
            expect((await postSigned("msg_http_1_retry_at_new_cursor", deliveryFromAnotherCheckpoint)).statusCode).toBe(202);
            const conflictingProviderEvent = Buffer.from(JSON.stringify({ ...event, cursor: "unadmitted-cursor", data: { issueId: "OTHER" } }));
            expect((await postSigned("msg_http_1_retry_with_different_event", conflictingProviderEvent)).statusCode).toBe(503);
            const runsAfterReplays = await db.automationRun.findMany({ where: { automationId: fixture.automation.id } });
            expect(runsAfterReplays).toHaveLength(1);
            const checkpoint = await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: endpointId }, select: { routingPolicy: true } });
            expect(checkpoint.routingPolicy).toHaveProperty("sep3415ReplayCursor", "alternate-cursor");

            // 4. Malformed SEP-3415 event body returns 400 with 0 new runs.
            const badBody = Buffer.from(JSON.stringify({ notAnEvent: true }), "utf8");
            const badBodyRes = await postSigned("msg_http_bad_body", badBody);
            expect(badBodyRes.statusCode).toBe(400);
            expect(await db.automationRun.findMany({ where: { automationId: fixture.automation.id } })).toHaveLength(1);
        } finally {
            await app.close();
        }
    });

    it("MCP-R3: enforces canonical preflightFilter, overlapPolicy, freshness, source binding, and malformed/E2EE fail-closed via automationEventAdmissionService", async () => {
        const seedHttpEndpoint = async (opts: Readonly<{
            encryptionMode?: "plain" | "e2ee";
            definitionEnvelope?: string | null;
            definitionOverrides?: Record<string, unknown>;
            observationStartsAt?: Date;
            sourceIdentity?: string;
        }> = {}) => {
            const account = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: opts.encryptionMode ?? "plain" },
            });
            const machineId = randomUUID();
            await db.machine.create({
                data: {
                    id: machineId,
                    accountId: account.id,
                    metadata: "{}",
                    active: false,
                    lastActiveAt: new Date("2026-12-01T00:00:00.000Z"),
                },
            });
            const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
                v: 2,
                templateVersion: 1,
                triggerEvidence: null,
                workflow: {
                    t: "plain",
                    v: { workspace: { directory: "/repo" }, executionTarget: { kind: "session" } },
                },
            });
            if (recipe.kind !== "available") throw new Error("workflow_recipe_invalid");
            const automation = await db.automation.create({
                data: {
                    accountId: account.id,
                    name: "SEP-3415 Canonical Admission Test",
                    enabled: true,
                    templateCiphertext: recipe.serialized,
                    templateVersion: 1,
                    workflowDefinitionId: "builtin:keep-going",
                },
            });
            await db.automationAssignment.create({
                data: { automationId: automation.id, machineId, enabled: true },
            });
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
            const eventRef = { pluginId: "happier.mcp.events", localId: "mcp-event" };
            const sourceIdentity = opts.sourceIdentity ?? buildSep3415EventSourceIdentityV1({
                serverId: "linear-server",
                eventName: "issues.opened",
            });
            const opaqueRouteId = `opaque_sep3415_r3_${randomUUID()}`;
            const endpointId = formatPluginWebhookEndpointIdV1(randomBytes(16));
            const route = await db.pluginWebhookRoute.create({
                data: {
                    opaqueRouteId,
                    routingKind: "accountEndpoint",
                    verifierKind: "standard_webhooks_v1",
                    enabled: true,
                    policyVersion: 1,
                },
                select: { id: true },
            });
            await db.pluginWebhookEndpoint.create({
                data: {
                    id: endpointId,
                    accountId: account.id,
                    pluginId: "happier.mcp.events",
                    webhookContributionId: "sep3415-standard-webhook",
                    handlerActionId: "happier.mcp.events/ingest",
                    sourceInstanceId: sourceIdentity,
                    setupKind: "accountEndpointV1",
                    routeId: route.id,
                    routingKind: "accountEndpoint",
                    enabled: true,
                    revision: 1,
                    targetMachineId: machineId,
                    targetMachineInstallationId: `inst_${randomUUID()}`,
                    targetMaterializationId: `mat_${randomUUID()}`,
                    targetPluginVersion: "1.0.0",
                },
            });
            await db.pluginWebhookRoute.update({
                where: { id: route.id },
                data: { accountEndpointId: endpointId },
            });
            await createInitialPluginWebhookCredentialV1({
                routeId: route.id,
                credentialVersionId: `cred_${randomUUID()}`,
                secret: SIGNING_SECRET,
            });
            const definitionEnvelope = opts.definitionEnvelope !== undefined
                ? opts.definitionEnvelope
                : JSON.stringify(
                    sealAutomationTriggerDefinitionStoredEnvelopeV1({
                        mode: "plain",
                        binding: {
                            v: 1,
                            automationId: automation.id,
                            triggerId,
                            triggerRevision: 1,
                            triggerKind: "pluginEvent",
                            eventRef,
                            sourceSelectorId,
                        },
                        definition: {
                            v: 1,
                            sourceInstanceId: sourceIdentity,
                            sourceConfig: { serverId: "linear-server", event: "issues.opened" },
                            displayLabel: "MCP event",
                            filter: null,
                            maximumObservationAgeMs: null,
                            ...opts.definitionOverrides,
                        } as never,
                    }),
                );
            await db.automationTrigger.create({
                data: {
                    id: triggerId,
                    automationId: automation.id,
                    kind: "pluginEvent",
                    enabled: true,
                    revision: 1,
                    eventPluginId: eventRef.pluginId,
                    eventLocalId: eventRef.localId,
                    sourceSelectorId,
                    sourceContractVersion: 1,
                    observationTransport: "durablePush",
                    webhookEndpointId: endpointId,
                    observationStartsAt: opts.observationStartsAt ?? new Date("2026-12-01T00:00:00.000Z"),
                    definitionEnvelope,
                },
            });
            return { account, automation, triggerId, opaqueRouteId, endpointId, sourceIdentity };
        };

        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerPluginWebhookIngressRoute(app as never, {
            env: {
                HAPPIER_FEATURE_PLUGINS__ENABLED: "1",
                HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
            } as NodeJS.ProcessEnv,
            processAdmission: createPluginWebhookProcessAdmissionV1({
                maxRequests: 16,
                maxWorkingBytes: chargePluginWebhookWorkingBytesV1(16_384),
            }),
            distributedAdmission: { acquire: async () => ({ ok: true as const, release: async () => {} }) },
        });
        await app.ready();

        const postEvent = async (opaqueRouteId: string, event: Record<string, unknown>, webhookId = `msg_${randomUUID()}`) => {
            const nowSec = String(Math.floor(Date.now() / 1_000));
            const rawBody = Buffer.from(JSON.stringify(event), "utf8");
            return await app.inject({
                method: "POST",
                url: `/v1/plugins/webhooks/${opaqueRouteId}`,
                headers: {
                    "content-type": "application/json",
                    "content-length": String(rawBody.byteLength),
                    "webhook-id": webhookId,
                    "webhook-timestamp": nowSec,
                    "webhook-signature": signStandardWebhook({ webhookId, webhookTimestamp: nowSec, rawBody }),
                },
                payload: rawBody,
            });
        };

        try {
            // 1. D.1 preflightFilter rejection -> one terminal skipped Run
            const preflightFixture = await seedHttpEndpoint({
                definitionOverrides: {
                    preflightFilter: { v: 1, all: [{ field: "/data/severity", op: "eq", value: "critical" }] },
                },
            });
            const preflightRejectRes = await postEvent(preflightFixture.opaqueRouteId, {
                eventId: "evt_preflight_reject",
                name: "issues.opened",
                timestamp: new Date().toISOString(),
                data: { severity: "low" },
            });
            expect(preflightRejectRes.statusCode).toBe(202);
            expect(await db.automationRun.findMany({ where: { automationId: preflightFixture.automation.id } }))
                .toMatchObject([{ state: "skipped", errorCode: "no_work" }]);

            // Matching preflightFilter admits 1 run
            const preflightMatchRes = await postEvent(preflightFixture.opaqueRouteId, {
                eventId: "evt_preflight_match",
                name: "issues.opened",
                timestamp: new Date().toISOString(),
                data: { severity: "critical" },
            });
            expect(preflightMatchRes.statusCode).toBe(202);
            expect(await db.automationRun.findMany({ where: { automationId: preflightFixture.automation.id, state: "queued" } })).toHaveLength(1);

            // 2. overlapPolicy skip_duplicate -> 2nd distinct event while 1st run is active admits 0 new runs
            const overlapFixture = await seedHttpEndpoint({
                definitionOverrides: { overlapPolicy: "skip_duplicate" },
            });
            await postEvent(overlapFixture.opaqueRouteId, {
                eventId: "evt_overlap_1",
                name: "issues.opened",
                timestamp: new Date().toISOString(),
                data: {},
            });
            expect(await db.automationRun.findMany({ where: { automationId: overlapFixture.automation.id } })).toHaveLength(1);
            await postEvent(overlapFixture.opaqueRouteId, {
                eventId: "evt_overlap_2",
                name: "issues.opened",
                timestamp: new Date().toISOString(),
                data: {},
            });
            expect(await db.automationRun.findMany({ where: { automationId: overlapFixture.automation.id } })).toHaveLength(1);

            // 3. Malformed definitionEnvelope fails closed (temporarilyUnavailable -> HTTP 503, not 202)
            const malformedFixture = await seedHttpEndpoint({
                definitionEnvelope: "{not valid json",
            });
            const malformedRes = await postEvent(malformedFixture.opaqueRouteId, {
                eventId: "evt_malformed_def",
                name: "issues.opened",
                timestamp: new Date().toISOString(),
                data: {},
            });
            expect(malformedRes.statusCode).toBe(503);
            expect(await db.automationRun.findMany({ where: { automationId: malformedFixture.automation.id } })).toHaveLength(0);

            // 3b. Ineligible admission (noEnabledAssignment) returns HTTP 503 instead of silent 202
            const noAssignmentFixture = await seedHttpEndpoint({});
            await db.automationAssignment.updateMany({
                where: { automationId: noAssignmentFixture.automation.id },
                data: { enabled: false },
            });
            const noAssignmentRes = await postEvent(noAssignmentFixture.opaqueRouteId, {
                eventId: "evt_no_assignment",
                name: "issues.opened",
                timestamp: new Date().toISOString(),
                data: {},
            });
            expect(noAssignmentRes.statusCode).toBe(503);
            expect(await db.automationRun.findMany({ where: { automationId: noAssignmentFixture.automation.id } })).toHaveLength(0);

            // 4. E2EE account fails closed (503) -> 0 runs admitted
            const e2eeFixture = await seedHttpEndpoint({
                encryptionMode: "e2ee",
                definitionEnvelope: JSON.stringify({ t: "encrypted", c: "ciphertext" }),
            });
            const e2eeRes = await postEvent(e2eeFixture.opaqueRouteId, {
                eventId: "evt_e2ee",
                name: "issues.opened",
                timestamp: new Date().toISOString(),
                data: {},
            });
            expect(e2eeRes.statusCode).toBe(503);
            expect(await db.automationRun.findMany({ where: { automationId: e2eeFixture.automation.id } })).toHaveLength(0);

            // 5. Freshness (maximumObservationAgeMs) -> stale event admits 0 runs
            const freshnessFixture = await seedHttpEndpoint({
                definitionOverrides: { maximumObservationAgeMs: 60_000 },
            });
            await postEvent(freshnessFixture.opaqueRouteId, {
                eventId: "evt_stale_freshness",
                name: "issues.opened",
                timestamp: new Date(Date.now() - 10 * 60_000).toISOString(),
                data: {},
            });
            expect(await db.automationRun.findMany({ where: { automationId: freshnessFixture.automation.id } })).toHaveLength(0);

            // 6. Mismatched webhookRoutingSourceInstanceId -> 0 runs admitted
            const mismatchFixture = await seedHttpEndpoint({
                definitionOverrides: { webhookRoutingSourceInstanceId: "other:source:instance" },
            });
            await postEvent(mismatchFixture.opaqueRouteId, {
                eventId: "evt_source_mismatch",
                name: "issues.opened",
                timestamp: new Date().toISOString(),
                data: {},
            });
            expect(await db.automationRun.findMany({ where: { automationId: mismatchFixture.automation.id } })).toHaveLength(0);
        } finally {
            await app.close();
        }
    });

    it("MCP-C2/R4: provisions webhook endpoint via setupSep3415WebhookSubscriptionV1, accepts signed POST offline, and runs OQ-MCP-3 TTL renewal sweep", async () => {
        const fixtureHome = await seedOfflineAutomationTriggerFixture();
        const fixtureMachineSecret = await seedOfflineAutomationTriggerFixture();
        const now = new Date("2026-12-09T10:00:00.000Z");
        const soonExpiresAt = new Date(now.getTime() + 5 * 60_000).toISOString();
        const extendedExpiresAt = new Date(now.getTime() + 24 * 60 * 60_000).toISOString();

        let capturedSecret = "";
        const homeSub = await setupSep3415WebhookSubscriptionV1({
            accountId: fixtureHome.account.id,
            automationId: fixtureHome.automation.id,
            triggerId: fixtureHome.triggerId,
            triggerRevision: 1,
            serverId: "linear-server",
            eventName: "issues.opened",
            inputArgs: { label: "automation-test-label-".repeat(10) },
            publicBaseUrl: "https://home.happier.example",
            ttlMs: 3_600_000,
            subscribe: async (req) => {
                capturedSecret = req.signingSecret;
                expect(req.callbackUrl).toMatch(/^https:\/\/home\.happier\.example\/v1\/plugins\/webhooks\/opaque_sep3415_/u);
                return { subscription: { id: "sub_home_renew_1", refreshBefore: soonExpiresAt }, requiresMachineOnlySecret: false };
            },
        });
        expect(homeSub.subscriptionId).toBe("sub_home_renew_1");
        const storedSource = await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: homeSub.endpointId }, select: { sourceInstanceId: true } });
        expect(storedSource.sourceInstanceId).toMatch(/^[A-Za-z0-9_-]{43}$/u);
        expect(capturedSecret.startsWith("whsec_")).toBe(true);

        const machineSub = await setupSep3415WebhookSubscriptionV1({
            accountId: fixtureMachineSecret.account.id,
            automationId: fixtureMachineSecret.automation.id,
            triggerId: fixtureMachineSecret.triggerId,
            triggerRevision: 1,
            serverId: "linear-server",
            eventName: "issues.opened",
            publicBaseUrl: "https://home.happier.example",
            ttlMs: 3_600_000,
            subscribe: async () => ({ subscription: { id: "sub_machine_warn_1", refreshBefore: soonExpiresAt }, requiresMachineOnlySecret: true }),
        });
        expect(machineSub.subscriptionId).toBe("sub_machine_warn_1");

        // Run the Home maintenance sweep: renews Home-eligible endpoint and warns Machine-secret endpoint.
        const renewedIds: string[] = [];
        const sweep = await sweepSep3415WebhookSubscriptionRenewalsV1({
            now,
            renewSubscription: async (input) => {
                renewedIds.push(input.subscriptionId);
                return { expiresAt: extendedExpiresAt };
            },
        });
        expect(sweep.examined).toBeGreaterThanOrEqual(2);
        expect(renewedIds).toContain("sub_home_renew_1");
        expect(renewedIds).not.toContain("sub_machine_warn_1");
        expect(sweep.renewed).toBeGreaterThanOrEqual(1);
        expect(sweep.warned).toBeGreaterThanOrEqual(1);

        const warnedEndpoint = await db.pluginWebhookEndpoint.findUnique({
            where: { id: machineSub.endpointId },
            select: { routingPolicy: true },
        });
        expect(warnedEndpoint?.routingPolicy).toMatchObject({
            sep3415Subscription: {
                subscriptionId: "sub_machine_warn_1",
                warningCode: "mcp_webhook_subscription_expiring_machine_required",
            },
        });
    });

    it("keeps the refreshed expiry when a previously started Home sweep finishes after Machine reconnect", async () => {
        const home = await seedOfflineAutomationTriggerFixture();
        const machine = await seedOfflineAutomationTriggerFixture();
        const target = { accountId: machine.account.id, machineId: machine.machineId, installationId: "declaring-installation" };
        const expiry = new Date(Date.now() + 60_000).toISOString();
        const refreshedExpiry = new Date(Date.now() + 3_600_000).toISOString();
        const setup = async (fixture: typeof machine, requiresMachineOnlySecret: boolean) => await setupSep3415WebhookSubscriptionV1({
            accountId: fixture.account.id, automationId: fixture.automation.id, triggerId: fixture.triggerId, triggerRevision: 1,
            serverId: "linear-server", eventName: "issues.opened", publicBaseUrl: "https://home.happier.example",
            ...(requiresMachineOnlySecret ? { target: { ...target, materializationId: "declaring-materialization" } } : {}),
            subscribe: async () => ({
                subscription: { id: fixture.triggerId, refreshBefore: expiry }, requiresMachineOnlySecret,
            }),
        });
        const homeSubscription = await setup(home, false);
        const machineSubscription = await setup(machine, true);

        await sweepSep3415WebhookSubscriptionRenewalsV1({
            renewSubscription: async ({ endpointId }) => {
                if (endpointId === homeSubscription.endpointId) {
                    // This independent provider call keeps the sweep's older warning snapshot in flight.
                    await renewManagedSep3415WebhooksOnMachineOnline({
                        target, forward: async () => ({
                            kind: "subscribedSep3415", subscription: { id: machine.triggerId, refreshBefore: refreshedExpiry },
                            requiresMachineOnlySecret: true,
                        }),
                    });
                }
                return { expiresAt: refreshedExpiry };
            },
        });

        const endpoint = await db.pluginWebhookEndpoint.findUniqueOrThrow({ where: { id: machineSubscription.endpointId } });
        expect(endpoint.routingPolicy).toMatchObject({ sep3415Subscription: { expiresAt: refreshedExpiry } });
        expect(endpoint.routingPolicy).not.toHaveProperty("sep3415Subscription.warningCode");
    });

    it.each([
        ["the default policy", {}],
        ["an explicit dry run", { HAPPIER_SERVER_RETENTION__DRY_RUN: "true" }],
    ] as const)("W4D-R7: scheduled Home maintenance renews expiring subscriptions under %s", async (_label, env) => {
        const fixture = await seedOfflineAutomationTriggerFixture();
        const now = new Date("2026-12-09T14:00:00.000Z");
        const soonExpiresAt = new Date(now.getTime() + 5 * 60_000).toISOString();
        const extendedExpiresAt = new Date(now.getTime() + 24 * 60 * 60_000).toISOString();

        let capturedSigningSecret = "";
        const setup = await setupSep3415WebhookSubscriptionV1({
            accountId: fixture.account.id,
            automationId: fixture.automation.id,
            triggerId: fixture.triggerId,
            triggerRevision: 1,
            serverId: "linear-http-renew",
            eventName: "issues.updated",
            inputArgs: { team: "ENG" },
            publicBaseUrl: "https://home.happier.example",
            ttlMs: 3_600_000,
            subscribe: async (req) => {
                capturedSigningSecret = req.signingSecret;
                return {
                    subscription: { id: "sub_intrinsic_renew_1", refreshBefore: soonExpiresAt, cursor: "initial-watermark" },
                    requiresMachineOnlySecret: false,
                    homeRenewalUrl: "https://mcp.linear.example/mcp",
                };
            },
        });

        const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
            expect(String(url)).toBe("https://mcp.linear.example/mcp");
            expect(new Headers(init?.headers).get("mcp-protocol-version")).toBe(MCP_PROTOCOL_VERSION_2026_07_28);
            expect(new Headers(init?.headers).get("mcp-method")).toBe("events/subscribe");
            const payload = JSON.parse(String(init?.body ?? "{}")) as {
                id: string;
                method?: string;
                params?: {
                    _meta?: Record<string, unknown>;
                    name?: string;
                    arguments?: Record<string, unknown>;
                    delivery?: { mode?: string; url?: string; secret?: string };
                    cursor?: string;
                };
            };
            expect(payload.method).toBe("events/subscribe");
            expect(payload.params?._meta?.[MCP_PROTOCOL_VERSION_META_KEY]).toBe(MCP_PROTOCOL_VERSION_2026_07_28);
            expect(payload.params?.name).toBe("issues.updated");
            expect(payload.params?.arguments).toEqual({ team: "ENG" });
            expect(payload.params?.cursor).toBe("initial-watermark");
            expect(payload.params?.delivery).toEqual({
                mode: "webhook",
                url: setup.callbackUrl,
                secret: capturedSigningSecret,
            });
            const response = {
                jsonrpc: "2.0", id: payload.id,
                result: { resultType: "complete", id: "sub_intrinsic_renew_2", refreshBefore: extendedExpiresAt, cursor: "renewal-watermark" },
            };
            return _label === "the default policy"
                ? Response.json(response)
                : new Response(`data: ${JSON.stringify(response)}\n\n`, { headers: { "content-type": "text/event-stream" } });
        });

        try {
            expect(await runRetentionDryRun({ env, now })).toMatchObject({ status: "ok" });
            expect(fetchSpy).not.toHaveBeenCalled();
            const result = await runRetentionSweep({ policy: readRetentionPolicyFromEnv(env), env, now, scheduled: true });
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            expect(result.byRule.sep3415WebhookSubscriptionRenewal).toBe(0);

            const updated = await db.pluginWebhookEndpoint.findUnique({
                where: { id: setup.endpointId },
                select: { routingPolicy: true },
            });
            expect(updated?.routingPolicy).toMatchObject({
                sep3415ReplayCursor: "renewal-watermark",
                sep3415Subscription: {
                    subscriptionId: "sub_intrinsic_renew_2",
                    expiresAt: extendedExpiresAt,
                    renewedAt: now.toISOString(),
                },
            });
        } finally {
            fetchSpy.mockRestore();
        }
    });

    it("W5C-R7-WEBHOOK: echoes signed Beta verification challenges with HTTP 200 and 0 DB runs", async () => {
        const fixture = await seedOfflineAutomationTriggerFixture();
        const now = new Date();
        let capturedSecret = "";
        const setup = await setupSep3415WebhookSubscriptionV1({
            accountId: fixture.account.id,
            automationId: fixture.automation.id,
            triggerId: fixture.triggerId,
            triggerRevision: 1,
            serverId: "linear-challenge-server",
            eventName: "issues.opened",
            publicBaseUrl: "https://home.happier.example",
            subscribe: async (req) => {
                capturedSecret = req.signingSecret;
                return { subscription: { id: "sub_challenge_1" }, requiresMachineOnlySecret: false };
            },
        });
        const keyBytes = Buffer.from(capturedSecret.slice("whsec_".length), "base64");
        const challengeBody = Buffer.from(JSON.stringify({
            type: "verification",
            challenge: "beta-challenge-token-9876",
        }), "utf8");
        const webhookTimestamp = String(Math.floor(now.getTime() / 1_000));
        const webhookId = "msg_challenge_1";
        const signature = signStandardWebhook({
            keyBytes,
            webhookId,
            webhookTimestamp,
            rawBody: challengeBody,
        });

        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        registerPluginWebhookIngressRoute(app as never, {
            env: {
                HAPPIER_FEATURE_PLUGINS__ENABLED: "1",
                HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: "1",
                HAPPIER_SERVER_IDENTITY_ID: SERVER_IDENTITY_ID,
            } as NodeJS.ProcessEnv,
            processAdmission: createPluginWebhookProcessAdmissionV1({
                maxRequests: 4,
                maxWorkingBytes: chargePluginWebhookWorkingBytesV1(4_096),
            }),
            distributedAdmission: { acquire: async () => ({ ok: true as const, release: async () => {} }) },
        });
        await app.ready();
        try {
            const res = await app.inject({
                method: "POST",
                url: `/v1/plugins/webhooks/${setup.opaqueRouteId}`,
                headers: {
                    "content-type": "application/json",
                    "content-length": String(challengeBody.byteLength),
                    "webhook-id": webhookId,
                    "webhook-timestamp": webhookTimestamp,
                    "webhook-signature": signature,
                },
                payload: challengeBody,
            });
            expect(res.statusCode).toBe(200);
            expect(res.headers["cache-control"]).toBe("no-store");
            expect(res.json()).toEqual({ challenge: "beta-challenge-token-9876" });
            const runs = await db.automationRun.findMany({ where: { automationId: fixture.automation.id } });
            expect(runs).toHaveLength(0);
        } finally {
            await app.close();
        }
    });
});
