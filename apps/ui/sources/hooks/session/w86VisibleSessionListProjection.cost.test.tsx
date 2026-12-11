import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => (await import("@/dev/testkit/mocks/reactNative")).createReactNativeWebMock());
vi.mock("react-native-unistyles", async () => (await import("@/dev/testkit/mocks/unistyles")).createUnistylesMock());
vi.mock("react-native-enriched-markdown/lib/module/web/streamingReveal.js", () => ({ splitStreamingRevealTextParts: () => [] }));

import { createSessionFixture, flushHookEffects, renderHook, standardCleanup } from "@/dev/testkit";
import { storage } from "@/sync/domains/state/storageStore";
import { getActiveServerSnapshot } from "@/sync/domains/server/serverRuntime";
import * as orgViewState from "@/sync/domains/session/organization/viewState";
import * as computeIndex from "@/sync/domains/session/listing/computeVisibleSessionListIndex";

const { useVisibleSessionListViewState } = await import("./useVisibleSessionListViewState");

const initialState = storage.getState();

describe("W86 #1 App Total-CPU — useVisibleSessionListViewState projection & org view-state stabilization", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(1_700_000_000_000);
    });
    afterEach(() => {
        standardCleanup();
        storage.setState(initialState, true);
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it("avoids duplicate buildSessionOrganizationListViewStateForServers and skips selector churn on structurally identical non-row options", async () => {
        const serverId = getActiveServerSnapshot().serverId;
        storage.getState().applySettingsLocal({ sessionListLayoutV1: "recent_activity" });
        storage.getState().applySessions(
            Array.from({ length: 40 }, (_, i) => createSessionFixture({
                id: `w86-s-${i}`,
                serverId,
                seq: 1,
                createdAt: 1_700_000_000_000 - i * 1000,
                updatedAt: 1_700_000_000_000 - i * 1000,
                meaningfulActivityAt: 1_700_000_000_000 - i * 1000,
                metadata: { path: `/repo/${i}`, host: "dev" },
            })),
        );
        const seeded = storage.getState();
        storage.getState().applyServerScopedSessionListRows(
            serverId,
            Object.values(seeded.sessionListRowsByServerId[serverId] ?? {}),
            { source: "ordinary", mode: "replace" },
        );

        const buildOrgSpy = vi.spyOn(orgViewState, "buildSessionOrganizationListViewStateForServers");
        const computeProjSpy = vi.spyOn(computeIndex, "computeVisibleSessionListProjection");

        let workFilter: any = { homeServerIds: [serverId], show: "all" };
        const hook = await renderHook(() => useVisibleSessionListViewState("all", {
            workFilter,
            collapseContextKey: "home",
        }));
        try {
            await flushHookEffects();
            const firstIndex = hook.getCurrent().visibleSessionListIndex;
            expect(firstIndex?.length).toBeGreaterThan(0);

            // Reset after initial mount/settle.
            buildOrgSpy.mockClear();
            computeProjSpy.mockClear();

            // Rerender 10 times with structurally identical fresh workFilter objects (common during navigation/parent ticks).
            for (let i = 0; i < 10; i += 1) {
                workFilter = { homeServerIds: [serverId], show: "all" };
                await hook.rerender();
            }
            await flushHookEffects();

            expect(hook.getCurrent().visibleSessionListIndex).toBe(firstIndex);
            expect(buildOrgSpy).not.toHaveBeenCalled();
            expect(computeProjSpy).not.toHaveBeenCalled();

        } finally {
            await hook.unmount();
        }

        // Also verify initial mount did NOT call buildSessionOrganizationListViewStateForServers twice when
        // folderFeatureEnabledServerIds equals activeOrganizationServerIds (or empty).
        buildOrgSpy.mockClear();
        const hook2 = await renderHook(() => useVisibleSessionListViewState("all", {
            sessionListSurfaceDataActive: false,
        }));
        try {
            await flushHookEffects();
            // BEFORE: calls buildSessionOrganizationListViewStateForServers TWICE even when both server lists are identical (`[]` and `[]`)!
            // AFTER: reuses organizationListViewState when server ID lists are equal -> 1 call!
            expect(buildOrgSpy.mock.calls.length).toBe(1);
        } finally {
            await hook2.unmount();
        }
    });
});
