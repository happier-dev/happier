import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeSessionListFilterV1 } from "@happier-dev/protocol/sessions/listFilter/sessionListFilterV1";
import * as serverProfiles from "@/sync/domains/server/serverProfiles";
import { PROJECTION_CACHE, EMPTY_PROJECTION_SUMMARIES } from "@/agents/backendCatalog/daemonMergedProjectionCache";
import { computeVisibleSessionListProjection } from "./computeVisibleSessionListIndex";
import { projectSessionListAcceptedProjects } from "./sessionListProjectProjection";
import type { SessionListIndexItem } from "@/sync/domains/sessionList/sessionListIndex";
import type { SessionListRenderableSession } from "./sessionListRenderable";

function makeSessionFixture(count: number) {
    const source: SessionListIndexItem[] = [
        { type: "header", headerKind: "project", groupKey: "proj:srv-1:repo", title: "Repo", serverId: "srv-1" },
    ];
    const rows = new Map<string, SessionListRenderableSession>();
    for (let i = 0; i < count; i += 1) {
        const id = `sess-${i}`;
        const serverId = i % 2 === 0 ? "srv-1" : "srv-2";
        source.push({
            type: "session",
            sessionId: id,
            serverId,
            groupKey: "proj:srv-1:repo",
            groupKind: "project",
            section: i % 3 === 0 ? "active" : "inactive",
        });
        rows.set(`${serverId}:${id}`, {
            id,
            serverId,
            active: i % 3 === 0,
            updatedAt: 1_700_000_000_000 + i * 1000,
            createdAt: 1_700_000_000_000 + i * 500,
            metadata: { path: `/repo/${i}`, machineId: "m-1" },
        } as unknown as SessionListRenderableSession);
    }
    return {
        source,
        resolveSessionRow: (serverId: string | null | undefined, sessionId: string) =>
            rows.get(`${serverId ?? ""}:${sessionId}`) ?? null,
    };
}

describe("W87 #1 Flame — Session list projection eliminates per-row server profile scope lookups", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        PROJECTION_CACHE.delete('["srv-1","m-1"]');
    });

    it("resolves server profile scope at most once per computeVisibleSessionListProjection (both empty and populated daemon projection cache)", () => {
        const { source, resolveSessionRow } = makeSessionFixture(120);
        const resolveSpy = vi.spyOn(serverProfiles, "resolveServerProfileScopeIdForIdentifier");
        const equivSpy = vi.spyOn(serverProfiles, "areServerProfileIdentifiersEquivalent");
        const captureSpy = vi.spyOn(serverProfiles, "captureServerProfileScopeResolver");

        const runProjection = () => computeVisibleSessionListProjection({
            source,
            attentionSource: source,
            includeNeedsYouEverywhere: true,
            workFilter: normalizeSessionListFilterV1({
                homeServerIds: ["srv-1", "srv-2"],
                includeInactive: true,
            }),
            viewerAccountIdByServerId: new Map([
                ["srv-1", "acct-1"],
                ["srv-2", "acct-2"],
            ]),
            resolveSessionRow,
            hideInactiveSessions: false,
            serverFilteredInactiveServerIds: null,
            corpusStorage: "active",
            pinnedSessionKeysV1: [],
            sessionListGroupOrderV1: {},
            sessionWorkspaceOrderV1: {},
            sessionListLayoutChoice: "projects",
            sessionListAttentionPlacementV1: "both",
            attentionPlacement: { mode: "global" },
            workingPlacement: { mode: "global", retainSessionKeys: [] },
            presentation: { enabled: false, presentation: "grouped", selectedServerIds: ["srv-1", "srv-2"] },
            nowMs: 1_700_000_500_000,
        });

        // Empty daemon projection cache
        const p1 = runProjection();
        expect(p1.items?.length).toBeGreaterThan(0);
        // BEFORE: resolveServerProfileScopeIdForIdentifier called 602 times (122 in listing + 480 in daemonMergedProjectionCache)!
        // AFTER: 0 uncached resolveServerProfileScopeIdForIdentifier calls; captureServerProfileScopeResolver called <= 1 time!
        expect(resolveSpy).toHaveBeenCalledTimes(0);
        expect(equivSpy).toHaveBeenCalledTimes(0);
        expect(captureSpy.mock.calls.length).toBeLessThanOrEqual(1);

        // Populated daemon projection cache (matches live Chromium with connected daemons)
        PROJECTION_CACHE.set('["srv-1","m-1"]', {
            kind: "ready",
            targetServerId: "srv-1",
            projectionRevision: 0,
            locale: "en",
            summaries: EMPTY_PROJECTION_SUMMARIES,
            workflowActionCatalog: { current: null },
            workflowEventCatalog: { current: null },
        } as unknown as Parameters<typeof PROJECTION_CACHE.set>[1]);
        resolveSpy.mockClear();
        equivSpy.mockClear();
        captureSpy.mockClear();

        const p2 = runProjection();
        expect(p2.items?.length).toBe(p1.items?.length);
        expect(resolveSpy).toHaveBeenCalledTimes(0);
        expect(equivSpy).toHaveBeenCalledTimes(0);
        expect(captureSpy.mock.calls.length).toBeLessThanOrEqual(1);
    });

    it("resolves server profile scope at most once in projectSessionListAcceptedProjects instead of O(N) areServerProfileIdentifiersEquivalent calls", () => {
        const { source, resolveSessionRow } = makeSessionFixture(120);
        const equivSpy = vi.spyOn(serverProfiles, "areServerProfileIdentifiersEquivalent");

        const result = projectSessionListAcceptedProjects({
            source,
            workspaceRefs: [],
            censusServerId: "srv-1",
            viewerAccountId: "acct-1",
            layoutV1: "projects",
            resolveSessionRow,
        });

        expect(result).toBe(source);
        // BEFORE: areServerProfileIdentifiersEquivalent called 121 times (once per item in source)!
        // AFTER: 0 uncached calls (uses captured resolver)!
        expect(equivSpy).toHaveBeenCalledTimes(0);
    });
});
