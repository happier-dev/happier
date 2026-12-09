import * as React from "react";
import { act } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installApprovalCommonModuleMocks } from "./approvalsTestHelpers";
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from "@/dev/testkit/harness/homeGovernanceHarness";
import { flushHookEffects, renderHook } from "@/dev/testkit";
import { standardCleanup } from "@/dev/testkit/cleanup/standardCleanup";
import { createMachineFixture } from "@/dev/testkit/fixtures/machineFixtures";
import { publishMachineInventoryForTest } from "@/dev/testkit/harness/machinePresence";

installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import("@/text")>("@/text") });
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { useApprovalReferenceReading } = await import("./approvalReferenceReading");
const { storage } = await import("@/sync/domains/state/storage");
const { resolveServerScopedMachine } = await import("@/sync/domains/machines/resolveServerScopedMachine");

describe("W49-D: approvalReferenceReading machine heartbeat isolation cost contract", () => {
    beforeEach(async () => {
        standardCleanup();
        await harness.reset();
    });
    afterEach(() => {
        standardCleanup();
    });

    it("keeps the scoped approval name held on a non-name receipt in a 400-Machine Home", async () => {
        const home = await harness.addHome({
            name: "Approval Home", serverUrl: "https://approval-fleet.test",
            serverIdentityId: "srv_approval_fleet", accountId: "account-1", currentAccount: true,
        });
        const peerHome = await harness.addHome({
            name: "Second Home", serverUrl: "https://approval-peer.test",
            serverIdentityId: "srv_approval_peer", accountId: "account-2", active: false,
        });
        const machines = Array.from({ length: 400 }, (_, index) => createMachineFixture({
            id: `approval-machine-${index}`,
            metadata: { ...createMachineFixture().metadata!,
                displayName: index < 2 ? "Build Box" : `Approval Fleet Member ${index}`, host: `build-${index}.local` },
        }));
        await publishMachineInventoryForTest({ serverId: home, accountId: "account-1" }, machines);
        const target = machines[0]!;
        const peer = machines[1]!;
        const reference = { kind: "machine", id: target.id } as const;
        const scope = { sourceServerId: home, sourceAccountId: "account-1" };
        let renderCount = 0;
        const hook = await renderHook(({ serverId }: { serverId: string }) => {
            renderCount += 1;
            return useApprovalReferenceReading(reference, target.id, serverId);
        }, { initialProps: { serverId: home } });
        const name = () => hook.getCurrent().text;
        try {
            expect(name()).toBe("Build Box · build-0.local");
            const settledRenders = renderCount;
            let nameVisits = 0;
            const trim = String.prototype.trim;
            const countNames = vi.spyOn(String.prototype, "trim").mockImplementation(function (this: string) {
                if (typeof this === "string" && this.startsWith("Approval Fleet Member ")) nameVisits++;
                return trim.call(this);
            });
            try {
                await act(async () => {
                    storage.getState().applyMachines([{
                        ...target, daemonStateVersion: target.daemonStateVersion + 1,
                        daemonState: { ...target.daemonState, controlledByUser: true },
                    }], false, scope);
                });
                expect(resolveServerScopedMachine(storage.getState(), home, target.id)?.daemonStateVersion)
                    .toBe(target.daemonStateVersion + 1);
                expect.soft(nameVisits, "unchanged fleet name sources").toBe(0);
                expect(renderCount).toBe(settledRenders);
            } finally { countNames.mockRestore(); }

            await act(async () => {
                storage.getState().applyMachines([{
                    ...peer, metadataVersion: peer.metadataVersion + 1,
                    metadata: { ...peer.metadata!, displayName: "Studio" },
                }], false, scope);
            });
            expect(name()).toBe("Build Box");
            await act(async () => {
                await publishMachineInventoryForTest({ serverId: peerHome, accountId: "account-2" }, []);
            });
            await hook.rerender({ serverId: peerHome });
            expect(name()).toBe(target.id);
            await act(async () => {
                await publishMachineInventoryForTest({ serverId: peerHome, accountId: "account-2" }, [
                    { ...target, metadata: { ...target.metadata!, displayName: "Other Home Box" } },
                ]);
            });
            expect(name()).toBe("Other Home Box");
            await hook.rerender({ serverId: home });
            expect(name()).toBe("Build Box");
        } finally { await hook.unmount(); }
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
        const scope = { sourceServerId: home, sourceAccountId: "account-1" };
        await publishMachineInventoryForTest({ serverId: home, accountId: "account-1" }, [baseMachine]);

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
                storage.getState().applyMachineActivityUpdates([
                    { id: baseMachine.id, active: true, activeAt: 1_000 + tick * 20_000 },
                ], scope);
            });
            await flushHookEffects({ cycles: 5 });
        }

        expect(renderCount).toBe(settledRenders);

        await act(async () => {
            storage.getState().applyMachines([{
                ...baseMachine,
                activeAt: 200_000,
                metadataVersion: baseMachine.metadataVersion + 1,
                metadata: { ...baseMachine.metadata!, displayName: "Renamed Studio" },
            }], false, scope);
        });
        await flushHookEffects({ cycles: 5 });
        expect(hook.getCurrent().text).toBe("Renamed Studio");

        await hook.unmount();
    });
});
