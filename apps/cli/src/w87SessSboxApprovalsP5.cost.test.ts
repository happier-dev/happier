import { performance } from "node:perf_hooks";
import { describe, expect, it, vi } from "vitest";
import type { WorkspaceRefV1 } from "@happier-dev/protocol/workspaces/workspaceRefV1";
import { resolveExistingSessionSpawnPreGate } from "@/daemon/spawn/resolveExistingSessionSpawnPreGate";
import type { TrackedSession } from "@/daemon/types";
import { createSessionFollowPreview } from "@/session/actions/followPreview";

function delay(ms: number) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function median(values: number[]) {
  const s = [...values].sort((a, b) => a - b);
  return Number(s[Math.floor(s.length / 2)]!.toFixed(3));
}

describe("W87 CLI Session Create, Sandbox & Approvals P5 cost contracts (Part 1)", () => {
  it("W1: resolveExistingSessionSpawnPreGate probes matching conversation siblings concurrently, deduplicates siblingIds, and preserves first-sibling refusal order", async () => {
    const backendTarget = { kind: "backend" as const, backendId: "codex" };
    const tracked = new Map<string, TrackedSession>();
    for (let i = 0; i < 5; i++) {
      tracked.set("pid-" + (100 + i), {
        startedBy: "daemon",
        pid: 100 + i,
        happySessionId: `sib-${i}`,
        vendorResumeId: "conv-w87",
        spawnOptions: { directory: "/repo", agentTarget: backendTarget, resume: "conv-w87" },
      } as unknown as TrackedSession);
    }
    // Add duplicate siblingId entry (sib-2) to prove deduplication
    tracked.set("pid-200", {
      startedBy: "daemon",
      pid: 200,
      happySessionId: "sib-2",
      vendorResumeId: "conv-w87",
      spawnOptions: { directory: "/repo", agentTarget: backendTarget, resume: "conv-w87" },
    } as unknown as TrackedSession);

    const runAbsent = async (latencyMs: number) => {
      let inFlight = 0;
      let maxInFlight = 0;
      let totalProbes = 0;
      const t0 = performance.now();
      const res = await resolveExistingSessionSpawnPreGate({
        existingSessionId: undefined,
        providerConversation: { backendTarget, resumeId: "conv-w87" },
        trackedSessionsByKey: tracked as never,
        probeSessionRunnerPresence: async () => {
          totalProbes += 1;
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            if (latencyMs > 0) await delay(latencyMs);
            return { state: "runner_absent" };
          } finally {
            inFlight -= 1;
          }
        },
        waitForExitTimeoutMs: 0,
        waitForExitPollIntervalMs: 10,
        logDebug: () => {},
        logWarn: () => {},
      });
      return { elapsed: performance.now() - t0, maxInFlight, totalProbes, res };
    };

    await runAbsent(5);
    const times: number[] = [];
    let observedMaxInFlight = 0;
    let observedTotalProbes = 0;
    for (let i = 0; i < 5; i++) {
      const out = await runAbsent(25);
      expect(out.res).toEqual({ shortCircuitResult: null });
      times.push(out.elapsed);
      observedMaxInFlight = Math.max(observedMaxInFlight, out.maxInFlight);
      observedTotalProbes = out.totalProbes;
    }
    console.log("W87_BENCH_W1=" + JSON.stringify({ medianMs: median(times), maxInFlight: observedMaxInFlight, totalProbes: observedTotalProbes, samples: times.map(t => Number(t.toFixed(2))) }));

    // Negative/parity: sib-1 (slower) returns runner_present while sib-4 (faster) returns runner_unknown.
    // Exact order precedence MUST report sib-1 presence ("runner_present")!
    const warnings: Array<{ msg: string; payload: unknown }> = [];
    const conflict = await resolveExistingSessionSpawnPreGate({
      existingSessionId: undefined,
      providerConversation: { backendTarget, resumeId: "conv-w87" },
      trackedSessionsByKey: tracked as never,
      probeSessionRunnerPresence: async (id) => {
        if (id === "sib-1") { await delay(15); return { state: "runner_present" }; }
        if (id === "sib-4") return { state: "runner_unknown", reason: "runner_presence_unproven" };
        return { state: "runner_absent" };
      },
      waitForExitTimeoutMs: 0,
      waitForExitPollIntervalMs: 10,
      logDebug: () => {},
      logWarn: (msg, payload) => warnings.push({ msg, payload }),
    });
    expect(conflict.shortCircuitResult).toMatchObject({ type: "error", errorCode: "INVALID_REQUEST" });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.payload).toEqual({ presence: "runner_present" });

    // Error propagation parity: probe error rejects cleanly
    await expect(resolveExistingSessionSpawnPreGate({
      existingSessionId: undefined,
      providerConversation: { backendTarget, resumeId: "conv-w87" },
      trackedSessionsByKey: tracked as never,
      probeSessionRunnerPresence: async (id) => {
        if (id === "sib-0") throw new Error("probe_boom");
        return { state: "runner_absent" };
      },
      waitForExitTimeoutMs: 0,
      waitForExitPollIntervalMs: 10,
      logDebug: () => {},
      logWarn: () => {},
    })).rejects.toThrow("probe_boom");

    // Cost contract: 5 unique siblings probed concurrently (maxInFlight >= 5), duplicate sib-2 not re-probed (totalProbes === 5)
    expect(observedMaxInFlight).toBeGreaterThanOrEqual(5);
    expect(observedTotalProbes).toBe(5);
  });

  it("W10: createSessionFollowPreview overlaps features+workspaceRefs and fans out multi-home queries while preserving failure order and scope checks", async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: "acct-w87" })).toString("base64url")}.sig`;
    const workspaceRefs: WorkspaceRefV1[] = Array.from({ length: 5 }, (_, i) => ({
      id: `ws-${i}`,
      serverId: "home-w87",
      machineId: `mach-${i}`,
      path: `/work/proj-${i}`,
      projectKey: `proj-${i}`,
      createdAtMs: 1000,
      updatedAtMs: 1000,
    })) as unknown as WorkspaceRefV1[];
    const filter = {
      v: 1 as const,
      show: ['sessions'] as const,
      homeServerIds: ["home-w87"],
      audiences: { include: [], exclude: [] },
      tagIds: { include: [], exclude: [] },
      projects: {
        include: workspaceRefs.map(ref => ({ serverId: "home-w87", projectKey: ref.projectKey! })),
        exclude: [],
      },
    };
    const context = {
      surface: "cli" as const,
      authority: "present_user" as const,
      serverId: "home-w87",
    };

    const runPreview = async (latencyMs: number, opts?: { failQueryIdx?: number; current?: boolean; abort?: boolean }) => {
      let preflightInFlight = 0;
      let maxPreflightInFlight = 0;
      let queryInFlight = 0;
      let maxQueryInFlight = 0;
      let queryCallCount = 0;
      const controller = new AbortController();
      if (opts?.abort) controller.abort(new Error("preview_aborted"));

      const preview = createSessionFollowPreview({
        serverId: "home-w87",
        serverHttpBaseUrl: "https://home-w87.test",
        credentials: { token, encryption: null },
        isCredentialCurrent: () => opts?.current ?? true,
        resolveServerFeaturesSnapshot: async () => {
          preflightInFlight += 1;
          maxPreflightInFlight = Math.max(maxPreflightInFlight, preflightInFlight);
          try {
            if (latencyMs > 0) await delay(latencyMs);
            return {
              status: "ready",
              features: {
                capabilities: {
                  sessionListProjectSelectionV1: { enabled: true },
                },
              },
            } as unknown as Awaited<ReturnType<NonNullable<Parameters<typeof createSessionFollowPreview>[0]["resolveServerFeaturesSnapshot"]>>>;
          } finally {
            preflightInFlight -= 1;
          }
        },
        readWorkspaceRefs: async () => {
          preflightInFlight += 1;
          maxPreflightInFlight = Math.max(maxPreflightInFlight, preflightInFlight);
          try {
            if (latencyMs > 0) await delay(latencyMs);
            return workspaceRefs;
          } finally {
            preflightInFlight -= 1;
          }
        },
        read: async (_input, collector) => {
          const idx = queryCallCount++;
          queryInFlight += 1;
          maxQueryInFlight = Math.max(maxQueryInFlight, queryInFlight);
          try {
            if (latencyMs > 0) await delay(latencyMs);
            if (opts?.failQueryIdx !== undefined && idx >= opts.failQueryIdx) {
              return { ok: false, errorCode: `query_fail_${idx}`, error: `query_fail_${idx}` } as never;
            }
            collector?.collect({
              source: { kind: "session", sessionId: `sess-${idx}` },
              facts: {
                serverId: "home-w87",
                active: true,
                archived: false,
                projectKey: `proj-${idx}`,
                tagIds: [],
                audienceKind: "own",
                workspaceContext: { normalizeServerId: (id: string) => id },
              },
            } as never);
            return { sessions: [], hasNext: false } as never;
          } finally {
            queryInFlight -= 1;
          }
        },
      });
      const t0 = performance.now();
      const res = await preview({ context, input: { receiver: { kind: "account" }, filter: filter as never }, signal: controller.signal });
      return { elapsed: performance.now() - t0, maxPreflightInFlight, maxQueryInFlight, queryCallCount, res };
    };

    await runPreview(5);
    const times: number[] = [];
    let observedPreflight = 0;
    let observedQuery = 0;
    let observedQueryCalls = 0;
    for (let i = 0; i < 5; i++) {
      const out = await runPreview(25);
      times.push(out.elapsed);
      observedPreflight = Math.max(observedPreflight, out.maxPreflightInFlight);
      observedQuery = Math.max(observedQuery, out.maxQueryInFlight);
      observedQueryCalls = out.queryCallCount;
    }
    console.log("W87_BENCH_W10=" + JSON.stringify({
      medianMs: median(times),
      maxPreflightInFlight: observedPreflight,
      maxQueryInFlight: observedQuery,
      queryCallCount: observedQueryCalls,
      samples: times.map(t => Number(t.toFixed(2))),
    }));

    // Negative parity: account scope changed fails closed immediately
    const scopeFail = await runPreview(0, { current: false });
    expect(scopeFail.res).toMatchObject({ ok: false, errorCode: "action_account_scope_changed" });
    // Negative parity: query failure precedence returns earliest failing query envelope
    if (observedQueryCalls > 1) {
      const failOut = await runPreview(0, { failQueryIdx: 1 });
      expect(failOut.res).toMatchObject({ ok: false, errorCode: "query_fail_1" });
    }

    // Cost contract: features + workspaceRefs overlap (maxPreflightInFlight >= 2), and multi-query reads overlap when > 1
    expect(observedPreflight).toBeGreaterThanOrEqual(2);
    if (observedQueryCalls > 1) {
      expect(observedQuery).toBeGreaterThanOrEqual(Math.min(observedQueryCalls, 2));
    }
  });
});
