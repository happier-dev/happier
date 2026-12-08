---
name: happier-profile-and-optimize
description: The method for profiling and optimizing anything whose success is a measured cost — frame the phase and metric, choose an instrument that can actually see the cost, label the waste, falsify the hypothesis with a cheap control before building a fix, and prove the result without over-claiming. Covers app/device and server/database work. Use when work is about slowness, jank, startup/open time, blocked JS, hangs, memory, render churn, a slow query, or a claimed speedup. It does not carry the write-time gotchas for UI code — those live in `apps/ui/AGENTS.md`.
metadata: {"openclaw":{"homepage":"https://github.com/happier-dev/happier"}}
---

# Happier Profile and Optimize

Use this skill for any work whose success is a measured cost, not a behavior: slow open/foreground/navigation, jank, hangs, startup, memory, render churn, a query that got slow, or verifying somebody's speedup claim. It is the *investigation* method — reach for it once a cost exists.

It is deliberately **not** the list of things to watch for while writing code. Those must apply unprompted, at authoring time, long before anyone suspects a problem, so they live in package instructions that are read on every task: `apps/ui/AGENTS.md` → **Performance and continuity** owns the UI write-time invariants (referential stability, narrow subscriptions, component-type stability, high-frequency state placement, dependency-array identity, loop stop conditions, one perf change lands on all platforms). If you are about to restate one of those here, stop and strengthen it there instead.

The rules this skill operates under also live elsewhere and are not restated: root `AGENTS.md` → **Product priorities** (name the phase and metric, instrument must be able to see the cost, no ratio without both sides on the same workload and machine state, no blanket memoization) and **Risk-weighted execution**. Read those; do not re-derive them.

Route out, do not absorb:

- `.agents/skills/happier-diagnose` — the incident is a *failure* (error, hang-to-crash, broken session), not a cost. Diagnose first, then return here only if the outcome is a cost.
- `.agents/skills/happier-testing` — lanes, RED/GREEN, mutation proof, live gates. A perf fix with a behavior change is still test-first there.
- `.agents/skills/happier-implement` — the actual change, canonical-owner discovery, split-brain sweep.
- `.agents/skills/verify-claims` — before relying on any delegated or reported number.
- `.agents/skills/attack-conclusion` — before handing off a perf verdict.

## 1. Frame the cost before touching an instrument

State, in one line each: the **phase** (cold open, warm foreground, navigation, steady state, per-commit), the **metric** (blocked ms, count, bytes, dropped frames), the **workload** (session size, row count, account), and the **user-visible symptom**. A metric without a phase cannot be reproduced or compared.

Measure the moment that hurts. Some costs are steady-state, not open-time; some are per-commit rather than a resting loop. Profiling the wrong moment produces a real number about the wrong thing.

For an end-to-end flow, trace from the person's input to a usable result or completion. Classify each step as MUST (required for that milestone), PARALLEL (required and independent), AFTER-READY (needed later, with observable recovery) or WASTE (no consumed result or required effect). Check data and authority dependencies before moving work. Replay the affected runtime and path, and compare timings on matched workloads and build modes.

## 2. Pick the instrument that can see the cost

Get a **total** first — total blocked/elapsed time for the phase — then reconcile every instrument's attributed total against it, per the instrument-coverage rule in root `AGENTS.md`. What that rule costs when skipped, measured here: a React profiler reported ~1.4 s while the JS thread was blocked ~12 s; 88% of the cost was outside React, and a full round of work went into render churn that was not the bottleneck.

Route to the instrument by what it can observe:

| You need | Instrument |
| --- | --- |
| Entry point for RN perf work, sweep order, fix patterns | `argent-react-native-optimization` |
| React render/commit counts, slow components, before/after render deltas | `argent-react-native-profiler` |
| CPU hotspots with call paths, UI hangs, memory — anything outside React | `argent-native-profiler` (xctrace / Perfetto) |
| Component tree, props/state identity, *why* something re-rendered | `react-devtools` |
| CDP `evaluate`, arming an in-app probe, reading the log registry | `argent-metro-debugger` |
| Server/database cost: which index a query actually seeks, what falls into `Filter:`, whether a predicate forces a scan | the planner — `EXPLAIN QUERY PLAN` (SQLite) and `EXPLAIN` (PostgreSQL), on a seeded table, post-`ANALYZE` |
| Network transfer: requests per route, decoded vs encoded bytes, Socket.IO frames and bytes per event type, per phase | `packages/tests/src/testkit/uiE2e/networkTransfer.ts` (CDP collector) and its UI E2E spec `session.networkTransfer.spec.ts`, which CI reports per phase |

Do not restate their contents; open the one you need.

**Server and database work uses this same method** — the instrument just changes. Read a plan for its *shape*, not its cost number: which index was chosen, which columns the `Index Cond` actually binds, and what residual predicate landed in `Filter:`. Run every engine that ships, because they disagree in ways that change the diagnosis: here the same attention query was a bare `SCAN main.Session` on SQLite but a `Bitmap Index Scan` on Postgres whose index condition bound only `meaningfulActivityAt IS NOT NULL`, leaving `accountId` in the `Filter:` — an account-wide scan wearing a bitmap. Isolate the cause with counterfactual query shapes, not by reading the query: dropping one `OR` arm at a time proved the intended index existed and was correct all along, and that a visibility `OR` alone was sufficient to destroy the seek. Costs on a small dev table are planner estimates, not production timings; the shape is the load-bearing part, and it must be engine-consistent before you act on it.

**Memory work distinguishes allocation traffic from retention.** Record cumulative allocations/GC separately from live heap, external/native memory, and process footprint. Compare repeated warmed workloads after the same idle/release window and, when the runtime permits it, a diagnostic full collection. Count retained domain records and inspect strong retaining paths before calling growth a leak. A weak-key cache is not proof of collectability when its values are opaque native handles: native code may strongly root the key. Use held-handle and dropped-handle controls across collections to establish that lifetime before changing application callbacks or retention policy. A heap snapshot, debugger, error log, or long Fast Refresh session can itself retain substantial memory; establish that measurement state before claiming application savings. Check module-level observers and listener registries early: a shared `ResizeObserver`, or hover and lock listeners that capture an element or a `relatedTarget`, pinned closed panes in three separate cases. Never add forced GC to product behavior as the fix. Record runtime reloads: a trace interrupted by Fast Refresh is not a continuous workload. For a bounded capture, use existing client development controls to pause auto-refresh, then restore them; preserve the loaded-source identity and respect managed-server ownership. Native-code dependency patches require a rebuilt development client; reconcile generated native projects through the existing build tooling and verify launch/component registration, since compile success and Fast Refresh cannot establish that the patched native path runs. A JavaScript-only dependency patch instead needs an app JavaScript reload and a probe of the loaded patched behavior; it does not itself require a native rebuild.

For unexplained growth after a controlled warmed repeat, the next investigation must identify surviving allocations and their lifetime owner, not merely repeat or widen navigation and collect another total. Disabled React profiling does not establish an empty developer-tool baseline: inspect buffered DevTools operations/history and use its existing connection/flush lifecycle as a diagnostic control before attributing that retention to the app. Object counts and shortest root paths are not dominator-retained sizes; account for weak-key/ephemeron semantics when interpreting a heap graph. For a native/external residual, compare app-specific allocation generations and allocating stacks, then inspect native ownership or memory graphs; RSS alone cannot distinguish live allocations, leaked ownership, allocator reserve, and mapped memory.

**Network work counts what was sent and to whom.** Split a transfer total by phase (cold/warm bootstrap, idle, foreground, open), by HTTP route class and by Socket.IO event type, and keep decoded and encoded bytes separate: compression can shrink the wire while the decoded documents still regress. Mark missing evidence `unavailable`, never zero. Then ask, per class, who consumed it: the 2026-10 audit found 3.26 MB of message bodies per 72 s of idle Home going to a device that displayed none of them, and a list refresh replayed in full for every row change. Prove reductions as work avoided (frames or requests not sent, rows not re-read) on the same workload, not as a percentage across different account states.

For a flow spanning the UI, CLI, daemon or an Agent process, group HTTP, RPC and socket traffic by route or event and initiating role in the same operation window. Reconcile those counts before attributing duplicate reads. Size the fixture from the workload that triggered the problem, including the number of overlapping producers when they share an inventory.

**Steady-state and idle work starts with a quiet window, then attributes each burst.** On a shared or busy Account, most "idle" work is a real reaction to another client's write or a reconnect after a dev-server restart. The 2026-11 web pass first read 100k–250k renders and 170–490 requests per minute as idle loops. In a true quiet window it was 0 renders and one `auth/ping` per minute. Prove the quiet floor first. Then tie each burst to its trigger (a `/v2/changes` entry, a reconnect) and judge the reaction by whether its size matches what changed. Compare per producer, never by app-wide totals: totals swung ±30% between identical runs here. Read heap only after the post-load settle; here it went from 1.4–3 GB right after load to ~650 MB ten minutes later.

**Live web attribution names the producer, not just the hot component.** Render counts say what rendered; fixing needs to know who started it and which input changed:
- Install a React DevTools hook stub before the bundle loads, through the canonical in-page capture probe where the line has one.
- On each commit, find the **update roots**: components that rendered while their nearest component ancestor did not. A parent that skipped its render must cut attribution, or top-level providers absorb every unrelated render.
- For each root, record **why**: changed props, or which hook with an update queue changed. For a store subscription, record the source of its `getSnapshot`. For context, compare each read context value with the previous commit's value and name the changed keys. Never record prop or state values.
- For requests, use CDP `Network.requestWillBeSent` initiator stacks. Turn on async stack depth only after the app settles, because turning it on during cold load stops the load from finishing.
- To find which input changes, put conditional-breakpoint logpoints on the producing effect or publisher. Locate the line with `Debugger.searchInContent`. Never call `Debugger.getScriptSource` on the multi-MB dev bundle, because it drops the CDP connection.
- Navigate by URL on shared Accounts: clicking synced workspace tabs moves them for every other client signed in to that Account.

**Locate in time, then in code.** Block timing (e.g. a 16 ms drift sampler armed over the phase) tells you *when* the thread was stolen; a CPU profile with call paths tells you *what* stole it. Never fix something located only in time — a time window plus a plausible suspect is a hypothesis, not an attribution.

**Exclude harness artifacts before attributing anything.** Each of these produced a false finding in the November 2026 performance pass:
- A new CDP attach fires `visibilitychange`, and the app's foreground refresh produces a burst of commits and long tasks. Discard the first ~10 s after every attach or navigation, and let a busy Account settle 40–60 s.
- Playwright's injected script retains the elements it last acted on (`InjectedScript._markedElements`), and `click()` includes its actionability wait. For heap or retention work, drive the page through raw CDP (`Input.dispatch*`, `Runtime.evaluate`). Time interactions from an in-page listener.
- Reading `innerText` forces style and layout. Never poll it inside a measured window; wait on a test id or attribute state.
- Logpoints and precise coverage slow the page and can change loop counts. Use them for ordering and attribution, and take cost from a CPU profile captured without them.
- Programmatic `scrollTop` is not user scroll. Headless Chromium has no hover and an unstable rAF rate, so compare only within one run.
- A production-export "before" and a DEV "after" are not a pair. Before reporting an after-count, prove the loaded bundle contains the fix (a module probe or a source search in the served bundle). A frozen or pre-fix bundle yields a before-sample labelled "after".
- A count names work, not its cost: weigh a hot count with a CPU profile before fixing it (8,040 zod parses were 43 ms).

## 3. Label the waste, then write the hypothesis

Force one of these labels before proposing anything. The label constrains the fix:

`TOO EARLY` (work done before it is needed) · `TOO OFTEN` (repeated per event/commit/row) · `TOO MUCH` (correct work, oversized input) · `TOO SERIAL` (awaited in sequence, parallelizable) · `WRONG SHAPE` (data structure forces a scan) · `N+1` (per-item round trip) · `FAN-OUT` (payload delivered to a client that does not consume it, or carrying fields its consumer never reads) · `RENDER CHURN` (re-render without changed output) · `CACHE HAZARD` (missing key input, no in-flight sharing, or a stale/poisoned entry).

Then, before any edit:

> **Hypothesis:** `<cost>` is caused by `<work>` because `<evidence>`.
> **Verification:** measure with `<tool>`, inspect `<files>`.

If `<evidence>` is a subtraction ("the rest must be X"), root `AGENTS.md` already rules that a hypothesis, not a measurement — go observe X before fixing it.

## 4. Build the falsifying control before the fix

Design the cheapest observation that would prove the hypothesis **wrong**, and run it first. A control that costs minutes routinely retires days of queued work: here, one second-open-with-modules-already-resolved run showed the cost was not module loading and retired an entire lazy-loading workstream before it was built.

Good controls: same flow twice (cold vs warm), the flow with one input emptied, the suspect path short-circuited behind a temporary local branch, the same phase on a second account/session size. Keep the control disposable; it is evidence, not a deliverable.

## 5. Change, prove, and be willing to revert

- Fix at the canonical owner via `.agents/skills/happier-implement`; a perf fix that adds a second path for the same concept is a defect, not an optimization. A proposed fix names the existing owner it reuses before any new mechanism; a cap, TTL, watermark, column or consumer-side coalescer without a named owner is over-engineered.
- Replay the *same* flow, phase, and workload with the same instrument, under root `AGENTS.md`'s paired-measurement gate. Concretely here, work-avoided proofs are call counts, commit counts, bytes parsed, and blocked ms.
- **A fix that costs UX is not a win.** This program built, measured, and reverted an idle-rAF scheduling fix because it broke bottom-follow. Record such reverts with the precondition that would make the idea viable again; a reverted measured attempt is a result, not a failure.
- Sweep after the fix per root `AGENTS.md`: the same waste label usually has siblings. List the search (query or AST shape), its hit count and each hit's disposition (fixed / routed to <owner> / exempt: reason); a report without this list is `PARTIAL`.

## 6. When you cannot measure

No device, saturated machine, flapping tooling, unreproducible phase: say so plainly and claim nothing. Report the phase, what was attempted, and the missing prerequisite as `[blocked]`. An inferred number is worse than no number — it survives into later decisions with false authority.

## Device measurement recipe

1. Boot the simulator, launch the app, let it settle.
2. Resolve the device id from `curl -s localhost:18829/json/list` and use **`reactNative.logicalDeviceId`** — never the raw simulator UDID. Select the exact logical device, never the first compatible debugger target; multiple apps can share Metro. Verify its route against the device being tapped and associate native samples with that device's process. Record this identity with captures and re-resolve it after relaunch. Wrong id = a profile of a different device.
3. Arm the probe *before* the action (profiler start, sampler, log registry), then perform exactly the flow you framed in step 1.
4. Stop and analyze. `react-profiler-analyze` requires `project_root`.
5. Pin bundle identity when a stale bundle could invalidate the result — see `.agents/skills/happier-testing` device QA rules.

Temporary probes must survive retries and failed captures cleanly: clear a prior probe before replacing its timer handle, keep cleanup in the owning harness, and stop the timer before deleting state its callback reads. Verify cleanup and absence of new diagnostic exceptions in the running app; deleting a global handle alone does not stop an orphaned interval. If a disconnected profiler leaves the runtime contaminated, label its measurements accordingly and respect the user's restart authority before establishing a clean baseline.

**Do not wrap Metro's `global.__r` to count module evaluations.** It drops the CDP connection: the `for-in` over the registry loses its non-enumerable state. Use the first-vs-second-open control from step 4 instead.

## Stop and ask when

- the only available fix trades correctness, accessibility, continuity, freshness, or privacy for speed;
- the measurement requires a destructive action, another user's session, or shared/production state;
- the phase cannot be reproduced and the user wants a number anyway;
- the fix's blast radius exceeds the authorized scope and the local variant would be a second owner.
