import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { InjectOptions } from "fastify";

import { HOME_MONITOR_PLACEMENT_SET_ACTION_ID_V1 } from "@happier-dev/protocol/actions/actionIds";
import {
    HOSTED_DATA_VIEW_PUBLISH_PATH_V1,
    HOSTED_DATA_VIEW_RESULT_PATH_V1,
} from "@happier-dev/protocol/dataViews/hostedDataViewActionsV1";
import { SESSION_DRAFT_ROUTE_MUTATE } from "@happier-dev/protocol/drafts/sessionDrafts";
import { SESSION_DRAFT_V2_ROUTE_MUTATE } from "@happier-dev/protocol/drafts/sessionDraftsV2";
import { PLUGIN_WEBHOOK_DELIVERY_WAKE_READ_HTTP_PATH_V1 } from "@happier-dev/protocol/plugins/webhooks/statusV1";

import { registerSessionDraftRoutes } from "@/app/account/sessionDrafts/registerSessionDraftRoutes";
import { homeDomainActionPathForMethod } from "@/app/api/routes/actions/homeDomainActionRoute";
import { automationRoutes } from "@/app/api/routes/automations/automationRoutes";
import { registerPluginWebhookEndpointRoutes } from "@/app/api/routes/plugins/webhooks/registerPluginWebhookEndpointRoutes";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerAccountPetLibraryRoutes } from "@/app/pets/accountPetLibraryRoutes";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { FEATURE_ENV_KEYS } from "./featureEnvSchema";
import { createServerFeatureGatedRouteApp } from "./serverFeatureGate";

const draftPayload = {
    address: { kind: "session", sessionId: "missing-session" },
    expectedRevision: 0,
    content: null,
};
const routes = [
    {
        name: "V1 draft mutation",
        request: { method: "POST", url: SESSION_DRAFT_ROUTE_MUTATE, payload: draftPayload },
        enabledStatus: 404,
        enabledBody: { error: "session_unavailable" },
    },
    {
        name: "V2 draft mutation",
        request: { method: "POST", url: SESSION_DRAFT_V2_ROUTE_MUTATE, payload: draftPayload },
        enabledStatus: 404,
        enabledBody: { error: "session_unavailable" },
    },
    {
        name: "hosted Data View result",
        request: { method: "GET", url: HOSTED_DATA_VIEW_RESULT_PATH_V1.replace(":runId", "missing-run") },
        enabledStatus: 404,
        enabledBody: { ok: false, code: "data_view_result_not_found" },
    },
    {
        name: "hosted Data View publication",
        request: {
            method: "POST", url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1,
            payload: {
                id: "unpublished-view", viewArtifactId: "fixture-artifact", viewRevision: 1,
                sourceJson: JSON.stringify({ kind: "analytics_view", definition: { operation: "overview", input: {} } }),
                consent: { cloudMayReadSource: false },
            },
        },
        enabledStatus: 403,
        enabledBody: { ok: false, code: "data_view_consent_required" },
    },
    {
        name: "hosted Data View metadata",
        request: { method: "GET", url: "/v3/data-views/hosted/missing-view" },
        enabledStatus: 404,
        enabledBody: { ok: false, code: "data_view_not_found" },
    },
    {
        name: "Home monitor placement",
        request: {
            method: "POST", url: homeDomainActionPathForMethod(HOME_MONITOR_PLACEMENT_SET_ACTION_ID_V1, "POST"),
            payload: { placement: "disabled", automationId: "missing-workflow", triggerId: "missing-trigger", expectedRevision: 0 },
        },
        enabledStatus: 404,
        enabledBody: { ok: false, error: "not_found" },
    },
    {
        name: "plugin webhook delivery wake",
        request: {
            method: "POST", url: PLUGIN_WEBHOOK_DELIVERY_WAKE_READ_HTTP_PATH_V1,
            payload: { deliveryId: "missing-delivery" },
        },
        enabledStatus: 404,
        enabledBody: { error: "delivery_not_found" },
    },
    {
        name: "account pet deletion",
        request: { method: "DELETE", url: "/v1/account/pets/missing-pet" },
        enabledStatus: 404,
        enabledBody: { ok: false, errorCode: "not_found", error: "not_found" },
    },
] satisfies Array<{ name: string; request: InjectOptions; enabledStatus: number; enabledBody: object }>;

let harness: LightSqliteHarness;
let app: ReturnType<typeof createAuthenticatedTestApp>;
let accountId: string;

beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: "happier-gate-route-responses-", initFiles: false });
    accountId = (await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } })).id;
    app = createAuthenticatedTestApp();
    registerSessionDraftRoutes(app);
    automationRoutes(app);
    registerPluginWebhookEndpointRoutes(app);
    registerAccountPetLibraryRoutes(createServerFeatureGatedRouteApp(app, "pets.sync"));
    await app.ready();
});

afterAll(async () => {
    try {
        await app?.close();
    } finally {
        await harness?.close();
    }
});

describe.each([{ state: "enabled", value: "1" }, { state: "disabled", value: "0" }])("$state feature", ({ value }) => {
    it.each(routes)("serializes the refusal for $name", async ({ request, enabledStatus, enabledBody }) => {
        vi.stubEnv("HAPPIER_BUILD_FEATURES_ALLOW", undefined);
        vi.stubEnv("HAPPIER_BUILD_FEATURES_DENY", undefined);
        vi.stubEnv(FEATURE_ENV_KEYS.sessionsDraftsEnabled, value);
        vi.stubEnv(FEATURE_ENV_KEYS.workflowsEnabled, value);
        vi.stubEnv(FEATURE_ENV_KEYS.pluginsEnabled, "1");
        vi.stubEnv(FEATURE_ENV_KEYS.pluginsWebhooksEnabled, value);
        vi.stubEnv(FEATURE_ENV_KEYS.petsCompanionEnabled, "1");
        vi.stubEnv(FEATURE_ENV_KEYS.petsSyncEnabled, value);
        try {
            const response = await app.inject({ ...request, headers: { "x-test-user-id": accountId } });
            expect(response.statusCode, response.body).toBe(value === "1" ? enabledStatus : 404);
            expect(response.json()).toEqual(value === "1" ? enabledBody : { error: "not_found" });
        } finally {
            vi.unstubAllEnvs();
        }
    });
});
