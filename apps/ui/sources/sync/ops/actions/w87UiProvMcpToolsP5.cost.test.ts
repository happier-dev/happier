import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installApprovalCommonModuleMocks } from "@/components/approvals/approvalsTestHelpers";
import { createMachineFixture } from "@/dev/testkit/fixtures/machineFixtures";
import { publishMachineInventoryForTest } from "@/dev/testkit/harness/machinePresence";
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from "@/dev/testkit/harness/homeGovernanceHarness";
import type { PluginProjectionV2 } from "@happier-dev/protocol/daemon/contributionRegistryProjection";

const mocks = vi.hoisted(() => ({
    loadProjection: vi.fn(),
    readObserved: vi.fn(() => null),
}));

vi.mock("@/agents/backendCatalog/loadDaemonMergedProjectionInputs", () => ({
    loadDaemonMergedProjectionCacheEntry: (...args: unknown[]) => mocks.loadProjection(...args),
    readObservedDaemonMergedProjectionCacheEntry: (...args: unknown[]) => (mocks.readObserved as (...a: unknown[]) => unknown)(...args),
}));

installApprovalCommonModuleMocks({ storage: (original) => original() });
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { resolveUiAccountActionReceiverMachineId } = await import("./accountActionDeps");
const { captureLazyActionAccountContext } = await import("./actionAccountContext");

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeProjection(actionAvailable: boolean): PluginProjectionV2 {
    return {
        v: 2,
        generation: 1,
        installedPackagesById: {},
        agentsById: {},
        actionsById: actionAvailable
            ? {
                "acme.account/read": {
                    id: "read",
                    pluginId: "acme.account",
                    occurrenceId: "acme.account:1",
                    title: "Read",
                    scopes: ["global"],
                    surfaces: ["ui"],
                    dangerLevel: "safe",
                    execution: { target: "account", account: { artifactId: "account", exportName: "activate" } },
                    available: true,
                },
            }
            : {},
        settingsById: {},
        diagnostics: [],
        familiesById: {},
        resourcesById: {},
    };
}

describe("W87 UI Account Action Placement P5 cost contracts", () => {
    let scope: { serverId: string; accountId: string };

    beforeEach(async () => {
        mocks.loadProjection.mockReset();
        mocks.readObserved.mockReset().mockReturnValue(null);
        const accountId = "owner-w87";
        const serverId = await homes.addHome({
            name: "W87",
            serverIdentityId: "srv_w87_placement",
            serverUrl: "https://w87-placement.test",
            accountId,
            currentAccount: true,
            accountEncryptionMode: "plain",
        });
        scope = { serverId, accountId };
        const access = {
            custodian: { accountId: scope.accountId, displayName: "Owner" },
            role: "manage" as const,
            resourceMode: "plain" as const,
            accessState: "ready" as const,
        };
        const now = Date.now();
        const machines = Array.from({ length: 5 }, (_, idx) =>
            createMachineFixture({
                id: `m-${idx}`,
                activeAt: now,
                createdAt: 100 - idx,
                access,
            }),
        );
        await publishMachineInventoryForTest(scope, machines);
    });

    afterEach(async () => { await homes.reset(); });

    it("W7: resolves uncached reachable receiver projections concurrently while preserving deterministic machine order", async () => {
        let inFlight = 0;
        let maxInFlight = 0;

        mocks.loadProjection.mockImplementation(async (demand: { machineId: string }) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            const waitMs = demand.machineId === "m-4" ? 15 : 30;
            await delay(waitMs);
            inFlight -= 1;
            return {
                kind: "ready" as const,
                inputs: {
                    pluginProjectionV2: makeProjection(demand.machineId === "m-2" || demand.machineId === "m-4"),
                },
            };
        });

        const account = await captureLazyActionAccountContext(scope.serverId);
        try {
            const winner = await resolveUiAccountActionReceiverMachineId(account, {
                actionId: "action.invoke",
                input: { action: { pluginId: "acme.account", localId: "read" }, input: {} },
                context: {
                    ...scope,
                    runtimeAccountId: scope.accountId,
                    surface: "ui",
                    authority: "present_user",
                    actionCaller: { kind: "host" },
                },
            });

            expect(winner).toBe("m-2");
            expect(maxInFlight).toBeGreaterThanOrEqual(5);
        } finally {
            account.dispose();
        }
    });
});
