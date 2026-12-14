import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderScreen, standardCleanup } from "@/dev/testkit";
import type { WorkflowRunRow } from "@/sync/store/domains/workflowRuns";

import { useWorkflowRunCollection } from "./library/useWorkflowRunCollection";

const mockState = vi.hoisted(() => ({
    rows: [] as WorkflowRunRow[],
}));

vi.mock("@/text", async () => ({
    ...(await import("@/dev/testkit/mocks/text")).createTextModuleMock(),
    usePreferredLanguage: () => "en",
}));

vi.mock("./library/workflowLibraryReads", () => ({
    useWorkflowRunWindow: () => ({
        rows: mockState.rows,
        status: "loaded" as const,
        hasMore: false,
        loadingMore: false,
        loadMoreFailed: false,
        loadMore: () => {},
        serverId: "server-1",
        accountLifetime: null,
    }),
}));

vi.mock("@/components/ui/lists/collection/useCollectionSpaceFilter", () => ({
    createCollectionSpaceDraftStore: () => ({}),
    useCollectionSpaceFilter: () => ({
        bound: true,
        filters: {},
        searchQuery: "",
        selectedSpaceId: null,
        update: () => true,
        reset: () => {},
        setFilters: () => {},
    }),
}));

vi.mock("@/components/ui/lists/collection/useCollectionDisplayOptions", () => ({
    useWorkflowRunDisplayOptions: () => ({
        groupBy: "date" as const,
        details: {},
    }),
}));

vi.mock("@/components/ui/lists/collection/useCollectionListExtensions", () => ({
    useCollectionListExtensions: () => ({ details: [] }),
    readCollectionPluginDetails: () => [],
}));

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
    useProjectAccountRows: () => null,
    useSessionDisplayNameProjections: () => [],
    useMachineDisplayNamesById: () => ({}),
});
});

vi.mock("./presentation/workflowReferenceOptions", () => ({
    useWorkflowReferenceTitles: () => () => "Saved Workflow",
}));

vi.mock("./triggers/useWorkflowTriggerSets", () => ({
    useWorkflowTriggerSetsById: () => new Map(),
    useWorkflowInlineLabelsById: () => new Map(),
}));

vi.mock("./useWorkflowSourcePeople", () => ({
    useWorkflowSourcePeople: () => ({
        profiles: new Map(),
        viewerAccountId: "account-1",
    }),
}));

vi.mock("@/components/account/useSyncedAccountName", () => ({
    useSyncedAccountName: () => ({ label: "Alice" }),
}));

vi.mock("@/sync/ops/discussions/useDiscussionRepositorySnapshot", () => ({
    useDiscussionTitleProjections: () => [],
}));

vi.mock("./library/workflowLibraryProjectGroups", () => ({
    useWorkflowProjectGroupDisplay: () => new Map(),
}));

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
});

function makeRun(id: string, state: "running" | "succeeded", createdAt: string): WorkflowRunRow {
    return {
        id,
        metadata: { title: `Run ${id}` },
        summary: {
            runId: id,
            state,
            ownerAccountId: "account-1",
            startedBy: "automation",
            sourceArtifactId: "wf-1",
            createdAt,
            origin: { kind: "direct" },
        },
    } as unknown as WorkflowRunRow;
}

describe("W49-D: useWorkflowRunCollection Intl & filter/groups stability cost contract", () => {
    it("reuses Intl.DateTimeFormat and retains filter/groups identity when a single run status updates", async () => {
        const OriginalDateTimeFormat = Intl.DateTimeFormat;
        let constructedCount = 0;
        const TrackedDateTimeFormat = function (
            this: Intl.DateTimeFormat,
            locales?: Intl.LocalesArgument,
            options?: Intl.DateTimeFormatOptions,
        ) {
            constructedCount += 1;
            return new OriginalDateTimeFormat(locales, options);
        } as unknown as typeof Intl.DateTimeFormat;
        vi.spyOn(Intl, "DateTimeFormat").mockImplementation(TrackedDateTimeFormat);

        const baseRuns = Array.from({ length: 12 }, (_, index) =>
            makeRun(`run-${index}`, "running", `2026-10-${String(10 + (index % 5)).padStart(2, "0")}T10:00:00.000Z`),
        );
        mockState.rows = baseRuns;

        const snapshots: Array<ReturnType<typeof useWorkflowRunCollection>> = [];
        function Harness({ tick }: { tick: number }) {
            void tick;
            const collection = useWorkflowRunCollection(true);
            snapshots.push(collection);
            return null;
        }

        const screen = await renderScreen(<Harness tick={0} />);
        const initialConstructed = constructedCount;

        for (let step = 1; step <= 5; step += 1) {
            const nextRows = [...mockState.rows];
            nextRows[0] = makeRun("run-0", step % 2 === 1 ? "succeeded" : "running", "2026-10-10T10:00:00.000Z");
            mockState.rows = nextRows;
            await screen.update(<Harness tick={step} />);
        }

        expect(constructedCount).toBe(initialConstructed);
        expect(initialConstructed).toBeLessThanOrEqual(1);

        const first = snapshots[0]!;
        const last = snapshots[snapshots.length - 1]!;
        expect(last.filter).toBe(first.filter);
        expect(last.groups).toBe(first.groups);
        expect(last.rows[0]!.run.summary?.state).toBe("succeeded");
        expect(last.rows[1]).toBe(first.rows[1]);
    });
});
