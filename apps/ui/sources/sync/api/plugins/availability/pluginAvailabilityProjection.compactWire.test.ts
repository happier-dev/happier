import { describe, expect, it, vi } from "vitest";
import {
    PLUGIN_AVAILABILITY_COMPACT_CENSUS_MEDIA_TYPE,
    PLUGIN_AVAILABILITY_GROUP_REPORT_TIME_QUERY,
    PluginAvailabilityActionHttpPathsV1,
    PluginAvailabilityIntentReadActionOutputV1Schema,
} from "@happier-dev/protocol/plugins/availability";

import { createActivePluginAccountAvailabilityProjectionHydrator } from "./pluginAvailabilityProjection";

vi.mock("@/sync/api/session/apiSocket", () => ({ apiSocket: { request: vi.fn() } }));

const scope = { serverId: "test-home", accountId: "test-account" };
const materializationsPath = PluginAvailabilityActionHttpPathsV1["account.plugins.availability.materializations.read"];
const intentsPath = PluginAvailabilityActionHttpPathsV1["account.plugins.availability.intents.list"];

describe("Plugin Availability projection compact wire negotiation", () => {
    it("requests compact census media type and grouped report time on named plugin reads and reconnect full censuses", async () => {
        const seenMaterializationCalls: Array<{ path: string; accept: string | null; body: unknown }> = [];
        const request = vi.fn(async (path: string, init?: RequestInit) => {
            const url = new URL(path, "https://home.test");
            const body = JSON.parse(String(init?.body ?? "{}"));
            if (url.pathname === materializationsPath) {
                seenMaterializationCalls.push({
                    path,
                    accept: new Headers(init?.headers).get("Accept"),
                    body,
                });
                return Response.json({
                    availabilityCursor: 10,
                    inventoryComplete: true,
                    releases: [],
                    snapshots: [{
                        serverIdentityId: "srv_1",
                        machineId: "machine-a",
                        reportObservedAt: 1,
                        materializations: [[0, "mat-1"]],
                    }],
                    materializationTemplates: [{
                        pluginId: "com.acme.alpha",
                        version: "1.0.0",
                        sourceClass: "localPath",
                        portableRelease: false,
                        enabled: true,
                        trustState: "trusted",
                        uiArtifactSet: 0,
                    }],
                    uiArtifactSets: [[]],
                });
            }
            if (url.pathname === intentsPath) {
                const pluginIds = (body.pluginIds ?? body.knownPluginIds ?? ["com.acme.alpha"]) as string[];
                return Response.json({
                    availabilityCursor: 10,
                    pluginIds,
                    failedPluginIds: [],
                    intentReads: pluginIds.map((pluginId) => ({
                        pluginId,
                        response: PluginAvailabilityIntentReadActionOutputV1Schema.parse({
                            availabilityCursor: 10,
                            hostingCapability: { enabled: false },
                            intent: null,
                            release: null,
                            uiArtifacts: [],
                            packageAssets: [],
                        }),
                    })),
                });
            }
            throw new Error(`Unexpected path: ${path}`);
        });

        const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
            captureLifetime: () => ({ scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) }),
            getServerSnapshot: () => ({ serverId: scope.serverId, generation: 1 }),
            captureRequestAuthority: async () => ({ request }),
        });

        // 1) Named plugin read must negotiate compact census + groupReportTime=1
        await hydrator.refresh({ pluginIds: ["com.acme.alpha"] });
        expect(seenMaterializationCalls).toHaveLength(1);
        expect(seenMaterializationCalls[0]!.accept).toBe(PLUGIN_AVAILABILITY_COMPACT_CENSUS_MEDIA_TYPE);
        expect(new URL(seenMaterializationCalls[0]!.path, "https://home.test").searchParams.get(PLUGIN_AVAILABILITY_GROUP_REPORT_TIME_QUERY)).toBe("1");

        // 2) Subsequent full census (knownPluginIds.size > 0, e.g. reconnect) must keep groupReportTime=1 + compact Accept
        await hydrator.refresh();
        expect(seenMaterializationCalls).toHaveLength(2);
        expect(seenMaterializationCalls[1]!.accept).toBe(PLUGIN_AVAILABILITY_COMPACT_CENSUS_MEDIA_TYPE);
        expect(new URL(seenMaterializationCalls[1]!.path, "https://home.test").searchParams.get(PLUGIN_AVAILABILITY_GROUP_REPORT_TIME_QUERY)).toBe("1");
    });
});
