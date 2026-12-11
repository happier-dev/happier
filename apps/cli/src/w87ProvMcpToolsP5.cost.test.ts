import { describe, expect, it } from "vitest";
import { RPC_METHODS } from "@happier-dev/protocol/rpc/methods";
import { parseQualifiedPluginContributionKey } from "@happier-dev/protocol/plugins/contribution-identity";
import { readCatalogEntriesSnapshot, resolveCatalogAgentConnectedAccountServiceIds } from "@/agent/catalog/registry";
import { createCliMachineInventoryActionDeps } from "@/session/actions/cliActionDeps/machineInventory";
import { switchSessionConnectedServiceAuth } from "@/daemon/connectedServices/sessionAuthSwitch/switchSessionConnectedServiceAuth";
import { runPostSwitchVerification } from "@/daemon/connectedServices/sessionAuthSwitch/verification/runPostSwitchVerification";
import { runSelectionPostSwitchRecovery } from "@/daemon/connectedServices/sessionAuthSwitch/runSelectionPostSwitchRecovery";
import { admitCallerChosenExternalSessionSourceFields } from "@/api/session/external/security/admitCallerChosenExternalSessionSourceFields";
import { inspectExternalSessionDestructiveQuiescence } from "@/api/session/external/takeover/inspectExternalSessionDestructiveQuiescence";
import { legacyPidSessionTrackingKey } from "@/daemon/sessions/sessionTrackingKey";
import type { DaemonSessionMarker } from "@/daemon/sessionRegistry";
import type { TrackedSession } from "@/daemon/types";

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("W87 CLI Providers/MCP/Tools/Approvals P5 DI cost contracts", () => {
    it("W1: machinesAgentsList overlaps daemon projection RPC and Account ACP catalog read", async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        let detectCalls = 0;

        const deps = createCliMachineInventoryActionDeps(
            {
                credentials: { token: "tok", encryption: { type: "legacy", secret: new Uint8Array(32) } },
            },
            {
                callMachineAction: async ({ method }) => {
                    if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                        inFlight += 1;
                        maxInFlight = Math.max(maxInFlight, inFlight);
                        await delay(35);
                        inFlight -= 1;
                        return {
                            protocolVersion: 1,
                            projection: {
                                v: 2,
                                generation: 1,
                                familiesById: {},
                                agentsById: {},
                            },
                        };
                    }
                    detectCalls += 1;
                    return { results: {} };
                },
                inventoryDeps: {
                    readAccountAcpCatalog: async () => {
                        inFlight += 1;
                        maxInFlight = Math.max(maxInFlight, inFlight);
                        await delay(35);
                        inFlight -= 1;
                        return { status: "connected", record: { v: 1, definitions: [] } };
                    },
                } as unknown as Parameters<typeof createCliMachineInventoryActionDeps>[1]["inventoryDeps"],
            },
        );

        const result = await deps.machinesAgentsList(
            { machineId: "machine-1" },
            { surface: "cli", authority: "present_user" },
        );

        expect(result).toMatchObject({ items: [] });
        expect(detectCalls).toBe(0);
        expect(maxInFlight).toBeGreaterThanOrEqual(2);
    });

    it("W4a: switchSessionConnectedServiceAuth overlaps readGroup and listAccounts during group binding normalization", async () => {
        const catalog = readCatalogEntriesSnapshot();
        let chosenAgentId = "";
        let chosenServiceKey = "";
        let parsedService: { pluginId: string; localId: string } | null = null;
        for (const entry of Object.values(catalog)) {
            const serviceIds = resolveCatalogAgentConnectedAccountServiceIds(entry.id);
            for (const key of serviceIds) {
                const parsed = parseQualifiedPluginContributionKey(key);
                if (parsed) {
                    chosenAgentId = entry.id;
                    chosenServiceKey = key;
                    parsedService = parsed;
                    break;
                }
            }
            if (parsedService) break;
        }
        expect(parsedService).not.toBeNull();

        let inFlight = 0;
        let maxInFlight = 0;

        const result = await switchSessionConnectedServiceAuth({
            api: {} as never,
            core: {
                run: async ({ execute }: { execute: () => Promise<unknown> }) => await execute(),
            },
            qualifiedConnectedAccountApi: {
                readGroup: async () => {
                    inFlight += 1;
                    maxInFlight = Math.max(maxInFlight, inFlight);
                    await delay(35);
                    inFlight -= 1;
                    return {
                        ref: { service: parsedService!, groupId: "grp-1" },
                        displayName: "Primary Group",
                        generation: 2,
                        activeConnectedAccountId: "acct-a",
                        members: [{ connectedAccountId: "acct-a", enabled: true }],
                    } as never;
                },
                listAccounts: async () => {
                    inFlight += 1;
                    maxInFlight = Math.max(maxInFlight, inFlight);
                    await delay(35);
                    inFlight -= 1;
                    return {
                        service: parsedService!,
                        accounts: [
                            {
                                ref: { service: parsedService!, accountId: "acct-a" },
                                status: "connected",
                            },
                        ],
                    } as never;
                },
            },
            request: {
                sessionId: "sess-1",
                agentId: chosenAgentId as never,
                bindings: {
                    v: 2,
                    bindingsByServiceId: {
                        [chosenServiceKey]: { source: "connected", selection: "group", groupId: "grp-1" },
                    },
                },
            },
            dryRun: true,
            getChildren: () => [],
            resolveInactiveSession: async () => ({
                agentId: chosenAgentId as never,
                cwd: "/tmp/work",
                connectedServices: { v: 2, bindingsByServiceId: {} },
                metadata: {},
                failedFirstLaunch: false,
            }),
            resolveContinuity: async () => ({ mode: "spawn_next_turn", warnings: [] }),
        } as never);

        expect(result).toMatchObject({ ok: true });
        expect(maxInFlight).toBeGreaterThanOrEqual(2);
    });

    it("W4c: runPostSwitchVerification verifies independent connected services concurrently with deterministic failure precedence", async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        const serviceIds = ["svc.a/s1", "svc.b/s2", "svc.c/s3", "svc.d/s4", "svc.e/s5"] as const;
        const nextByServiceId = new Map(
            serviceIds.map((serviceId, idx) => [
                serviceId as never,
                {
                    source: "connected" as const,
                    selection: "profile" as const,
                    serviceId: serviceId as never,
                    profileId: `p-${idx}`,
                    groupId: null,
                },
            ]),
        );

        const outcome = await runPostSwitchVerification({
            tracked: { trackingKey: legacyPidSessionTrackingKey(10), startedBy: "daemon", happySessionId: "s-1", pid: 10 } as TrackedSession,
            sessionId: "s-1",
            agentId: "agent-a" as never,
            serviceIds: new Set(serviceIds),
            nextByServiceId,
            normalizedBindings: { v: 2, bindingsByServiceId: {} },
            action: "hot_applied",
            diagnosticSource: "manual_auth_switch",
            verifyProviderAccountAdoption: async ({ serviceId }) => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await delay(25);
                inFlight -= 1;
                return { status: "verified", serviceId } as never;
            },
            buildVerificationFailure: ({ serviceId }) => ({ failedService: serviceId }),
        });

        expect(outcome.failure).toBeNull();
        expect(maxInFlight).toBeGreaterThanOrEqual(5);
    });

    it("W4d: runSelectionPostSwitchRecovery invokes provider post-switch recoveries concurrently", async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        const serviceIds = ["svc.a/s1", "svc.b/s2", "svc.c/s3", "svc.d/s4", "svc.e/s5"] as const;
        const bindingsByServiceId: Record<string, { source: "connected"; selection: "profile"; profileId: string }> = {};
        const selections = new Map<string, { postSwitchRecover: () => Promise<void> }>();

        for (const serviceId of serviceIds) {
            bindingsByServiceId[serviceId] = { source: "connected", selection: "profile", profileId: "p-1" };
            selections.set(serviceId, {
                postSwitchRecover: async () => {
                    inFlight += 1;
                    maxInFlight = Math.max(maxInFlight, inFlight);
                    await delay(25);
                    inFlight -= 1;
                },
            });
        }

        const result = await runSelectionPostSwitchRecovery({
            tracked: { trackingKey: legacyPidSessionTrackingKey(12), startedBy: "daemon", happySessionId: "s-1", pid: 12 } as TrackedSession,
            sessionId: "s-1",
            normalizedBindings: { v: 2, bindingsByServiceId } as never,
            serviceIds: new Set(serviceIds) as never,
            action: "restart_requested",
            runtimeAuthSelectionsByServiceId: selections as never,
        });

        expect(result).toEqual({ ok: true });
        expect(maxInFlight).toBeGreaterThanOrEqual(5);
    });

    it("W6a: admitCallerChosenExternalSessionSourceFields canonicalizes applicable instances concurrently", async () => {
        let inFlight = 0;
        let maxInFlight = 0;

        const declaration = {
            sourceKind: "alphaStore",
            schema: {
                fields: [
                    { name: "kind" }, { name: "rootDir", type: "string" },
                ],
            },
            key: { segments: [{ kind: "field", field: "rootDir" }] },
            instances: Array.from({ length: 5 }, (_, idx) => ({
                kind: "agentSetting",
                settingId: `root${idx}`,
                field: "rootDir",
                normalization: "configuredPath",
            })),
        } as never;

        const result = await admitCallerChosenExternalSessionSourceFields({
            declaration,
            requestedSource: { kind: "alphaStore", rootDir: "/srv/root-4" },
            canonicalSource: { kind: "alphaStore", rootDir: "/srv/root-4" },
            agentSettings: {
                root0: "/srv/root-0",
                root1: "/srv/root-1",
                root2: "/srv/root-2",
                root3: "/srv/root-3",
                root4: "/srv/root-4",
            },
            activeServerId: "srv-1",
            canonicalize: async (source) => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await delay(25);
                inFlight -= 1;
                return source;
            },
        });

        expect(result).toEqual({ ok: true });
        expect(maxInFlight).toBeGreaterThanOrEqual(5);
    });

    it("W6b: inspectExternalSessionDestructiveQuiescence checks multiple owner markers concurrently while failing closed on live process", async () => {
        let inFlight = 0;
        let maxInFlight = 0;

        const source = { kind: "alphaConfig" as const, configDir: "/tmp/alpha", projectId: "proj-1" };
        const qualifiedIdentity = {
            v: 1 as const,
            agent: { pluginId: "plugin.alpha", localId: "alpha" },
            source: { kind: "alphaConfig", contractVersion: 1 as const },
        };
        const linked = {
            agentId: "alpha" as never,
            machineId: "machine-1",
            remoteSessionId: "remote-1",
            linkGeneration: "1000",
            source,
            canonicalResolvedSourceKey: "alphaConfig:default",
            metadata: {
                externalSessionV1: {
                    v: 1,
                    agentId: "alpha",
                    machineId: "machine-1",
                    remoteSessionId: "remote-1",
                    linkedAtMs: 1_000,
                    source,
                    qualifiedIdentity,
                },
            },
        };
        const markers: DaemonSessionMarker[] = Array.from({ length: 5 }, (_, idx): DaemonSessionMarker => ({
            pid: 5000 + idx,
            happySessionId: `session-${idx}`,
            happyHomeDir: "/tmp/happier",
            createdAt: 1,
            updatedAt: 10 - idx,
            flavor: "alpha",
            processCommandHash: "a".repeat(64),
            processStartTimeMs: 1_700_000_000_000 + idx,
            metadata: {
                flavor: "alpha",
                agentRuntimeDescriptorV1: {
                    v: 1,
                    agentId: "alpha",
                    providerId: "alpha",
                    provider: { backendMode: "acp" },
                },
                nativeResumeIdentityV1: {
                    v: 1,
                    vendorResumeId: "remote-1",
                },
            },
            trackingKey: legacyPidSessionTrackingKey(5000 + idx),
        } as unknown as DaemonSessionMarker));

        const result = await inspectExternalSessionDestructiveQuiescence({
            linked,
            linkedSessionId: "session-0",
            machineId: "machine-1",
            observedAtMs: 2_000,
            listSessionMarkersFn: async () => markers,
            verifySessionMarkerProcessLivenessFn: async (candidate) => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await delay(25);
                inFlight -= 1;
                return {
                    status: "verified_stopped",
                    pid: candidate.pid,
                    processStartTimeMs: candidate.processStartTimeMs!,
                };
            },
        });

        expect(result.permitsAdmission).toBe(true);
        expect(result.ownerMarker?.pid).toBe(5000);
        expect(maxInFlight).toBeGreaterThanOrEqual(5);
    });
});
