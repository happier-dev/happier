import * as React from "react";
import { act } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installApprovalCommonModuleMocks } from "./approvalsTestHelpers";
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from "@/dev/testkit/harness/homeGovernanceHarness";
import { flushHookEffects, renderHook } from "@/dev/testkit";
import { standardCleanup } from "@/dev/testkit/cleanup/standardCleanup";
import { createMachineFixture } from "@/dev/testkit/fixtures/machineFixtures";

installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import("@/text")>("@/text") });
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { useApprovalReferenceReading } = await import("./approvalReferenceReading");
const { storage } = await import("@/sync/domains/state/storage");

describe("W49-D: approvalReferenceReading machine heartbeat isolation cost contract", () => {
    beforeEach(async () => {
        standardCleanup();
        await harness.reset();
    });
    afterEach(() => {
        standardCleanup();
    });

    it("causes 0 re-renders on Machine activeAt heartbeats while still updating on displayName rename", async () => {
        const home = await harness.addHome({
            name: "Approval Home",
            serverUrl: "https://heartbeat-approval.test",
            accountId: "account-1",
            serverIdentityId: "srv_heartbeat",
            currentAccount: true,
        });

        const baseMachine = createMachineFixture({
            id: "machine-1",
            activeAt: 1_000,
            metadata: {
                ...createMachineFixture().metadata!,
                displayName: "Build Box",
                host: "build-box.local",
            },
        });
        storage.setState({ machineListByServerId: { [home]: [baseMachine] } });

        let renderCount = 0;
        const hook = await renderHook(
            () => {
                renderCount += 1;
                return useApprovalReferenceReading(
                    { kind: "machine", id: "machine-1", serverId: home },
                    "machine-1",
                    home,
                );
            },
            { flushOptions: { cycles: 10 } },
        );
        await flushHookEffects({ cycles: 10 });

        expect(hook.getCurrent().text).toBe("Build Box");
        const settledRenders = renderCount;

        for (let tick = 1; tick <= 5; tick += 1) {
            await act(async () => {
                storage.setState({
                    machineListByServerId: {
                        [home]: [{ ...baseMachine, activeAt: 1_000 + tick * 20_000 }],
                    },
                });
            });
            await flushHookEffects({ cycles: 5 });
        }

        expect(renderCount).toBe(settledRenders);

        await act(async () => {
            storage.setState({
                machineListByServerId: {
                    [home]: [{
                        ...baseMachine,
                        activeAt: 200_000,
                        metadata: { ...baseMachine.metadata!, displayName: "Renamed Studio" },
                    }],
                },
            });
        });
        await flushHookEffects({ cycles: 5 });
        expect(hook.getCurrent().text).toBe("Renamed Studio");

        await hook.unmount();
    });
});
