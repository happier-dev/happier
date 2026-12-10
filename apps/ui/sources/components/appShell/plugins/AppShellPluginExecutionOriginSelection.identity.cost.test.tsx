import * as React from "react";
import { act } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMachineFixture, renderScreen, standardCleanup } from "@/dev/testkit";
import { installSessionOpsNetworkBoundary, type SessionOpsNetworkBoundary } from "@/dev/testkit/harness/sessionOpsNetworkBoundary";
import { observeMachinePresenceForTest, publishMachineActivityForTest } from "@/dev/testkit/harness/machinePresence";
import { publishAppliedActiveServerRuntimeAvailability, publishAppliedActiveServerSnapshot } from "@/sync/runtime/orchestration/appliedActiveServerRuntime";
import * as availabilityProjection from "@/sync/domains/plugins/availability/projection";
import { getActiveServerSnapshot } from "@/sync/domains/server/serverRuntime";
import { adoptHomeProfile, setActiveServerId } from "@/sync/domains/server/serverProfiles";
import { storage } from "@/sync/domains/state/storageStore";
import { clearMachineRequestReachabilityForTest } from "@/sync/domains/machines/reachability/machineReachability";
import { rememberMachineAdministrationTargetObservation } from "@/sync/domains/state/machineAdministrationUiState";
import { usePluginMachineExecutionOriginSelection } from "@/sync/domains/machines/administration/usePluginExecutionOriginSelection";
import { loadVitestModuleForNodeRequire } from "@/dev/vitestRnShim";
import { getVitestNodeBuiltin } from "@/dev/vitestNodeBuiltins";

vi.mock("socket.io-client", async (importOriginal) => (
    await import("@/dev/testkit/harness/serverAccountConnectionHarness")
).createSocketIoClientBoundary(importOriginal));

const FIXTURE_ACCOUNT_ID = "account-origin-cost-fixture";
const { URL: NodeURL } = getVitestNodeBuiltin<typeof import("node:url")>("node:url");

let network: SessionOpsNetworkBoundary;
let syncBridge: Awaited<ReturnType<typeof loadVitestModuleForNodeRequire>>;

describe("AppShellPluginExecutionOriginSelection producer identity cost contract (P03 Pattern 4)", () => {
    beforeEach(async () => {
        network = await installSessionOpsNetworkBoundary();
        const home = await network.addHome("https://origin-cost.example.test", FIXTURE_ACCOUNT_ID);
        await setActiveServerId(home.id);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        await import("@/sync/syncEngine");
        syncBridge = await loadVitestModuleForNodeRequire(
            new NodeURL("../../../sync/sync.ts", import.meta.url),
            () => import("@/sync/sync"),
        );
        const scope = { serverId: home.id, accountId: FIXTURE_ACCOUNT_ID };
        storage.setState({ ...storage.getInitialState(), profileScope: scope, settingsScope: scope }, true);
    });

    afterEach(async () => {
        await standardCleanup();
        syncBridge.dispose();
        availabilityProjection.clearPluginAccountAvailabilityProjection();
        clearMachineRequestReachabilityForTest();
        await network.dispose();
        publishAppliedActiveServerRuntimeAvailability(false);
        vi.restoreAllMocks();
    });

    it("subscribes availability once per plugin and keeps observeOriginsOnly quiet across lastRunOn writes while reacting to real origin changes", async () => {
        const serverIdentityId = "srv_origin_cost_identity";
        const url = "https://origin-cost-identity.example.test";
        await network.addHome(url, FIXTURE_ACCOUNT_ID);
        const home = await adoptHomeProfile({
            descriptor: {
                v: 1,
                homeServerIdentityId: serverIdentityId,
                canonicalServerUrl: url,
                revision: 1,
                endpoints: [{ kind: "https", url }],
            },
            source: "manual",
        });
        await setActiveServerId(home.id);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const scope = { serverId: home.id, accountId: FIXTURE_ACCOUNT_ID };
        const machineA = createMachineFixture({ id: "origin-cost-machine-a", active: true, activeAt: Date.now(), presenceProtocolVersion: 1 });
        const machineB = createMachineFixture({ id: "origin-cost-machine-b", active: true, activeAt: Date.now() - 1000, presenceProtocolVersion: 1 });
        publishMachineActivityForTest([machineA, machineB]);
        storage.setState({
            profileScope: scope,
            settingsScope: scope,
            machines: {},
            machineListByServerId: { [home.id]: [machineA, machineB] },
            machineListStatusByServerId: { [home.id]: "idle" },
        });
        observeMachinePresenceForTest(scope, [machineA.id, machineB.id]);

        const pluginId = "acme.origin-cost";
        const makeSource = (machineId: string) => ({
            source: {
                origin: {
                    serverIdentityId,
                    sourceRef: {
                        machineId,
                        pluginId,
                        sourceCustody: { kind: "development" as const, registeredRootId: `root-${machineId}` },
                    },
                },
                version: "1.0.0",
                occurrenceId: `occ-${machineId}`,
                serverId: home.id,
            },
            releaseContent: "matched" as const,
            validation: { kind: "admitted" as const },
        });
        const sources = [makeSource(machineA.id)];
        availabilityProjection.replacePluginAccountAvailabilityProjection({
            scope,
            snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] },
        });

        const readerSpy = vi.spyOn(availabilityProjection, "useActivePluginAccountAvailabilityReader");
        let renders = 0;
        let lastSelection: ReturnType<typeof usePluginMachineExecutionOriginSelection> | undefined;

        const Reporter = React.memo(function Reporter({ candidateSources }: Readonly<{ candidateSources: typeof sources }>) {
            renders += 1;
            lastSelection = usePluginMachineExecutionOriginSelection({
                pluginId,
                includeMachineCandidates: false,
                observeOriginsOnly: true,
                sourceCandidates: candidateSources,
            });
            return null;
        });

        const screen = await renderScreen(<Reporter candidateSources={sources} />);
        try {
            expect(lastSelection?.selectedOrigin).toEqual(sources[0]!.source.origin);
            // Single availability reader call per render (no duplicate classifier+selection reader subscriptions).
            expect(readerSpy.mock.calls.length).toBe(renders);

            const settledRenders = renders;
            const settledCandidates = lastSelection?.candidates;

            // Recording a lastRunOn observation for the already-selected machine must not re-render an observeOriginsOnly reporter.
            await act(async () => {
                rememberMachineAdministrationTargetObservation(scope, `plugin.lastRunOn:${pluginId}`, {
                    serverIdentityId,
                    machineId: machineA.id,
                });
            });
            await act(async () => {
                rememberMachineAdministrationTargetObservation(scope, `plugin.lastRunOn:${pluginId}`, {
                    serverIdentityId,
                    machineId: machineB.id,
                });
            });
            expect(renders - settledRenders).toBe(0);
            expect(lastSelection?.candidates).toBe(settledCandidates);

            // A real selection/origin change still renders and publishes immediately.
            const nextSources = [makeSource(machineB.id)];
            await screen.update(<Reporter candidateSources={nextSources} />);
            expect(renders).toBeGreaterThan(settledRenders);
            expect(lastSelection?.selectedOrigin).toEqual(nextSources[0]!.source.origin);
        } finally {
            await screen.unmount();
        }
    });
});
