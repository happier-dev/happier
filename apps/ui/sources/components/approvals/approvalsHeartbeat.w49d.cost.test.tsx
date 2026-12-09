import * as React from "react";
import { act } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installApprovalCommonModuleMocks } from "./approvalsTestHelpers";
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from "@/dev/testkit/harness/homeGovernanceHarness";
import { flushHookEffects, renderHook } from "@/dev/testkit";
import { standardCleanup } from "@/dev/testkit/cleanup/standardCleanup";
import { createMachineFixture } from "@/dev/testkit/fixtures/machineFixtures";
import { publishMachineInventoryForTest } from "@/dev/testkit/harness/machinePresence";
import { computeWorkspaceSyncPolicyDigest } from "@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas";

installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import("@/text")>("@/text") });
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { useApprovalReferenceReading } = await import("./approvalReferenceReading");
const { useWorkspaceSyncRelationshipTopology } = await import("@/sync/domains/sessionHandoff/useWorkspaceSyncRelationshipSummaries");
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

    it.each(["workspace", "workspaceSyncRelationship", "handoffTopology"] as const)("keeps %s approval names scoped on a 400-Machine metadata receipt", async (kind) => {
        const home = await harness.addHome({ name: "Approval Home", serverUrl: "https://checkout-approval.test",
            serverIdentityId: "srv_checkout_approval", accountId: "account-1", currentAccount: true });
        const other = await harness.addHome({ name: "Second Home", serverUrl: "https://checkout-approval-other.test",
            serverIdentityId: "srv_checkout_other", accountId: "account-2", active: false });
        const machines = Array.from({ length: 400 }, (_, index) => createMachineFixture({
            id: `checkout-${index}`, metadata: { ...createMachineFixture().metadata!, host: `checkout-${index}.local`,
                displayName: index < 2 ? "Build Box" : index === 2 ? "Laptop" : `Checkout Fleet Member ${index}` },
        }));
        const [target, peer, beta] = machines;
        const scope = { sourceServerId: home, sourceAccountId: "account-1" };
        const policy = { v: 1 as const, selection: "git_worktree" as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
        const publishCheckouts = (serverId: string, accountId: string) => {
            const scope = { serverId, accountId };
            storage.setState({ profileScope: scope, projectAccountRows: { scope, status: "ready", coverage: "complete",
                organizations: [], revisionsByPhysicalKey: {}, workspaceRefs: [
                    { id: "alpha-ref", serverId, machineId: target!.id, rootPath: "/work/alpha", label: null, createdAtMs: 1 },
                    { id: "beta-ref", serverId, machineId: beta!.id, rootPath: "/work/beta", label: null, createdAtMs: 1 },
                ], relationships: [{ v: 1, relationshipId: "checkout-link", controllerMachineId: target!.id,
                    alphaWorkspaceRefId: "alpha-ref", betaWorkspaceRefId: "beta-ref", mode: "keep_synced", enabled: true,
                    contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) }, createdAtMs: 1, updatedAtMs: 1 }],
            } });
        };
        await publishMachineInventoryForTest({ serverId: home, accountId: "account-1" }, machines);
        await publishMachineInventoryForTest({ serverId: other, accountId: "account-2" }, [
            { ...target!, metadata: { ...target!.metadata!, displayName: "Other Studio" } },
            { ...beta!, metadata: { ...beta!.metadata!, displayName: "Other Laptop" } },
        ]);
        publishCheckouts(home, "account-1");
        const id = kind === "workspace" ? "alpha-ref" : "checkout-link";
        const useName = kind === "handoffTopology"
            ? () => {
                const link = useWorkspaceSyncRelationshipTopology()[0];
                return link ? `${link.alpha.name} · ${link.alpha.machineName} → ${link.beta.name} · ${link.beta.machineName}` : "";
            }
            : (serverId: string) => useApprovalReferenceReading({ kind, id }, id, serverId).text;
        const hook = await renderHook(({ serverId }: { serverId: string }) => useName(serverId),
            { initialProps: { serverId: home } });
        const name = () => hook.getCurrent();
        try {
            const baseline = name();
            expect(baseline).toContain("alpha · Build Box");
            if (kind !== "workspace") expect(baseline).toContain("beta · Laptop");
            const unrelated = machines[399]!;
            let visits = 0;
            const trim = String.prototype.trim;
            const count = vi.spyOn(String.prototype, "trim").mockImplementation(function (this: string) {
                if (typeof this === "string" && this.startsWith("Checkout Fleet Member ") && this !== unrelated.metadata?.displayName) visits++;
                return trim.call(this);
            });
            try {
                await act(async () => {
                    storage.getState().applyMachines([{ ...unrelated, metadataVersion: unrelated.metadataVersion + 1,
                        metadata: { ...unrelated.metadata!, homeDir: "/different-home-dir" } }], false, scope);
                });
                expect(resolveServerScopedMachine(storage.getState(), home, unrelated.id)?.metadata?.homeDir).toBe("/different-home-dir");
                expect.soft(visits, "unchanged name sources after a metadata publication").toBe(0);
                expect(name()).toBe(baseline);
            } finally { count.mockRestore(); }
            expect.soft(baseline).toContain("Build Box · checkout-0.local");
            await act(async () => {
                storage.getState().applyMachines([{ ...peer!, metadataVersion: peer!.metadataVersion + 1,
                    metadata: { ...peer!.metadata!, displayName: "Studio" } }], false, scope);
            });
            expect(name()).toContain("alpha · Build Box");
            expect.soft(name()).not.toContain("checkout-0.local");
            await act(async () => { publishCheckouts(other, "account-2"); });
            await hook.rerender({ serverId: other });
            expect(name()).toContain("alpha · Other Studio");
            if (kind !== "workspace") expect(name()).toContain("beta · Other Laptop");
            await act(async () => { publishCheckouts(home, "account-1"); });
            await hook.rerender({ serverId: home });
            expect(name()).toContain("alpha · Build Box");
            await act(async () => {
                storage.getState().applyMachines([{ ...target!, metadataVersion: target!.metadataVersion + 1,
                    metadata: null, availability: { kind: "locked", reason: "encryption_material_unavailable" } }], false, scope);
            });
            expect(name()).toBe(kind === "workspace" ? "alpha" : kind === "handoffTopology" ? "alpha · null → beta · Laptop" : "alpha → beta · Laptop");
        } finally { await hook.unmount(); }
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
